import { Resolver } from "node:dns/promises";
import { TOP_LEVEL_DOMAINS } from "../src/data/top-level-domains.js";
import test from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { randomUUID } from "node:crypto";
import ExcelJS from "exceljs";
import { app } from "../src/app.js";
import { db } from "../src/config/database.js";
import catalogue from "../src/data/global-permissions.json" with { type: "json" };

test("PMC company requests, owner access and admin lifecycle", async (t) => {
  TOP_LEVEL_DOMAINS.add("test");
  t.mock.method(Resolver.prototype, "resolveMx", async () => [
    { exchange: "mx.example.test", priority: 1 },
  ]);
  if (new URL(process.env.DATABASE_URL!).hostname !== "127.0.0.1")
    return t.skip("Local QA only");
  const uid = randomUUID();
  const key = randomUUID();
  const original = { ...process.env };
  const mail: { to: { email: string }[]; htmlContent: string }[] = [];
  const api = "/api/pmc",
    admin = api + "/admin/users",
    login = api + "/auth/login",
    apply = api + "/auth/request-access";
  const data = {
    name: "Asha & Partners",
    companyName: "Skyline " + uid,
    address: "Mumbai",
    mobile: "9876543210",
    email: uid + "@example.test",
  };
  const headers = { "X-Auth-Key": key };
  const send = (path: string, body: object = {}) =>
    request(app)
      .post(admin + path)
      .set(headers)
      .send(body);
  const get = (path: string) =>
    request(app)
      .get(admin + path)
      .set(headers);
  Object.assign(process.env, {
    AUTH_KEY: key,
    BREVO_API_KEY: "fake",
    BREVO_SENDER_EMAIL: "qa@example.test",
    PMC_PORTAL_ORIGIN: "https://pmc.example.test",
  });
  let fail = false;
  t.mock.method(
    globalThis,
    "fetch",
    async (input: string, init: RequestInit) => {
      assert.equal(input, "https://api.brevo.com/v3/smtp/email");
      if (fail) return Response.json({ error: true }, { status: 503 });
      mail.push(JSON.parse(String(init.body)));
      return Response.json({ messageId: "test" }, { status: 201 });
    },
  );
  t.after(async () => {
    process.env = original;
    const users = await db.pmcUser.findMany({
      where: { email: { startsWith: uid } },
    });
    for (const u of users) {
      await db.pmcSociety.deleteMany({ where: { workspaceId: u.workspaceId } });
      await db.pmcUser.delete({ where: { id: u.id } });
      await db.pmcWorkspace.delete({ where: { id: u.workspaceId } });
    }
    await db.pmcAccessRequest.deleteMany({
      where: { email: { startsWith: uid } },
    });
    await db.$disconnect();
  });
  await request(app).get(admin).expect(401);
  await request(app)
    .get(admin + "/export")
    .set("X-Auth-Key", "bad")
    .expect(401);
  await request(app).post(admin).send(data).expect(401);
  await request(app)
    .post(apply)
    .send({ ...data, active: true })
    .expect(400);
  await request(app).post(apply).send(data).expect(202);
  const repeated = await request(app)
    .post(apply)
    .send({
      ...data,
      email: " " + data.email.toUpperCase() + " ",
      name: "repeated",
    })
    .expect(409);
  assert.deepEqual(Object.keys(repeated.body.fields).sort(), [
    "email",
    "mobile",
  ]);
  const phoneOnly = { ...data, email: uid + "phone@example.test" };
  const emailOnly = { ...data, mobile: "9876543218" };
  const phoneConflict = await request(app)
    .post(apply)
    .send(phoneOnly)
    .expect(409);
  assert.deepEqual(Object.keys(phoneConflict.body.fields), ["mobile"]);
  assert.deepEqual(
    Object.keys((await send("", emailOnly).expect(409)).body.fields),
    ["email"],
  );
  await send("", phoneOnly).expect(409);
  const list = (await get("?status=pending&q=" + uid).expect(200)).body;
  assert.equal(list.total, 1);
  assert.equal(list.rows[0].name, data.name);
  const id = list.rows[0].id;
  await request(app)
    .post(login)
    .send({ email: data.email, password: "test" })
    .expect(401);
  await request(app)
    .post(api + "/auth/forgot-password")
    .send({ email: data.email })
    .expect(200);
  assert.equal(mail.length, 0);
  const approved = (await send("/" + id + "/approve").expect(200)).body;
  assert.equal(approved.delivery, "sent");
  assert.equal(approved.user.id, id);
  assert.ok(!JSON.stringify(approved).includes("passwordHash"));
  await send("/" + id + "/approve").expect(409);
  const first = mail[0].htmlContent;
  assert.match(first, /Asha &amp; Partners/);
  const token = /invite=([a-f0-9]{64})/.exec(first)![1];
  const password = /monospace;font-size:18px">([^<]+)/.exec(first)![1];
  assert.ok(!first.match(/href="[^"]*"/)![0].includes(password));
  const browser = request.agent(app);
  const link = api + "/auth/invitation-login";
  const { body: user } = await browser
    .post(link)
    .send({ email: data.email, token })
    .expect(200);
  assert.equal(user.role, "pmc");
  assert.ok(user.allSocieties && user.modules.includes("tenders"));
  await request(app).post(link).send({ email: data.email, token }).expect(401);
  for (const route of ["/societies", "/tenders", "/employees"]) {
    assert.deepEqual((await browser.get(api + route).expect(200)).body, []);
  }
  assert.equal(
    (await browser.get(api + "/profile/firm").expect(200)).body.name,
    data.companyName,
  );
  assert.equal(
    await db.pmcPermissionMaster.count({
      where: { workspaceId: user.workspaceId, ref: { not: null } },
    }),
    catalogue.length,
  );
  const society = (
    await browser
      .post(api + "/societies")
      .send({ societyName: "First Society", city: "Mumbai", numberOfUnits: 0 })
      .expect(201)
  ).body;
  await request(app).post(apply).send(phoneOnly).expect(409);
  await request(app).post(apply).send(emailOnly).expect(409);
  await send("", phoneOnly).expect(409);
  const other = {
    ...data,
    mobile: "9876543211",
    email: uid + "2@example.test",
  };
  fail = true;
  const second = (await send("", other).expect(201)).body;
  assert.equal(second.delivery, "failed");
  assert.notEqual(second.user.workspaceId, user.workspaceId);
  fail = false;
  const otherId = second.user.id;
  await send("/" + otherId + "/resend").expect(200);
  const pw2 = /monospace;font-size:18px">([^<]+)/.exec(
    mail.at(-1)!.htmlContent,
  )![1];
  const fresh = request.agent(app);
  await fresh
    .post(login)
    .send({ email: other.email, password: pw2 })
    .expect(200);
  assert.deepEqual((await fresh.get(api + "/societies").expect(200)).body, []);
  await fresh.get(api + "/societies/" + society.id).expect(404);
  const editUser = (target: string, values: object) =>
    request(app)
      .patch(admin + "/" + target)
      .set(headers)
      .send(values);
  await editUser(otherId, { mobile: data.mobile }).expect(409);
  await editUser(otherId, { email: data.email.toUpperCase() }).expect(409);
  await editUser(otherId, { mobile: other.mobile, email: other.email }).expect(
    200,
  );
  const profile = api + "/profile/firm";
  const old = (await fresh.get(profile).expect(200)).body;
  await fresh
    .put(profile)
    .send({ ...old, mobile: data.mobile })
    .expect(409);
  await fresh
    .put(profile)
    .send({ ...old, email: data.email })
    .expect(409);
  await fresh.put(profile).send(old).expect(200);
  // Simulate a shared number issued before enforcement. Unrelated edits must work.
  await db.pmcFirm.update({
    where: { workspaceId: second.user.workspaceId },
    data: {
      details: {
        name: data.companyName,
        email: other.email,
        mobile: data.mobile,
      },
    },
  });
  await editUser(otherId, {
    mobile: data.mobile,
    address: "New address",
  }).expect(200);
  await editUser(otherId, { mobile: other.mobile }).expect(200);

  await request(app)
    .patch(admin + "/" + id)
    .set(headers)
    .send({ name: "Asha", companyName: "Updated " + uid })
    .expect(409);
  await request(app)
    .patch(admin + "/" + id)
    .set(headers)
    .send({ name: "Asha" })
    .expect(200);
  assert.equal((await get("/" + id)).body.name, "Asha");
  const exported = await get(
    "/export?status=active&q=" + encodeURIComponent(approved.user.username),
  )
    .buffer(true)
    .parse((r, done) => {
      const data: Buffer[] = [];
      r.on("data", (c) => data.push(Buffer.from(c)));
      r.on("end", () => done(null, Buffer.concat(data)));
    })
    .expect(200);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(exported.body);
  assert.equal(workbook.worksheets[0].rowCount, 2);
  assert.equal(workbook.worksheets[0].getCell("C2").value, data.email);
  await send("/" + id + "/deactivate").expect(200);
  await browser.get(api + "/auth/me").expect(401);
  await browser.post(login).send({ email: data.email, password }).expect(401);
  await send("/" + id + "/reactivate").expect(200);
  const challenge = (
    await browser
      .post(api + "/auth/forgot-password")
      .send({ email: data.email })
      .expect(200)
  ).body.challenge;
  const code = />([0-9]{6})</.exec(mail.at(-1)!.htmlContent)![1];
  const next = randomUUID();
  await browser
    .post(api + "/auth/reset-password")
    .send({ challenge, code, password: next })
    .expect(204);
  await browser
    .post(login)
    .send({ email: data.email, password: next })
    .expect(200);
  assert.equal(
    (await browser.get(api + "/societies").expect(200)).body[0].id,
    society.id,
  );
  await send("/" + id + "/resend").expect(409);
  const previousReset = await fresh
    .post(api + "/auth/forgot-password")
    .send({ email: other.email })
    .expect(200);
  const previousCode = />([0-9]{6})</.exec(mail.at(-1)!.htmlContent)![1];
  const replacement = uid + "4@example.test";
  const updated = await request(app)
    .patch(admin + "/" + otherId)
    .set(headers)
    .send({ email: replacement })
    .expect(200);
  assert.equal(updated.body.delivery, "sent");
  assert.equal(mail.at(-1)!.to[0].email, replacement);
  await fresh.get(api + "/auth/me").expect(401);
  await fresh
    .post(api + "/auth/reset-password")
    .send({
      challenge: previousReset.body.challenge,
      code: previousCode,
      password: randomUUID(),
    })
    .expect(400);
  const denied = {
    ...data,
    mobile: "9876543212",
    email: uid + "3@example.test",
  };
  await request(app).post(apply).send(denied).expect(202);
  const pending = (await get("?status=pending&q=" + uid)).body.rows[0];
  await editUser(pending.id, { mobile: data.mobile }).expect(409);
  await editUser(pending.id, { email: data.email }).expect(409);
  await editUser(otherId, { mobile: denied.mobile }).expect(409);
  await editUser(otherId, { email: denied.email }).expect(409);
  // A legacy conflict discovered during approval must leave the request intact.
  await db.pmcAccessRequest.update({
    where: { id: pending.id },
    data: { mobile: data.mobile },
  });
  await send("/" + pending.id + "/approve").expect(409);
  assert.equal((await get("/" + pending.id)).body.status, "pending");
  await editUser(pending.id, { mobile: denied.mobile }).expect(200);
  const edit = await request(app)
    .patch(admin + "/" + pending.id)
    .set(headers)
    .send({ address: "Mumbai West" })
    .expect(200);
  assert.equal(edit.body.user.address, "Mumbai West");
  assert.equal(edit.body.user.status, "pending");
  await send("/" + pending.id + "/reject", { reason: "Incomplete" }).expect(
    200,
  );
  assert.equal((await get("/" + pending.id)).body.status, "rejected");
  await send("/" + pending.id + "/approve").expect(409);
  const race = {
    ...data,
    mobile: "9876543213",
    email: uid + "race@example.test",
  };
  const replies = await Promise.all([
    request(app).post(apply).send(race),
    request(app)
      .post(apply)
      .send({ ...race, email: uid + "parallel@example.test" }),
  ]);
  assert.deepEqual(replies.map((r) => r.status).sort(), [202, 409]);
  assert.ok(replies.find((r) => r.status === 409)?.body.fields.mobile);
  assert.equal(
    await db.pmcAccessRequest.count({ where: { mobile: race.mobile } }),
    1,
  );
  const cross = {
    ...data,
    mobile: "9876543214",
    email: uid + "cross@example.test",
  };
  const outcomes = await Promise.all([
    request(app).post(apply).send(cross),
    send("", { ...cross, email: uid + "owner@example.test" }),
  ]);
  assert.equal(
    outcomes.filter((r) => r.status === 201 || r.status === 202).length,
    1,
  );
  assert.ok(outcomes.find((r) => r.status === 409)?.body.fields.mobile);

  await request(app)
    .post(login)
    .send({ email: denied.email, password })
    .expect(401);
});
