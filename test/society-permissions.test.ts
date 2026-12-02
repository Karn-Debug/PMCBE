import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import bcrypt from "bcryptjs";
import request from "supertest";
import { app } from "../src/app.js";
import { db } from "../src/config/database.js";
import { societyRef } from "../src/services/atelier-society.service.js";

test("a society links a citizen-search match and reads its saved proposal within its workspace", async (t) => {
  if (
    !["127.0.0.1", "localhost"].includes(
      new URL(process.env.DATABASE_URL!).hostname,
    )
  )
    return t.skip("Requires local PostgreSQL");
  const workspaceId = randomUUID(),
    other = randomUUID();
  const email = workspaceId + "@example.test",
    password = randomUUID();
  await db.atelierWorkspace.createMany({
    data: [{ id: workspaceId }, { id: other }],
  });
  t.after(async () => {
    await db.atelierSociety.deleteMany({
      where: { workspaceId: { in: [workspaceId, other] } },
    });
    await db.atelierUser.deleteMany({ where: { workspaceId } });
    await db.atelierWorkspace.deleteMany({
      where: { id: { in: [workspaceId, other] } },
    });
    await db.$disconnect();
  });
  await db.atelierUser.create({
    data: {
      workspaceId,
      email,
      name: "Permission test",
      passwordHash: await bcrypt.hash(password, 4),
    },
  });
  const society = await db.atelierSociety.create({
    data: { workspaceId, societyName: "Test society", ctsNumber: "762" },
  });
  const foreign = await db.atelierSociety.create({
    data: { workspaceId: other, societyName: "Other society" },
  });
  const base = "/api/pmc/societies";
  const path = base + "/" + societyRef(society.number) + "/permissions";
  const foreignPath = base + "/" + societyRef(foreign.number) + "/permissions";
  const proposal = "P-21143/2024/(762)/D Ward/GIRGAUM";

  const calls: string[] = [];
  let failure = false;
  t.mock.method(globalThis, "fetch", async (input: URL, init: RequestInit) => {
    const url = new URL(input);
    assert.equal(url.hostname, "citizen-search-bsqoooz56-stallion7.vercel.app");
    calls.push(url.pathname);
    const body = JSON.parse(String(init.body));
    if (url.pathname === "/api/citizen-search") {
      assert.equal(body.ctsNo, "762");
      assert.equal(body.details, false);
      return Response.json({
        result: { records: [{ projectNo: proposal }], totalRecords: 1 },
      });
    }
    assert.equal(url.pathname, "/api/citizen-search/project");
    assert.equal(body.projectNo, proposal);
    assert.ok(body.sections.includes("nocApplications"));
    if (failure)
      return new Response("private upstream failure", { status: 502 });
    return Response.json({
      success: true,
      projectNo: proposal,
      details: { fileNumber: proposal, notesheets: [] },
      extra: { retained: true },
    });
  });
  const client = request.agent(app);
  await client.get(path + "/structure").expect(401);
  const login = await client
    .post("/api/pmc/auth/login")
    .send({ email, password })
    .expect(200);
  const actor = login.body.id;
  await client.get(foreignPath + "/structure").expect(404);
  assert.equal((await client.get(path + "/structure")).body.initialized, false);
  await Promise.all(
    [1, 2].map(() => client.post(path + "/structure/initialize").expect(204)),
  );
  const structure = async () =>
    (await client.get(path + "/structure").expect(200)).body;
  const initial = await structure();
  assert.equal(initial.groups.length, 3);
  const [pre, iod, post] = initial.groups;
  assert.deepEqual(iod.children.map((r: any) => r.head_key).sort(), [
    "further_cc",
    "oc",
    "plinth_cc",
  ]);
  assert.equal(calls.length, 0);
  const masters = (await client.get("/api/pmc/permission-masters").expect(200))
    .body;
  assert.equal(masters.length, 303);
  assert.equal(masters.filter((r: any) => r.active).length, 302);
  const globalMaster = masters.find((r: any) => r.ref);
  await client
    .put("/api/pmc/permission-masters/" + globalMaster.id)
    .send({ name: "Edited global" })
    .expect(403);
  assert.equal(
    (
      await db.pmcPermissionMaster.findUniqueOrThrow({
        where: { id: globalMaster.id },
      })
    ).name,
    globalMaster.name,
  );
  const madeMaster = (
    await client
      .post("/api/pmc/permission-masters")
      .send({ name: "Workspace permission", type: "CC", schemes: ["33(9)"] })
      .expect(200)
  ).body;
  await client
    .put("/api/pmc/permission-masters/" + madeMaster.id)
    .send({ ...{ name: "Updated workspace permission", active: false } })
    .expect(200);
  const add = (data: object) => client.post(path + "/structure").send(data);
  const global = (
    await add({
      parentId: pre.id,
      masterId: masters.find((r: any) => r.active).id,
    }).expect(200)
  ).body;
  await add({ parentId: pre.id, masterId: global.masterId }).expect(409);
  await add({ parentId: iod.id, name: "Invalid branch" }).expect(400);
  await add({ parentId: pre.id, masterId: madeMaster.id }).expect(404);
  const custom = (
    await add({
      parentId: iod.children[0].id,
      name: "Fire review",
      teamId: actor,
      remark: "Site inspection",
    }).expect(200)
  ).body;
  const updatedMasters = (
    await client.get("/api/pmc/permission-masters").expect(200)
  ).body;
  assert.ok(
    updatedMasters.some(
      (m: any) => m.id === custom.masterId && m.name === "Fire review",
    ),
  );
  await client
    .patch(path + "/structure/" + iod.id)
    .send({ expDate: "2027-04-20", remark: "IOD review" })
    .expect(200);
  await client
    .patch(path + "/structure/" + iod.id)
    .send({ name: "Renamed IOD" })
    .expect(400);
  const more = masters
    .filter((m: any) => m.active && m.id !== global.masterId)
    .slice(0, 2);
  await add([
    { parentId: pre.id, masterId: more[0].id },
    { parentId: iod.id, name: "Bad parent" },
  ]).expect(400);
  const batch = await add(
    more.map((m: any) => ({ parentId: pre.id, masterId: m.id })),
  ).expect(200);
  assert.equal(batch.body.length, 2);
  const sub = (
    await add({ parentId: custom.id, name: "Inspection signoff" }).expect(200)
  ).body;
  await client
    .patch(path + "/structure/" + custom.id)
    .send({ parentId: sub.id })
    .expect(400);
  await client
    .patch(path + "/structure/" + custom.id)
    .send({ parentId: post.id, consultantId: actor, expDate: "2027-01-01" })
    .expect(200);
  await client
    .patch(path + "/structure/" + sub.id)
    .send({ status: "applied" })
    .expect(200);
  const files = path + "/structure/" + sub.id + "/files";
  const file = (
    await client
      .post(files)
      .field("kind", "certificate")
      .attach("file", Buffer.from("%PDF-1.4 test"), "cert.pdf")
      .expect(201)
  ).body;
  const branch = (await structure()).groups[2].children[0];
  assert.equal(branch.permission_status, "approved");
  assert.equal(branch.children[0].permission_phase, "post_iod");
  const view = await client.get(files + "/" + file.id + "/view").expect(200);
  assert.match(view.headers["content-disposition"], /^inline/);
  assert.equal(view.body.toString(), "%PDF-1.4 test");
  await client
    .get(files + "/" + file.id + "/download")
    .expect("content-disposition", /^attachment/)
    .expect(200);
  await client
    .get(foreignPath + "/structure/" + sub.id + "/files/" + file.id + "/view")
    .expect(404);
  await client
    .patch(files + "/" + file.id)
    .send({ kind: "drawings", remark: "Updated", expDate: "2027-01-01" })
    .expect(204);
  assert.equal(
    (await structure()).groups[2].children[0].children[0].permission_status,
    "applied",
  );
  await client.delete(files + "/" + file.id).expect(204);
  await client
    .patch(path + "/structure/settings")
    .send({ days: 12 })
    .expect(204);
  assert.equal((await structure()).expiry_days, 12);
  await client.delete(path + "/structure/" + custom.id).expect(409);
  await client.delete(path + "/structure/" + sub.id).expect(204);
  await client.get(path + "/project").expect(409);
  assert.equal(
    (
      await client
        .post(path + "/search")
        .send({ ctsNo: "762" })
        .expect(200)
    ).body.records[0].projectNo,
    proposal,
  );
  await client
    .post(path + "/project/sync")
    .send({ projectNo: proposal })
    .expect(204);
  assert.equal(
    (await client.get(path + "/project").expect(200)).body.response.extra
      .retained,
    true,
  );
  await client.get(path + "/project").expect(200);
  assert.equal(calls.length, 2);
  failure = true;
  await client.post(path + "/project/sync").expect(502);
  assert.equal(
    (await client.get(path + "/project")).body.response.details.fileNumber,
    proposal,
  );
  await client
    .post(path + "/search")
    .send({ ctsNo: "762" })
    .expect(409);
});
