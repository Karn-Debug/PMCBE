import { randomInt, randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";

test("Hosted employee login verifies delivery, scopes email fallback and restores a secure session", async (t) => {
  if (new URL(process.env.DATABASE_URL!).hostname !== "127.0.0.1")
    return t.skip("Local database only");
  const previous = { ...process.env };
  Object.assign(process.env, {
    NODE_ENV: "production",
    VERCEL: "1",
    EMPLOYEE_DEFAULT_OTP: "2121",
    BREVO_API_KEY: "mock",
    BREVO_SMS_SENDER: "",
    BREVO_SENDER_EMAIL: "test@example.com",
  });
  const { app } = await import("../src/app.js");
  const { db } = await import("../src/config/database.js");
  const mobile = String(randomInt(6000000000, 9999999999));
  const ids = [randomUUID(), randomUUID()];
  const email = "employee@example.com";
  const api = "/api/pmc/auth";
  t.after(async () => {
    process.env = previous;
    await db.pmcEmployeeLogin.deleteMany({ where: { mobile } });
    const where = { workspaceId: { in: ids } };
    await db.pmcEmployee.deleteMany({ where });
    await db.pmcUser.deleteMany({ where });
    await db.pmcWorkspace.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  });
  for (const id of ids)
    await db.pmcWorkspace.create({
      data: {
        id,
        employees: {
          create: {
            name: "Test",
            email,
            mobile,
            allSocieties: true,
            modules: ["societies", "society/overview"],
            designation: "",
            department: "",
            addedBy: "Test",
            societyIds: [],
          },
        },
      },
    });
  let smsOk = false,
    mailOk = true,
    code = "",
    mails = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const payload = JSON.parse(String(init.body));
    if (url.endsWith("/transactionalSMS/send")) {
      assert.equal(payload.recipient, "91" + mobile);
      if (!smsOk) return Response.json({}, { status: 402 });
      code = payload.content.match(/\b\d{4}\b/)[0];
    } else {
      assert.equal(url, "https://api.brevo.com/v3/smtp/email");
      assert.deepEqual(payload.to, [{ email }]);
      mails++;
      if (!mailOk) return Response.json({}, { status: 401 });
      code = payload.htmlContent.match(/>(\d{4})<\/div>/)[1];
    }
    return Response.json({ messageId: "mock" });
  });
  const send = () =>
    request(app)
      .post(api + "/employee/send-otp")
      .send({ mobile });
  const verify = (challenge: string, otp: string) =>
    request(app)
      .post(api + "/employee/verify-otp")
      .send({ challenge, otp });
  const { body } = await send().expect(200);
  assert.equal(body.delivery, "email");
  assert.equal(body.local, undefined);
  assert.match(code, /^\d{4}$/);
  await verify(body.challenge, code === "2121" ? "0000" : "2121").expect(401);
  const success = await verify(body.challenge, code).expect(200);
  assert.equal(success.body.companies.length, 2);
  const cookie = success.headers["set-cookie"][0];
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  await request(app)
    .get(api + "/me")
    .set("Cookie", cookie.split(";")[0])
    .expect(200);
  await verify(body.challenge, code).expect(401);

  process.env.BREVO_SMS_SENDER = "Stallion";
  const fallback = await send().expect(200);
  assert.equal(fallback.body.delivery, "email");
  await verify(fallback.body.challenge, code).expect(200);
  mailOk = false;
  const failed = await send().expect(503);
  assert.equal(failed.body.challenge, undefined);
  assert.equal(
    await db.pmcEmployeeLogin.count({
      where: { mobile, codeHash: { not: null } },
    }),
    0,
  );

  const before = mails;
  mailOk = true;
  await db.pmcEmployee.updateMany({
    where: { workspaceId: ids[1] },
    data: { email: "other@example.com" },
  });
  await send().expect(503);
  assert.equal(mails, before);
  smsOk = true;
  const sms = await send().expect(200);
  assert.equal(sms.body.delivery, "sms");
  await verify(sms.body.challenge, code).expect(200);
  assert.equal(mails, before);
});
