import { tag } from "../middleware/workspace-access.js";
import { Router, type RequestHandler } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import sanitize from "sanitize-html";
import { db } from "../config/database.js";
import { HttpError } from "../utils/http-error.js";
import {
  findSociety,
  societyNumber,
  updateSocieties,
} from "../services/pmc-society.service.js";
import {
  write,
  event,
  checkVersion,
  short,
  required,
  json,
  reason,
  attach,
  today,
  type Tx,
  type Actor,
} from "../services/workspace.js";
import {
  invoiceNumber,
  feeSummary,
  canRemovePayment,
  restoreProblem,
  paymentProblem,
  stagesAddUp,
  type SocietyFees,
} from "../services/fee-math.js";

const router = Router();
router.put("/societies/:id/committee", async (req, res) => {
  const { committee, updatedAt } = z
    .object({
      committee: z.object({}).passthrough(),
      updatedAt: z.iso.datetime(),
    })
    .parse(req.body);
  const [saved] = await updateSocieties(
    res.locals.pmc.workspaceId,
    [{ id: req.params.id, fields: { committee }, updatedAt }],
    res.locals.pmc,
  );
  res.json({ ...saved, ...tag(res.locals.pmc) });
});
const terms = ["/societies/:id/terms", "/terms/standard"];
const htmlOptions: sanitize.IOptions = {
  allowedTags: [
    ...sanitize.defaults.allowedTags,
    "img",
    "iframe",
    "font",
    "u",
    "s",
    "strike",
    "mark",
    "sub",
    "sup",
  ],
  allowedAttributes: {
    "*": ["style", "dir", "align", "class"],
    a: ["href", "title", "name", "id"],
    h1: ["id"],
    h2: ["id"],
    h3: ["id"],
    h4: ["id"],
    h5: ["id"],
    h6: ["id"],
    iframe: ["src", "width", "height", "title", "allowfullscreen"],
    img: ["src", "width", "height", "alt"],
    td: ["colspan", "rowspan"],
    th: ["colspan", "rowspan"],
    font: ["color", "size", "face"],
    ol: ["start", "type"],
  },
  allowedClasses: { "*": ["terms-page-break"] },
  allowedSchemes: ["https", "http", "mailto"],
  allowedIframeHostnames: [
    "youtube.com",
    "www.youtube.com",
    "www.youtube-nocookie.com",
    "player.vimeo.com",
  ],
  allowedSchemesByTag: { img: ["https", "data"], iframe: ["https"] },
  exclusiveFilter: (f) =>
    (f.tag === "iframe" &&
      !/^https:\/\/(?:(?:www\.)?youtube\.com\/embed\/|www\.youtube-nocookie\.com\/embed\/|player\.vimeo\.com\/video\/)[\w-]+(?:[?#][^\s]*)?$/i.test(
        f.attribs.src || "",
      )) ||
    (f.tag === "img" &&
      !/^https:\/\/|^data:image\/(png|jpe?g|webp|gif);base64,/i.test(
        f.attribs.src || "",
      )),
  allowedStyles: {
    "*": {
      color: [/^[\w#(),.%\s-]+$/],
      "background-color": [/^[\w#(),.%\s-]+$/],
      "line-height": [/^(?:\d+(?:\.\d+)?|\.\d+)(?:px|pt|em|rem|%)?$/],
      "margin-left": [
        /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:px|pt|em|rem|%|cm|mm|in)?$/,
      ],
      "padding-left": [/^(?:\d+(?:\.\d+)?|\.\d+)(?:px|pt|em|rem|%|cm|mm|in)?$/],
      "font-size": [/^[\d.]+(px|em|pt|%)$/],
      "font-family": [/^[\w ,"'-]+$/],
      "text-align": [/^(left|right|center|justify)$/],
      "font-weight": [/^(normal|bold|\d00)$/],
      "font-style": [/^italic$/],
      "text-decoration": [/^[a-z -]+$/],
      width: [/^[\d.]+(%|px)$/],
    },
  },
};
const handleTerms: RequestHandler = async (req, res) => {
  const actor: Actor = res.locals.pmc,
    workspaceId = actor.workspaceId,
    scope = String(req.params.id || "standard");
  if (scope !== "standard")
    await findSociety(workspaceId, societyNumber(scope));
  const select = { html: true, updatedAt: true };
  const latest = (tx: Tx) =>
    tx.pmcTerms.findFirst({
      where: { workspaceId, scope },
      orderBy: { updatedAt: "desc" },
      select,
    });
  if (req.method === "GET") {
    res.json(await latest(db));
    return;
  }
  const body = z
    .object({
      html: z.string().max(10 * 1024 * 1024),
      updatedAt: z.iso.datetime().optional(),
    })
    .parse(req.body);
  const html = sanitize(body.html, htmlOptions);
  res.json(
    await write(async (tx) => {
      const old = await latest(tx);
      checkVersion(old?.updatedAt, body.updatedAt);
      if (scope !== "standard")
        await event(
          tx,
          actor,
          scope,
          "Updated contract terms",
          "/societies/" + scope + "/pmc-engagement",
        );
      return tx.pmcTerms.create({ data: { workspaceId, scope, html }, select });
    }),
  );
};
router.get(terms, handleTerms).put(terms, handleTerms);
const percent = z.number().min(0).max(100);
const structure = z.object({
  billingAmount: z.number().positive().max(1e13),
  gst: percent,
  tds: percent,
  retention: percent,
  stages: z
    .array(
      z.object({
        id: required.optional(),
        description: required,
        percentage: percent.positive(),
        gst: percent,
      }),
    )
    .min(1)
    .max(500),
});
const currency = z
  .number()
  .min(0)
  .max(1e13)
  .refine(
    (n) => Math.abs(n - Math.round(n * 100) / 100) < 0.000001,
    "Use up to two decimal places.",
  );
const payment = z.object({
  stageId: required.nullable(),
  date: z.iso.date(),
  kind: z.enum(["fee", "gst", "tds", "debit"]),
  amount: currency,
  advance: currency.default(0),
  mode: z
    .enum([
      "Cash",
      "Cheque",
      "NEFT",
      "RTGS",
      "IMPS",
      "UPI",
      "Fund Transfer",
      "Card",
      "M-Swipe",
      "SWIFT",
    ])
    .optional(),
  reference: short.default(""),
  remark: z.string().max(8000).default(""),
  fileId: required.nullish(),
});
const base = "/societies/:id/fees";
router.get(base, async (req, res) => {
  const { number } = await findSociety(
    res.locals.pmc.workspaceId,
    societyNumber(req.params.id),
  );
  const f = await db.pmcFeeRecord.findUnique({
    where: { societyNumber: number },
  });
  res.json(f ? { ...(f.record as object), updatedAt: f.updatedAt } : null);
});
type Action = "structure" | "invoice" | "cancel" | "pay" | "remove" | "restore";
function change(action: Action): RequestHandler {
  return async (req, res) => {
    const actor: Actor = res.locals.pmc,
      id = String(req.params.id),
      number = societyNumber(id),
      body = req.body ?? {};
    const saved = await write(async (tx) => {
      const society = await tx.pmcSociety.findFirstOrThrow({
        where: { number, workspaceId: actor.workspaceId },
        select: { fees: true },
      });
      const current = society.fees,
        where = { societyNumber: number };
      checkVersion(current?.updatedAt, body.updatedAt);
      let f = current?.record as unknown as SocietyFees;
      if (!f && action !== "structure")
        throw new HttpError(404, "No fee structure found.");
      let message: string;
      if (action === "structure") {
        if (f?.stages.some((s) => s.invoice))
          throw new HttpError(
            409,
            "Cancel issued invoices before changing stages.",
          );
        const data = structure.parse(body);
        const stages = data.stages.map((s) => ({
          ...s,
          id: s.id || randomUUID(),
        }));
        if (
          !stagesAddUp(stages.map((s) => s.percentage)) ||
          new Set(stages.map((s) => s.id)).size !== stages.length
        )
          throw new HttpError(400, "Enter distinct stages adding up to 100%.");
        const payments = f?.payments ?? [];
        f = {
          ...data,
          stages,
          nextInvoice: f?.nextInvoice ?? 1,
          payments: [],
          deletedPayments: f?.deletedPayments ?? [],
        };
        if (feeSummary(f).rows.some((r) => r.amount < 0))
          throw new HttpError(400, "Review the last stage amount.");
        for (const p of payments) {
          const summary = feeSummary(f);
          if (summary.open[p.kind ?? "fee"] < p.amount)
            throw new HttpError(
              409,
              "The revised structure cannot cover existing advances.",
            );
          f.payments.push(p);
        }
        message = "Updated payment structure";
      } else if (action === "invoice" || action === "cancel") {
        const s = f.stages.find((s) => s.id === req.params.stageId);
        if (!s) throw new HttpError(404, "Stage not found.");
        if (action === "invoice") {
          if (s.invoice) throw new HttpError(409, "Already invoiced.");
          const date = z.iso.date().parse(body.date);
          s.invoice = {
            number: invoiceNumber(id, f.nextInvoice++, date),
            date,
          };
          message = "Generated invoice " + s.invoice.number;
        } else {
          if (!s.invoice || f.payments.some((p) => p.stageId === s.id))
            throw new HttpError(409, "Only unpaid invoices can be cancelled.");
          message = "Cancelled invoice " + s.invoice.number;
          delete s.invoice;
        }
      } else {
        const summary = feeSummary(f);
        if (action === "pay") {
          const { fileId, ...p } = payment.parse(body);
          const row = summary.rows.find((r) => r.id === p.stageId) ?? null;
          if (p.stageId && !row?.invoice)
            throw new HttpError(400, "Select an issued invoice.");
          if ((p.kind === "fee") !== !!p.mode)
            throw new HttpError(400, "Specify a payment mode for fees only.");
          const problem = paymentProblem(summary, { row, ...p });
          if (problem) throw new HttpError(400, problem.message);
          const file = fileId
            ? (await attach(tx, actor, id, "payment", [fileId]))[0]
            : undefined;
          f.payments.push({ ...p, id: randomUUID(), file });
          message =
            "Recorded " +
            p.kind +
            " payment of ₹" +
            (p.amount + p.advance).toLocaleString("en-IN");
        } else if (action === "remove") {
          const p = f.payments.find((p) => p.id === req.params.paymentId);
          if (!p) throw new HttpError(404, "Payment not found.");
          if (!canRemovePayment(summary, p))
            throw new HttpError(
              409,
              "This advance has been applied to an invoice.",
            );
          const stage = f.stages.find((s) => s.id === p.stageId);
          f.payments = f.payments.filter((item) => item !== p);
          (f.deletedPayments ??= []).unshift({
            ...p,
            deleted: {
              on: today(),
              by: actor.name,
              reason: reason.parse(body.reason),
              stage: stage?.description,
              invoice: stage?.invoice?.number,
            },
          });
          message = "Deleted payment";
        } else {
          const p = f.deletedPayments?.find(
            (p) => p.id === req.params.paymentId,
          );
          if (!p) throw new HttpError(404, "Deleted payment not found.");
          const issue = restoreProblem(summary, p);
          if (issue) throw new HttpError(409, issue);
          const { deleted, ...restored } = p;
          f.payments.push(restored);
          f.deletedPayments = f.deletedPayments?.filter((item) => item !== p);
          message = "Restored payment";
        }
      }
      const record = json(f),
        link = "/societies/" + id + "/billing";
      await event(tx, actor, id, message, link);
      if (action === "invoice")
        await event(tx, actor, id, message, link, actor.id);
      const result = current
        ? await tx.pmcFeeRecord.update({
            where: { ...where, updatedAt: current.updatedAt },
            data: { record },
          })
        : await tx.pmcFeeRecord.create({ data: { ...where, record } });
      return { ...f, updatedAt: result.updatedAt };
    });
    res.json(saved);
  };
}
router.put(base, change("structure"));
router
  .route(base + "/stages/:stageId/invoice")
  .post(change("invoice"))
  .delete(change("cancel"));
router
  .post(base + "/payments", change("pay"))
  .delete(base + "/payments/:paymentId", change("remove"))
  .post(base + "/payments/:paymentId/restore", change("restore"));
export default router;
