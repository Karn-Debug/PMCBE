import PDFDocument from "pdfkit";
import { createRequire } from "node:module";
import { HttpError } from "../utils/http-error.js";
import type { TenderForm } from "./procurement-form.service.js";
const require = createRequire(import.meta.url);
export function tenderPdf(society: string, form: TenderForm, closesAt: Date) {
  const doc = new PDFDocument({
    size: "A4",
    margins: { top: 46, left: 48, right: 48, bottom: 50 },
    bufferPages: true,
    info: { Title: form.title, Author: "Stallion PMC" },
  });
  const chunks: Buffer[] = [];
  const result = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  doc.registerFont(
    "Regular",
    require.resolve("@fontsource/noto-sans/files/noto-sans-latin-400-normal.woff"),
  );
  doc.registerFont(
    "Bold",
    require.resolve("@fontsource/noto-sans/files/noto-sans-latin-700-normal.woff"),
  );
  doc.registerFont(
    "Devanagari",
    require.resolve("@fontsource/noto-sans-devanagari/files/noto-sans-devanagari-devanagari-400-normal.woff"),
  );
  function paragraph(text: string, size = 10, bold = false, color = "#213852") {
    const parts = text
      .replace(/₹/g, "INR ")
      .split(/([\u0900-\u097f\u200c\u200d]+)/)
      .filter(Boolean);
    doc.fontSize(size).fillColor(color);
    parts.forEach((part, i) =>
      doc
        .font(
          /[\u0900-\u097f]/.test(part)
            ? "Devanagari"
            : bold
              ? "Bold"
              : "Regular",
        )
        .text(part, { continued: i < parts.length - 1 }),
    );
    doc.moveDown(0.45);
  }
  paragraph("STALLION  /  PMC", 12, true, "#245e91");
  paragraph(form.title, 22, true);
  paragraph(society, 15, true);
  paragraph(
    "Bid submission closes " +
      closesAt.toISOString().replace("T", " ").slice(0, 16) +
      " UTC",
    10,
  );
  paragraph(form.summary, 11);
  paragraph("Submission and evaluation", 15, true);
  for (const term of form.terms) paragraph(term);
  for (const section of ["Technical bid", "Financial bid"]) {
    doc.addPage();
    paragraph(section, 20, true);
    for (const [i, f] of form.fields
      .filter((f) => f.section === section)
      .entries()) {
      if (doc.y > doc.page.height - 125) doc.addPage();
      paragraph(i + 1 + ". " + f.label, 11, true);
      paragraph(
        f.guidance +
          (f.kind === "document" ? "  [PDF attachment]" : "") +
          (f.required ? "" : "  [Optional]"),
      );
    }
  }
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(i);
    doc
      .font("Regular")
      .fontSize(8)
      .fillColor("#53687e")
      .text(
        "Stallion PMC   /   " + (i + 1) + " of " + range.count,
        48,
        doc.page.height - 39,
        { lineBreak: false },
      );
  }
  doc.end();
  return result;
}

export function mailSettings() {
  const apiKey = process.env.BREVO_API_KEY?.trim();
  const email = process.env.BREVO_SENDER_EMAIL?.trim();
  const name = process.env.BREVO_SENDER_NAME?.trim() || "Stallion";
  const portal = process.env.TENDER_PORTAL_ORIGIN?.trim();
  if (!apiKey || !email || !portal)
    throw new HttpError(
      503,
      "Configure BREVO_API_KEY, BREVO_SENDER_EMAIL and TENDER_PORTAL_ORIGIN before floating invitations.",
    );
  let origin: URL;
  try {
    origin = new URL(portal);
  } catch {
    throw new HttpError(503, "Configure a valid tender portal origin.");
  }
  if (
    origin.protocol !== "https:" &&
    !(
      process.env.NODE_ENV !== "production" &&
      origin.protocol === "http:" &&
      ["localhost", "127.0.0.1"].includes(origin.hostname)
    )
  )
    throw new HttpError(503, "Configure an HTTPS tender portal origin.");
  return { apiKey, sender: { email, name }, origin: origin.origin };
}

export const tenderMail = {
  async send(
    email: string,
    society: string,
    token: string,
    attachment: Buffer,
    closesAt: Date,
  ) {
    const config = mailSettings();
    const link = new URL("/bid", config.origin);
    link.hash = token;
    const deadline = closesAt.toISOString();
    const res = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(20000),
      headers: {
        "api-key": config.apiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        sender: config.sender,
        to: [{ email }],
        subject: "Redevelopment tender · " + society,
        textContent: [
          "You are invited to submit a redevelopment bid for " + society + ".",
          "The approved tender is attached. Open the private link and enter this email address to complete and sign both bid sections.",
          link.href,
          "Submission deadline: " + deadline,
          "Please keep this invitation private.",
        ].join("\n\n"),
        attachment: [
          {
            name: "redevelopment-tender.pdf",
            content: attachment.toString("base64"),
          },
        ],
      }),
    });
    if (!res.ok || !(await res.json()).messageId)
      throw new HttpError(
        502,
        "Brevo could not accept this tender invitation.",
      );
  },
};
