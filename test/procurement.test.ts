import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import request from "supertest";
import bcrypt from "bcryptjs";
import ExcelJS from "exceljs";
import { PDFDocument } from "pdf-lib";
import { db } from "../src/config/database.js";
import { app } from "../src/app.js";
import { societyRef } from "../src/services/atelier-society.service.js";

test("developer import to signed award, with isolated workspaces and idempotent delivery", async (t) => {
  if (
    !["localhost", "127.0.0.1"].includes(
      new URL(process.env.DATABASE_URL!).hostname,
    )
  )
    return t.skip("Requires local database");
  const id = randomUUID(),
    foreign = randomUUID(),
    password = randomUUID();
  const paths = "/api/pmc",
    vault = paths + "/developers",
    tenders = paths + "/tenders";
  const settings = {
    BREVO_API_KEY: "test-only-brevo-key",
    BREVO_SENDER_NAME: "Stallion",
    BREVO_SENDER_EMAIL: "mail@example.test",
    TENDER_PORTAL_ORIGIN: "https://example.test",
    OPENAI_API_KEY: "test-only",
  };
  for (const [key, value] of Object.entries(settings)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  await db.atelierWorkspace.createMany({ data: [{ id }, { id: foreign }] });
  t.after(async () => {
    await db.atelierSociety.deleteMany({
      where: { workspaceId: { in: [id, foreign] } },
    });
    await db.atelierUser.deleteMany({
      where: { workspaceId: { in: [id, foreign] } },
    });
    await db.atelierWorkspace.deleteMany({
      where: { id: { in: [id, foreign] } },
    });
    await db.$disconnect();
  });
  const email = id + "@example.test";
  await db.atelierUser.create({
    data: {
      workspaceId: id,
      name: "PMC manager",
      email,
      passwordHash: await bcrypt.hash(password, 4),
    },
  });
  const s = await db.atelierSociety.create({
      data: {
        workspaceId: id,
        societyName: "QA Housing Society",
        locality: "Mahim",
        ctsNumber: "762",
        internalRemarks: "Private PMC note",
      },
    }),
    s2 = await db.atelierSociety.create({
      data: { workspaceId: foreign, societyName: "Other project" },
    });
  const client = request.agent(app),
    guest = request(app);
  await client
    .post(paths + "/auth/login")
    .send({ email, password })
    .expect(200);
  let documentReads = 0;
  const calls: string[] = [];
  let resendTo: string | undefined;
  const mailbox = new Map<string, string>();
  let firstAttempt = true;
  t.mock.method(globalThis, "fetch", async (url: any, init: any) => {
    if (String(url) === "https://api.brevo.com/v3/smtp/email") {
      assert.equal(init.method, "POST");
      assert.equal(init.headers["api-key"], settings.BREVO_API_KEY);
      const msg = JSON.parse(init.body);
      assert.deepEqual(msg.sender, {
        name: "Stallion",
        email: "mail@example.test",
      });
      assert.equal(msg.to.length, 1);
      const dest = msg.to[0].email;
      if (dest === "two@example.test" && firstAttempt) {
        firstAttempt = false;
        return Response.json({ code: "unavailable" }, { status: 503 });
      }
      assert.equal(mailbox.has(dest), dest === resendTo);
      resendTo = undefined;
      const token = /\/bid#([a-f0-9]{64})/.exec(msg.htmlContent)![1];
      assert.match(msg.htmlContent, /Open tender<\/a>/);
      assert.ok(!msg.htmlContent.replace(/<[^>]*>/g, "").includes(token));
      assert.match(msg.htmlContent, /QA Housing Society/);
      assert.doesNotMatch(msg.htmlContent, /Option 2|Private PMC note/);
      assert.equal(msg.attachment[0].name, "redevelopment-tender.pdf");
      const attachment = Buffer.from(msg.attachment[0].content, "base64");
      const document = await PDFDocument.load(attachment);
      assert.ok(document.getPageCount() >= 3);
      assert.match(document.getTitle()!, /QA Housing Society/);
      if (process.env.QA_PDF_OUT)
        await writeFile(process.env.QA_PDF_OUT, attachment);
      mailbox.set(dest, token);
      return Response.json({ messageId: "test-message" }, { status: 201 });
    }
    assert.equal(String(url), "https://api.openai.com/v1/responses");
    const req = JSON.parse(init.body),
      name = req.text.format.name;
    calls.push(name);
    const parts = req.input[0].content;
    const field = {
      section: "Technical bid",
      label: "Milestone evidence",
      guidance: "Describe delivery milestones.",
      required: false,
      kind: "text",
    };
    let out: any;
    if (name === "bid_quality") {
      const input = JSON.parse(parts[0].text);
      out = {
        company: { name: input.invitedCompany, city: "", registration: "" },
        ratings: input.fields.map((f: any) => ({
          id: f.id,
          quality: "Specific",
          supported: !!f.files.length,
          reason: "Responds with specific evidence.",
        })),
      };
    } else if (name === "company_search") {
      assert.equal(req.tools[0].type, "web_search");
      const identity = JSON.parse(parts[0].text);
      assert.deepEqual(Object.keys(identity).sort(), [
        "city",
        "name",
        "registration",
      ]);
      const url = "https://www.mca.gov.in/company/record";
      const f = {
        category: "Registration",
        company: identity.name,
        detail: "Filing",
        registration: identity.registration,
        city: identity.city,
        publisher: "Registry",
        date: "",
        url,
      };
      return Response.json({
        status: "completed",
        output: [
          {
            type: "web_search_call",
            status: "completed",
            action: { sources: [{ url }] },
          },
          {
            type: "message",
            content: [
              {
                type: "output_text",
                text: JSON.stringify({
                  findings: [
                    f,
                    { ...f, url: "https://fake.example/claim" },
                    { ...f, company: "Other entity" },
                    { ...f, category: "Legal & regulatory" },
                  ],
                }),
              },
            ],
          },
        ],
      });
    } else if (name === "company_crosscheck") {
      out = { checks: [] };
    } else if (name === "developer_register") {
      const pdf = parts[0].type === "input_file";
      out = {
        complete: true,
        rows: [
          {
            source: "1",
            fields: [
              { key: "name", value: pdf ? "Builder Two" : "Builder One" },
              ...(pdf ? [{ key: "city", value: "Mumbai" }] : []),
            ],
          },
        ],
      };
    } else if (name === "tender_designs") {
      const payload = JSON.parse(parts[0].text);
      assert.equal(payload.reference.pages.length, 6);
      out = {
        designs: (payload.previous
          ? ["Option 2: Revised delivery tender"]
          : ["Member value", "Delivery assurance", "Financial assurance"]
        ).map((title) => ({
          title,
          summary: "Redevelopment bid evaluation",
          additions: [field],
        })),
      };
    } else if (name === "tender_evidence") {
      documentReads++;
      assert.equal(parts[1].type, "input_file");
      out = {
        observations: ["Page 1 contains supporting evidence."],
        uncertainties: [],
      };
    } else {
      assert.equal(name, "tender_comparison");
      const { bids } = JSON.parse(parts[0].text);
      assert.ok(
        bids.every((b: any) =>
          b.files.every((f: any) => f.review.observations.length),
        ),
      );
      out = {
        summary: "Two comparable bids.",
        bids: bids.map((b: any) => ({
          invitationId: b.invitationId,
          strengths: ["Stated rent"],
          risks: ["Timing"],
          clarifications: ["Confirm escalation"],
        })),
        recommendedId: bids.find((b: any) => !b.files.length).invitationId,
        rationale: "Review evidence before award.",
      };
    }
    return Response.json({
      status: "completed",
      output: [
        {
          type: "message",
          content: [{ type: "output_text", text: JSON.stringify(out) }],
        },
      ],
    });
  });
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet("Builders").addRow(["Builder One", "one@example.test"]);
  const xlsx = Buffer.from(await workbook.xlsx.writeBuffer());
  const source = await PDFDocument.create();
  source.addPage().drawText("Supporting evidence");
  const pdf = Buffer.from(await source.save());
  const importFile = (bytes: Buffer, name: string) =>
    client.post(vault + "/import").attach("file", bytes, name);
  assert.equal(
    (await importFile(xlsx, "builders.xlsx").expect(200)).body.created,
    1,
  );
  assert.equal(
    (await importFile(xlsx, "builders.xlsx").expect(200)).body.alreadyImported,
    true,
  );
  assert.equal(
    (await importFile(pdf, "builders.pdf").expect(200)).body.created,
    1,
  );
  const listing = (await client.get(vault).expect(200)).body;
  assert.equal(listing.rows.length, 2);
  assert.ok(listing.rows.every((r: any) => r.email === null));
  const exported = await client
    .get(vault + "/export")
    .buffer(true)
    .parse((res, cb) => {
      const a: Buffer[] = [];
      res.on("data", (d) => a.push(d));
      res.on("end", () => cb(null, Buffer.concat(a)));
    })
    .expect(200);
  const copy = new ExcelJS.Workbook();
  await copy.xlsx.load(exported.body);
  assert.equal(copy.worksheets[0].rowCount, 3);
  const developers = listing.rows.map((r: any) => r.id);
  await client
    .post(tenders)
    .send({ societyId: societyRef(s2.number) })
    .expect(404);
  const create = () =>
    client.post(tenders).send({ societyId: societyRef(s.number) });
  const both = await Promise.all([create(), create()]);
  const tid = both[0].body.id;
  assert.equal(both[1].body.id, tid);
  const base = tenders + "/" + tid;
  let tender = (
    await client
      .post(base + "/generate")
      .send({ revision: 0 })
      .expect(200)
  ).body;
  assert.equal(tender.variants.length, 3);
  tender = (
    await client
      .post(base + "/generate")
      .send({
        revision: tender.revision,
        index: 1,
        instruction: "Add milestone evidence",
      })
      .expect(200)
  ).body;
  const deadline = new Date(Date.now() + 86400000).toISOString();
  tender = (
    await client
      .post(base + "/approve")
      .send({ revision: tender.revision, index: 1, closesAt: deadline })
      .expect(200)
  ).body;
  await client
    .post(base + "/generate")
    .send({ revision: tender.revision })
    .expect(409);
  assert.equal(tender.selected, 1);
  assert.equal(tender.variants[1].title, "QA Housing Society");
  const refused = await client
    .post(base + "/float")
    .send({ developerIds: developers })
    .expect(400);
  assert.match(refused.body.error, /invitation email/);
  assert.equal((await client.get(base)).body.invitations.length, 0);
  for (const row of listing.rows) {
    const email =
      row.name === "Builder Two" ? "two@example.test" : "one@example.test";
    await client
      .put(vault + "/" + row.id)
      .send({ ...row.profile, name: row.name, email })
      .expect(200);
  }
  const floats = () =>
    client.post(base + "/float").send({ developerIds: developers });
  assert.equal(
    (await floats().expect(200)).body.invitations.filter(
      (i: any) => i.delivery === "FAILED",
    ).length,
    1,
  );
  const retry = listing.rows.find((r: any) => r.name === "Builder Two");
  await client
    .put(vault + "/" + retry.id)
    .send({
      ...retry.profile,
      name: retry.name,
      email: "corrected@example.test",
    })
    .expect(200);
  await floats().expect(200);
  await floats().expect(200);
  const floated = (await client.get(base).expect(200)).body;
  assert.match(floated.closesAt, /T18:29:59/);
  await client
    .post(base + "/extend")
    .send({
      revision: floated.revision,
      closesAt: new Date(Date.now() + 4 * 86400000).toISOString(),
    })
    .expect(200);
  await client
    .post(base + "/extend")
    .send({
      revision: floated.revision,
      closesAt: new Date(Date.now() + 6 * 86400000).toISOString(),
    })
    .expect(409);
  const open = (await client.get(base)).body;
  resendTo = open.invitations[0].email;
  const oldToken = mailbox.get(open.invitations[0].email);
  await client
    .post(base + "/invitations/" + open.invitations[0].id + "/resend")
    .send({ revision: open.revision })
    .expect(200);
  assert.equal(resendTo, undefined);
  assert.notEqual(mailbox.get(open.invitations[0].email), oldToken);
  assert.equal(mailbox.size, 2);
  assert.ok(mailbox.has("corrected@example.test"));
  // Older stored tenders can still have mandatory flags on all fields.
  await db.pmcTender.update({
    where: { id: tid },
    data: {
      variants: tender.variants.map((v: any) => ({
        ...v,
        fields: v.fields.map((f: any) => ({ ...f, required: true })),
      })),
    },
  });
  const bid = paths + "/bid";
  const ids: string[] = [];
  for (const [address, token] of mailbox) {
    await guest
      .post(bid + "/access")
      .send({ email: "outsider@example.test", token })
      .expect(403);
    const session = await guest
      .post(bid + "/access")
      .send({ email: address, token })
      .expect(200);
    const header = "Bearer " + session.body.access;
    const d = (await guest.get(bid).set("Authorization", header).expect(200))
      .body;
    assert.equal(d.email, address);
    assert.equal(d.form.title, "QA Housing Society");
    assert.equal(d.societyDetails.location, "Mahim, Mumbai");
    assert.match(d.form.summary, /CTS 762/);
    assert.doesNotMatch(
      JSON.stringify(d),
      /Option 2|Revised delivery|Private PMC note|Redevelopment bid evaluation/,
    );
    assert.equal(d.invitations, undefined);
    const answers: Record<string, string> = {};
    assert.ok(d.form.fields.every((f: any) => !f.required));
    for (const f of ids.length ? [] : d.form.fields) {
      if (f.kind === "document")
        await guest
          .post(bid + "/evidence/" + f.id)
          .set("Authorization", header)
          .attach("file", pdf, f.id + ".pdf")
          .expect(200);
      else
        answers[f.id] = f.kind === "number" ? "25" : "Response to " + f.label;
    }
    await guest
      .put(bid + "/draft")
      .set("Authorization", header)
      .send({ answers, signer: "Draft bidder", designation: "Director" })
      .expect(200);
    const stored = (
      await guest.get(bid).set("Authorization", header).expect(200)
    ).body;
    assert.equal(stored.signer, "Draft bidder");
    assert.equal(stored.designation, "Director");
    const draft = (await client.get(base).expect(200)).body.invitations.find(
      (i: any) => i.email === address,
    );
    assert.deepEqual(draft.answers, {});
    assert.equal(draft.signer, null);
    assert.equal(draft.designation, null);
    assert.equal(draft.files.length, 0);
    await guest
      .post(bid + "/sign")
      .set("Authorization", header)
      .send({ answers })
      .expect(400);
    const signed = (
      await guest
        .post(bid + "/sign")
        .set("Authorization", header)
        .send({
          answers,
          consent: true,
          signer: "QA Signer",
          designation: "Director",
        })
        .expect(200)
    ).body;
    assert.ok(signed.signedAt);
    await guest
      .put(bid + "/draft")
      .set("Authorization", header)
      .send({ answers })
      .expect(409);
    if (ids.length)
      await guest
        .get(bid + "/files/" + ids[0])
        .set("Authorization", header)
        .expect(404);
    if (!ids.length) {
      ids.push(signed.files[0].id);
      await client.get(base + "/files/" + signed.files[0].id).expect(200);
    } else {
      assert.equal(signed.files.length, 0);
      assert.deepEqual(signed.answers, {});
    }
  }
  let progress;
  do {
    progress = (
      await client
        .post(base + "/prepare-comparison")
        .send({})
        .expect(200)
    ).body;
  } while (progress.remaining);
  const reads = documentReads;
  assert.ok(reads >= 4);
  await client
    .post(base + "/prepare-comparison")
    .send({})
    .expect(200);
  assert.equal(documentReads, reads);
  const signedBids = (await client.get(base)).body.invitations;
  for (const i of signedBids) {
    const input = { invitationId: i.id };
    const scored = (
      await client
        .post(base + "/assess")
        .send(input)
        .expect(200)
    ).body.invitations.find((x: any) => x.id === i.id);
    assert.equal(scored.assessment.score, i.files.length ? 100 : 0);
    const researched = (
      await client
        .post(base + "/research")
        .send(input)
        .expect(200)
    ).body.invitations.find((x: any) => x.id === i.id);
    assert.equal(researched.research.findings.length, 1);
    assert.equal(researched.research.findings[0].category, "Registration");
  }
  await client
    .post(base + "/research")
    .send({ invitationId: "unknown" })
    .expect(404);
  await guest
    .post(base + "/research")
    .send({ invitationId: signedBids[0].id })
    .expect(401);
  tender = (
    await client
      .post(base + "/compare")
      .send({})
      .expect(200)
  ).body;
  assert.equal(tender.comparison.bids.length, 2);
  assert.equal(tender.comparison.recommendedId, "");
  const winner = tender.invitations[1].id;
  const awarded = (
    await client
      .post(base + "/award")
      .send({ revision: tender.revision, invitationId: winner })
      .expect(200)
  ).body;
  assert.equal(awarded.winnerId, winner);
  assert.equal(awarded.stage, "AWARDED");
  await client
    .post(base + "/award")
    .send({
      revision: awarded.revision,
      invitationId: tender.invitations[0].id,
    })
    .expect(409);
  await floats().expect(409);
  assert.equal(calls.filter((n) => n === "developer_register").length, 2);
});
