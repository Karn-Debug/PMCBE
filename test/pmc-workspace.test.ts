import { Resolver } from "node:dns/promises";
import { TOP_LEVEL_DOMAINS } from "../src/data/top-level-domains.js";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import request from "supertest";
import { app } from "../src/app.js";
import { db } from "../src/config/database.js";
import { feeSummary } from "../src/services/fee-math.js";

test("PMC workspace workflows", async (t) => {
  TOP_LEVEL_DOMAINS.add("test");
  t.mock.method(Resolver.prototype, "resolveMx", async () => [
    { exchange: "mx.example.test", priority: 1 },
  ]);
  if (
    !["localhost", "127.0.0.1"].includes(
      new URL(process.env.DATABASE_URL!).hostname,
    )
  )
    return t.skip("Local QA only");
  const workspaceId = randomUUID(),
    email = workspaceId + "@example.test",
    password = randomUUID(),
    api = "/api/pmc",
    client = request.agent(app);
  const env = { ...process.env };
  Object.assign(process.env, {
    BREVO_API_KEY: "",
    NODE_ENV: "test",
    EMPLOYEE_DEFAULT_OTP: "2121",
    GOOGLE_MAPS_API_KEY: "",
    PMC_AADHAAR_KEY: Buffer.alloc(32, 4).toString("base64"),
  });
  await db.pmcWorkspace.create({
    data: {
      id: workspaceId,
      users: {
        create: {
          email,
          passwordHash: await bcrypt.hash(password, 4),
          name: "Owner",
        },
      },
    },
  });
  t.after(async () => {
    process.env = env;
    await db.pmcSociety.deleteMany({ where: { workspaceId } });
    await db.pmcUser.deleteMany({ where: { workspaceId } });
    await db.pmcWorkspace.delete({ where: { id: workspaceId } });
    await db.$disconnect();
  });
  await client
    .post(api + "/auth/login")
    .send({ email, password })
    .expect(200);
  const create = async (name: string) =>
    (
      await client
        .post(api + "/societies")
        .send({ societyName: name })
        .expect(201)
    ).body;
  const society = await create("Test Society"),
    id = society.id,
    path = api + "/societies/" + id;
  const second = await create("Another Society");
  await t.test(
    "Committee, terms, server-side validation and isolation",
    async () => {
      const empty = { name: "", phone: "" },
        committee = {
          chairman: { name: "Asha", phone: "9876543210" },
          treasurer: empty,
          secretary: empty,
          coreMembers: [{ name: "Lee", phone: "" }],
        };
      const input = { committee, updatedAt: society.updatedAt };
      const result = await client
        .put(path + "/committee")
        .send(input)
        .expect(200);
      assert.equal(result.body.committeeSize, "2");
      assert.deepEqual((await client.get(path)).body.committee, committee);
      await client
        .put(path + "/committee")
        .send(input)
        .expect(409);
      const terms = await client
        .put(path + "/terms")
        .send({
          html: '<h1 style="color: red" onclick="bad()">Terms</h1><script>bad()</script><hr class="terms-page-break">',
        })
        .expect(200);
      assert.match(terms.body.html, /terms-page-break/);
      assert.doesNotMatch(terms.body.html, /bad|onclick|script/);
      await client
        .put(path + "/terms")
        .send({ html: "lost change" })
        .expect(409);
      await client.get(api + "/places/search?q=dadar").expect(501);
      await client
        .post(api + "/auth/login")
        .type("json")
        .send("{")
        .expect(400);
      await client
        .post(api + "/auth/login")
        .send({ x: "x".repeat(2100000) })
        .expect(413);
    },
  );
  await t.test("Member details, encrypted ID and replacement PDF", async () => {
    const record = (
      await client
        .post(path + "/premises")
        .send({ members: ["Test member"], premisesNumber: "201" })
        .expect(201)
    ).body;
    const member = path + "/premises/" + record.id;
    const details = {
      aadhaarNumber: "234567890124",
      residential: "Yes",
      contactNumber: "9876543210",
      email: "member@example.test",
    };
    await client
      .put(member + "/details")
      .send({ ...details, aadhaarNumber: "123" })
      .expect(400);
    await client
      .put(member + "/details")
      .send(details)
      .expect(200);
    const raw = await db.pmcPremises.findUniqueOrThrow({
      where: { id: record.id },
    });
    assert.ok(
      raw.aadhaarCipher && !raw.aadhaarCipher.includes(details.aadhaarNumber),
    );
    const pdf = Buffer.from("%PDF-1.4 test document");
    const upload = async () =>
      (
        await client
          .post(member + "/documents")
          .field("kind", "paaa")
          .attach("file", pdf, "member.pdf")
          .expect(200)
      ).body.documents.paaa.id;
    const a = await upload(),
      b = await upload();
    await client.get(member + "/documents/" + a).expect(404);
    await client
      .get(member + "/documents/" + b)
      .expect("Content-Type", /pdf/)
      .expect(200);
    const p = (await client.get(api + "/registers")).body.premises[0];
    assert.equal(p.aadhaarNumber, details.aadhaarNumber);
    assert.equal(p.documents.paaa.id, b);
    await client.delete(member + "/documents/" + b).expect(200);
  });
  await t.test(
    "A closed tender without submissions can start a new round",
    async () => {
      const societyNumber = Number(id.slice(4));
      const developer = await db.pmcDeveloper.create({
        data: { workspaceId, name: "New round" },
      });
      const tender = await db.pmcTender.create({
        data: {
          societyNumber,
          stage: "FLOATED",
          closesAt: new Date(0),
          invitations: {
            create: {
              name: developer.name,
              email: "example@example.test",
              developerId: developer.id,
              answers: { intro: "Saved draft" },
            },
          },
        },
      });
      const url = api + "/tenders/" + tender.id;
      await client
        .post(url + "/cancel")
        .send({ revision: 0, reason: "" })
        .expect(400);
      const result = (
        await client
          .post(url + "/cancel")
          .send({ revision: 0, reason: "No signatories" })
          .expect(200)
      ).body;
      assert.equal(result.stage, "DRAFT");
      assert.equal(result.invitations.length, 0);
      const archived = await db.pmcTenderInvitation.findFirstOrThrow({
        where: { tenderId: tender.id },
      });
      assert.equal(archived.tokenHash, null);
      assert.deepEqual(archived.answers, { intro: "Saved draft" });
      await db.pmcTender.delete({ where: { id: tender.id } });
      await db.pmcDeveloper.delete({ where: { id: developer.id } });
    },
  );
  await t.test(
    "Fee rules, concurrent edits, cancelling, advance, deletion and restore",
    async () => {
      const url = path + "/fees";
      const data = {
        billingAmount: 1800000,
        gst: 18,
        tds: 10,
        retention: 5,
        stages: [1, 2, 3].map((n) => ({
          description: "stage " + n,
          percentage: 33.33,
          gst: 18,
        })),
      };
      let f = (await client.put(url).send(data).expect(200)).body;
      assert.equal(feeSummary(f).amount, 1800000);
      const exact = {
        ...data,
        updatedAt: f.updatedAt,
        stages: [100000, 1700000].map((n) => ({
          description: "stage " + n,
          percentage: n / 18000,
          gst: 18,
        })),
      };
      const responses = await Promise.all(
        [1, 2].map(() => client.put(url).send(exact)),
      );
      assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
      f = responses.find((r) => r.status === 200)!.body;
      assert.equal(feeSummary(f).rows[0].amount, 100000);
      const stageId = f.stages[0].id,
        invoice = url + "/stages/" + stageId + "/invoice",
        payments = url + "/payments",
        date = "2026-04-02";
      const pay = {
        date,
        stageId: null,
        amount: 2000,
        kind: "fee",
        mode: "NEFT",
      };
      f = (
        await client
          .post(payments)
          .send({ ...pay, updatedAt: f.updatedAt })
          .expect(200)
      ).body;
      f = (
        await client
          .post(invoice)
          .send({ date, updatedAt: f.updatedAt })
          .expect(200)
      ).body;
      assert.equal(f.stages[0].invoice.number, "PMCF/" + id + "/01/26-27");
      await client
        .put(url)
        .send({ ...data, updatedAt: f.updatedAt })
        .expect(409);
      for (const bad of [{ advance: 3000 }, { amount: 100001 }])
        await client
          .post(payments)
          .send({ ...pay, stageId, ...bad, updatedAt: f.updatedAt })
          .expect(400);
      f = (
        await client
          .post(payments)
          .send({ ...pay, stageId, advance: 2000, updatedAt: f.updatedAt })
          .expect(200)
      ).body;
      const remove = (n: number) =>
        client
          .delete(payments + "/" + f.payments[n].id)
          .send({ reason: "Reconcile", updatedAt: f.updatedAt });
      await remove(0).expect(409);
      await client.delete(invoice).send({ updatedAt: f.updatedAt }).expect(409);
      const restored = payments + "/" + f.payments[1].id + "/restore";
      f = (await remove(1).expect(200)).body;
      f = (
        await client.post(restored).send({ updatedAt: f.updatedAt }).expect(200)
      ).body;
      f = (await remove(1).expect(200)).body;
      f = (
        await client
          .delete(invoice)
          .send({ updatedAt: f.updatedAt })
          .expect(200)
      ).body;
      await client.post(restored).send({ updatedAt: f.updatedAt }).expect(409);
      f = (await client.post(invoice).send({ date, updatedAt: f.updatedAt }))
        .body;
      assert.equal(f.stages[0].invoice.number, "PMCF/" + id + "/02/26-27");
    },
  );
  await t.test(
    "Employee account, assigned society, TeamSpace, notifications and protected files",
    async () => {
      const employees = api + "/employees",
        team = api + "/teamspace",
        form = {
          name: "Sam",
          mobile: "9876543210",
          email: "sam" + email,
          societyIds: [id],
          modules: ["societies", "teamspace", "society/overview"],
        };
      await client
        .put(api + "/profile/firm")
        .send({ name: "PMC Test" })
        .expect(200);
      let emp = (await client.post(employees).send(form).expect(201)).body;
      await client.post(employees).send(form).expect(409);
      const staff = request.agent(app);
      const login = async (status: number) => {
        const { body } = await staff
          .post(api + "/auth/employee/send-otp")
          .send({ mobile: form.mobile })
          .expect(200);
        await staff
          .post(api + "/auth/employee/verify-otp")
          .send({ challenge: body.challenge, otp: "2121" })
          .expect(status);
      };
      await login(200);
      assert.equal((await staff.get(api + "/societies")).body.length, 1);
      await staff.get(api + "/societies/" + second.id + "/fees").expect(404);
      await staff.get(path + "/fees").expect(403);
      await staff.get(api + "/employees").expect(403);
      const file = (
        await client
          .post(api + "/files")
          .field("purpose", "task")
          .attach("file", Buffer.alloc(25 * 1024 * 1024, 1), "task.bin")
          .expect(201)
      ).body;
      await client
        .post(api + "/files")
        .field("purpose", "task")
        .attach("file", Buffer.alloc(26 * 1024 * 1024, 1), "task.bin")
        .expect(413);
      let task = (
        await client
          .post(team + "/tasks")
          .send({
            title: "Collect records",
            societyId: id,
            assigneeId: emp.id,
            newTopic: "New topic",
            dueDate: "2026-01-02",
            fileIds: [file.id],
          })
          .expect(201)
      ).body;
      assert.equal(task.assignee, "Sam");
      const taskPath = team + "/tasks/" + task.id;
      await client.delete(api + "/files/" + file.id).expect(409);
      await staff.get(api + "/files/" + file.id).expect(200);
      const reminders = async () =>
        (await staff.get(api + "/notifications").expect(200)).body.filter(
          (n: { id: string }) => n.id.startsWith("due:"),
        );
      const [reminder] = await reminders();
      assert.equal(reminder.title, "Overdue · Collect records");
      await staff
        .post(api + "/notifications/read")
        .send({ ids: [reminder.id] })
        .expect(204);
      assert.ok((await reminders())[0].readAt);
      const update = { updatedAt: task.updatedAt, status: "Completed" };
      task = (await staff.patch(taskPath).send(update).expect(200)).body;
      assert.ok(task.completedOn);
      assert.deepEqual(await reminders(), []);
      assert.equal(task.history[0].text, "moved it to Completed");
      await staff.patch(taskPath).send(update).expect(409);
      await client
        .post(taskPath + "/comments")
        .send({ text: "Thanks" })
        .expect(200);
      const notes = (await staff.get(api + "/notifications")).body;
      assert.equal(notes.length, 2);
      await staff
        .post(api + "/notifications/read")
        .send({ ids: notes.map((n: { id: string }) => n.id) })
        .expect(204);
      await client.delete(team + "/topics/" + task.topicId).expect(204);
      assert.equal((await staff.get(team)).body.tasks[0].topicId, "");
      emp = (
        await client
          .delete(employees + "/" + emp.id)
          .send({ reason: "Left" })
          .expect(200)
      ).body;
      await staff.get(team).expect(401);
      await login(401);
      await client
        .post(employees + "/" + emp.id + "/restore")
        .send({ updatedAt: emp.updatedAt })
        .expect(200);
      await login(200);
    },
  );
});
