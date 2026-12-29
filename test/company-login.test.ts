import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, randomInt } from "node:crypto";
import { Resolver } from "node:dns/promises";
import request from "supertest";
import { loginLimit } from "../src/middleware/rate-limit.middleware.js";
import { app } from "../src/app.js";
import { db } from "../src/config/database.js";

test("Username invitations, mobile sessions and workspace routing", async (t) => {
  if (new URL(process.env.DATABASE_URL!).hostname !== "127.0.0.1")
    return t.skip("Local only");
  const uid = randomUUID(),
    mobile = String(randomInt(6000000000, 9000000000));
  const api = "/api/pmc",
    auth = api + "/auth",
    admin = api + "/admin/users",
    key = randomUUID();
  const mail: string[] = [];
  let smsCode = "";
  Object.assign(process.env, {
    AUTH_KEY: key,
    PMC_NEW_SIGN_IN: "1",
    NODE_ENV: "test",
    EMPLOYEE_DEFAULT_OTP: "2121",
    BREVO_API_KEY: "mock",
    BREVO_SENDER_EMAIL: "qa@example.com",
    PMC_PORTAL_ORIGIN: "https://pmc.example.com",
  });
  t.mock.method(Resolver.prototype, "resolveMx", async () => [
    { exchange: "mx.example.com" },
  ]);
  t.mock.method(globalThis, "fetch", async (url: string, opts: RequestInit) => {
    if (url === "https://api.brevo.com/v3/transactionalSMS/send") {
      const sms = JSON.parse(String(opts.body));
      assert.equal(sms.recipient, "91" + mobile);
      smsCode = sms.content.match(/\b\d{4}\b/)[0];
      return Response.json({ messageId: "test" });
    }
    assert.equal(url, "https://api.brevo.com/v3/smtp/email");
    mail.push(JSON.parse(String(opts.body)).htmlContent);
    return Response.json({ messageId: "test" });
  });
  const companies: string[] = [];
  t.after(async () => {
    await db.pmcEmployeeLogin.deleteMany({ where: { mobile } });
    for (const workspaceId of companies) {
      await db.pmcEmployee.deleteMany({ where: { workspaceId } });
      await db.pmcSociety.deleteMany({ where: { workspaceId } });
      await db.pmcUser.deleteMany({ where: { workspaceId } });
      await db.pmcWorkspace.delete({ where: { id: workspaceId } });
    }
    await db.$disconnect();
  });
  const pw = randomUUID();
  async function setup(i: number) {
    const email = uid + i + "@example.com",
      companyName = "Firm " + i;
    const data = {
      name: "Owner",
      companyName,
      email,
      mobile: String(Number(mobile) + i),
      address: "Mumbai",
    };
    const {
      body: { user, delivery },
    } = await request(app)
      .post(admin)
      .set("X-Auth-Key", key)
      .send(data)
      .expect(201);
    companies.push(user.workspaceId);
    assert.equal(delivery, "sent");
    assert.match(user.username, new RegExp("^firm" + i + "[0-9]{3}$"));
    const html = mail.at(-1)!;
    assert.ok(html.includes(user.username));
    assert.doesNotMatch(html, /Temporary password/);
    const invite = { email, token: /invite=([a-f0-9]+)/.exec(html)![1] };
    const client = request.agent(app);
    for (let n = 0; n < (i === 1 ? 2 : 1); n++)
      await client
        .post(auth + "/invitation")
        .send(invite)
        .expect(200);
    await client
      .post(auth + "/set-password")
      .send({ ...invite, password: pw })
      .expect(200);
    await client
      .post(auth + "/set-password")
      .send({ ...invite, password: pw })
      .expect(401);
    await client
      .post(auth + "/login")
      .send({ email, password: pw })
      .expect(401);
    await client
      .post(auth + "/login")
      .send({ username: user.username.toUpperCase(), password: pw })
      .expect(200);
    assert.equal(
      (await client.get(auth + "/me").expect(200)).body.username,
      user.username,
    );
    await client
      .put(api + "/profile/firm")
      .send({ name: "changed" })
      .expect(409);
    await client
      .post(api + "/employees")
      .send({ name: "Invalid", mobile, email: "wrong@example.cpm" })
      .expect(400);
    const society = (
      await client
        .post(api + "/societies")
        .send({ societyName: "Society " + i, city: "Mumbai", numberOfUnits: 0 })
        .expect(201)
    ).body;
    const modules = [
      "dashboard",
      "societies",
      "society/overview",
      "teamspace",
      "developer-vault",
      "tenders",
      "permission-masters",
      ...(i === 1 ? ["society/pmc-engagement"] : []),
    ];
    const emp = (
      await client
        .post(api + "/employees")
        .send({
          mobile,
          name: "An employee",
          modules,
          allSocieties: i === 1,
          societyIds: [society.id],
          email: uid + "staff@example.com",
        })
        .expect(201)
    ).body;
    await client
      .post(api + "/tenders")
      .send({ societyId: society.id })
      .expect(200);
    return {
      client,
      emp,
      society,
      workspaceId: user.workspaceId,
      username: user.username,
    };
  }
  const a = await setup(1),
    b = await setup(2);
  const employees = api + "/employees";
  const duplicate = await a.client
    .post(employees)
    .send({ name: "Duplicate", mobile: "+91 " + mobile })
    .expect(409);
  assert.match(duplicate.body.fields.mobile, /mobile number/);
  const extra = {
    name: "Other",
    mobile: "9" + mobile.slice(1),
    modules: ["teamspace"],
    allSocieties: true,
  };
  const raced = await Promise.all(
    [1, 2].map(() => b.client.post(employees).send(extra)),
  );
  assert.deepEqual(raced.map((r) => r.status).sort(), [201, 409]);
  const other = raced.find((r) => r.status === 201)!.body;
  await b.client
    .patch(employees + "/" + other.id)
    .send({ mobile, updatedAt: other.updatedAt })
    .expect(409);
  assert.equal((await b.client.get(employees)).body.length, 2);
  assert.equal(mail.length, 2);
  const reset = async (username: string) =>
    (
      await request(app)
        .post(auth + "/forgot-password")
        .send({ username })
        .expect(200)
    ).body;
  const ghost = await reset("missing123");
  assert.equal(mail.length, 2);
  const real = await reset(b.username);
  assert.deepEqual(Object.keys(ghost), Object.keys(real));
  const code = />(\d{6})<\/div>/.exec(mail.at(-1)!)![1];
  await request(app)
    .post(auth + "/reset-password")
    .send({ challenge: real.challenge, code, password: pw })
    .expect(204);
  await b.client.get(auth + "/me").expect(401);
  await b.client
    .post(auth + "/login")
    .send({ username: b.username, password: pw })
    .expect(200);
  const hidden = (
    await b.client
      .post(api + "/societies")
      .send({ societyName: "Hidden", city: "Mumbai", numberOfUnits: 0 })
      .expect(201)
  ).body;
  // The two owners and the employee share supertest's loopback IP. Start
  // the employee flow with a fresh attempt budget.
  await loginLimit.resetKey("127.0.0.1");
  const staff = request.agent(app);
  const send = async () =>
    (
      await staff
        .post(auth + "/employee/send-otp")
        .send({ mobile })
        .expect(200)
    ).body.challenge;
  const verify = (challenge: string, otp = "2121") =>
    staff.post(auth + "/employee/verify-otp").send({ challenge, otp });
  process.env.EMPLOYEE_DEFAULT_OTP = "";
  process.env.BREVO_SMS_SENDER = "Stallion";
  const blocked = await send();
  assert.match(smsCode, /^[1-9]\d{3}$/);
  for (let i = 0; i < 5; i++) await verify(blocked, "0000").expect(401);
  await verify(blocked, smsCode).expect(401);
  delete process.env.EMPLOYEE_DEFAULT_OTP;
  const challenge = await send();
  process.env.NODE_ENV = "production";
  await verify(challenge).expect(401);
  process.env.NODE_ENV = "test";
  await verify(challenge, "0000").expect(401);
  const verified = await verify(challenge).expect(200);
  assert.match(verified.headers["set-cookie"][0], /pmc_session=emp_.*HttpOnly/);
  const reply = verified.body;
  assert.equal(reply.id, a.emp.id);
  assert.equal(reply.companies[0].workspaceId, a.workspaceId);
  process.env.NODE_ENV = "production";
  await staff.get(auth + "/me").expect(401);
  process.env.NODE_ENV = "test";
  assert.equal(reply.companies.length, 2);
  await verify(challenge).expect(401);
  assert.deepEqual((await staff.get(auth + "/me").expect(200)).body, reply);
  const ss = (await staff.get(api + "/societies").expect(200)).body;
  assert.equal(ss.length, 2);
  assert.deepEqual(ss.map((s: any) => s.companyName).sort(), [
    "Firm 1",
    "Firm 2",
  ]);
  await staff.get(api + "/societies/" + hidden.id).expect(404);
  // The existing token sees grants being narrowed without another login.
  b.emp = (
    await b.client
      .patch(employees + "/" + b.emp.id)
      .send({
        modules: b.emp.modules
          .filter((key: string) => key !== "society/overview")
          .concat("society/billing"),
        updatedAt: b.emp.updatedAt,
      })
      .expect(200)
  ).body;
  const limited = (await staff.get(api + "/societies").expect(200)).body;
  assert.equal(limited.length, 2);
  assert.ok(
    "contactNumber" in
      limited.find((s: any) => s.workspaceId === a.workspaceId),
  );
  assert.ok(
    !(
      "contactNumber" in
      limited.find((s: any) => s.workspaceId === b.workspaceId)
    ),
  );
  await staff.get(api + "/societies/" + b.society.id).expect(403);
  await staff.get(api + "/societies/" + b.society.id + "/fees").expect(200);
  const terms = api + "/societies/" + a.society.id + "/terms";
  await staff.get(api + "/societies/" + b.society.id + "/terms").expect(403);
  const html =
    '<h2 id="intro" style="line-height:1.8;margin-left:4px;padding-left:1em">Intro</h2><a name="place">One</a><iframe src="https://www.youtube.com/embed/video" onload="bad()"></iframe><iframe src="https://other.example/embed/ignored"></iframe><script>bad()</script>';
  await staff.put(terms).send({ html }).expect(200);
  const saved = (await staff.get(terms).expect(200)).body.html;
  for (const fragment of [
    "line-height",
    "margin-left",
    "padding-left",
    "intro",
    "place",
    "youtube.com",
  ])
    assert.ok(saved.includes(fragment), saved);
  assert.doesNotMatch(saved, /other.example|onload|script/);
  const tenders = (await staff.get(api + "/tenders").expect(200)).body;
  assert.equal(tenders.length, 2);
  assert.ok(tenders.every((r: any) => "closesAt" in r && r.workspaceId));
  for (const item of [a, b]) {
    await staff
      .get(api + "/societies/" + item.society.id)
      .expect(item === a ? 200 : 403);
    await staff
      .post(api + "/developers")
      .send({ workspaceId: item.workspaceId, name: "Builder" })
      .expect(200);
    await staff
      .get(api + "/permission-masters?workspaceId=" + item.workspaceId)
      .expect(200);
  }
  const dev = (await staff.get(api + "/developers").expect(200)).body.rows;
  assert.equal(
    (
      await staff
        .get(api + "/developers?workspaceId=" + a.workspaceId)
        .expect(200)
    ).body.rows.length,
    1,
  );
  assert.equal(dev.length, 2);
  assert.ok(dev.every((r: any) => r.createdAt && r.companyName));
  await staff.get(api + "/developers/export").expect(200);
  await staff
    .post(api + "/developers")
    .send({ name: "Missing company" })
    .expect(400);
  await staff
    .post(api + "/developers")
    .send({ name: "Wrong", workspaceId: "unknown" })
    .expect(403);
  const task = {
    workspaceId: a.workspaceId,
    societyId: a.society.id,
    dueDate: "2027-12-25",
    title: "A only",
  };
  const postTask = (extra: object) =>
    staff.post(api + "/teamspace/tasks").send({ ...task, ...extra });
  await postTask({ assigneeId: b.emp.id }).expect(400);
  await postTask({ societyId: b.society.id }).expect(404);
  const file = (
    await staff
      .post(api + "/files")
      .field("purpose", "task")
      .field("workspaceId", a.workspaceId)
      .attach("file", Buffer.from("Sample"), "doc.txt")
      .expect(201)
  ).body;
  const created = (
    await postTask({ assigneeId: a.emp.id, fileIds: [file.id] }).expect(201)
  ).body;
  assert.equal(created.workspaceId, a.workspaceId);
  assert.equal((await b.client.get(api + "/teamspace")).body.tasks.length, 0);
  assert.equal(
    (await staff.get(api + "/teamspace")).body.tasks[0].companyName,
    "Firm 1",
  );
  await b.client
    .patch(api + "/employees/" + b.emp.id)
    .send({ active: false, updatedAt: b.emp.updatedAt })
    .expect(200);
  assert.equal(
    (await staff.get(auth + "/me").expect(200)).body.companies.length,
    1,
  );
  await staff.get(api + "/societies/" + b.society.id).expect(404);
  await a.client
    .patch(api + "/employees/" + a.emp.id)
    .send({ mobile: String(Number(mobile) + 3), updatedAt: a.emp.updatedAt })
    .expect(200);
  await staff.get(auth + "/me").expect(401);
  await verify(await send()).expect(401);
  await verify(
    (
      await staff
        .post(auth + "/employee/send-otp")
        .send({ mobile: extra.mobile })
        .expect(200)
    ).body.challenge,
  ).expect(200);
  assert.equal(
    (await staff.get(auth + "/me")).body.companies[0].workspaceId,
    b.workspaceId,
  );
  assert.deepEqual((await staff.get(api + "/societies").expect(200)).body, []);
  assert.deepEqual((await staff.get(api + "/registers").expect(200)).body, {
    premises: [],
    documents: [],
    meetings: [],
  });
  await staff.get(api + "/societies/" + b.society.id).expect(403);
  await staff.post(auth + "/logout").expect(204);
  await staff.get(auth + "/me").expect(401);
});
