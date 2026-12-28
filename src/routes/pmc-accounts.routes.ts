import { Router, type RequestHandler } from "express";
import { timingSafeEqual, createHash } from "node:crypto";
import ExcelJS from "exceljs";
import * as accounts from "../services/pmc-accounts.service.js";
import { HttpError } from "../utils/http-error.js";
import { rateLimit } from "express-rate-limit";

const router = Router();
const admin = Router();
const limit = (count: number) =>
  rateLimit({
    windowMs: 15 * 60000,
    limit: count,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many requests. Try again in 15 minutes." },
  });
const digest = (s: string) => createHash("sha256").update(s).digest();
const authorized: RequestHandler = (req, res, next) => {
  const secret = process.env.AUTH_KEY?.trim();
  if (!secret || secret.length < 32)
    throw new HttpError(503, "Account administration is not configured.");
  const key = req.get("X-Auth-Key");
  if (!key || !timingSafeEqual(digest(key), digest(secret)))
    throw new HttpError(401, "Invalid admin key.");
  next();
};
router.post("/auth/request-access", limit(15), async (req, res) => {
  await accounts.requestAccess(req.body);
  res.status(202).json({
    message: "Request received. New applications are reviewed by Stallion.",
  });
});
router.use("/admin/users", limit(300), authorized, admin);
admin.get("/", async (req, res) => {
  res.json(await accounts.accounts(req.query));
});
admin.post("/", async (req, res) => {
  res.status(201).json(await accounts.provision(req.body));
});
admin.get("/export", async (req, res) => {
  const { rows } = await accounts.accounts(req.query, true);
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("PMC companies", {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  const labels = [
    "Company",
    "Contact",
    "Email",
    "Mobile",
    "Status",
    "Address",
    "Team size",
    "GSTIN",
    "PAN",
    "Registration",
    "Created (UTC)",
    "Rejection reason",
    "Account ID",
    "Workspace ID",
    "Username",
  ];
  const widths = [32, 26, 38, 17, 16, 46, 14, 23, 17, 24, 25, 38, 34, 40, 32];
  sheet.columns = labels.map((header, i) => ({ header, width: widths[i] }));
  sheet.autoFilter = "A1:O1";
  for (const r of rows) {
    const row = sheet.addRow([
      r.companyName,
      r.name,
      r.email,
      r.mobile,
      r.status,
      r.address,
      r.size,
      r.gstin,
      r.pan,
      r.registrationNo,
      r.createdAt.toISOString().slice(0, 19).replace("T", " "),
      r.reason,
      r.id,
      r.workspaceId,
      r.username,
    ]);
    row.alignment = { vertical: "middle", wrapText: true };
    if (row.number % 2 === 0)
      row.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FFF1F6FD" },
      };
  }
  const head = sheet.getRow(1);
  head.font = { bold: true, color: { argb: "FFFFFFFF" } };
  head.height = 24;
  head.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF092441" },
  };
  head.alignment = { vertical: "middle" };
  res
    .attachment("pmc-users.xlsx")
    .type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    .send(Buffer.from(await book.xlsx.writeBuffer()));
});
admin.get("/:id", async (req, res) => {
  res.json(await accounts.account(req.params.id));
});
admin.patch("/:id", async (req, res) => {
  res.json(await accounts.update(req.params.id, req.body));
});
admin.post("/:id/approve", async (req, res) => {
  res.json(await accounts.provision(undefined, req.params.id));
});
admin.post("/:id/reject", async (req, res) => {
  res.json(await accounts.reject(req.params.id, req.body));
});
admin.post("/:id/deactivate", async (req, res) => {
  res.json(await accounts.deactivate(req.params.id));
});
admin.post("/:id/reactivate", async (req, res) => {
  res.json(await accounts.renew(req.params.id, true));
});
admin.post("/:id/resend", async (req, res) => {
  res.json(await accounts.renew(req.params.id, false));
});
admin.use((_req, res) => {
  res.status(404).json({ error: "Endpoint not found." });
});
export default router;
