import PDFDocument from "pdfkit";
import { createRequire } from "node:module";

import type { TenderForm } from "./procurement-form.service.js";
import {
  submissionDeadline,
  type TenderDetails,
} from "./issued-tender.service.js";

const require = createRequire(import.meta.url);
export function multilingualSheet(
  society: TenderDetails,
  form: TenderForm,
  closesAt: Date,
  option: number,
) {
  const doc = new PDFDocument({
    size: "A4",
    margins: { top: 46, left: 48, right: 48, bottom: 50 },
    bufferPages: true,
    info: {
      Title: "Redevelopment tender · " + society.name,
      Author: "Stallion PMC",
    },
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
  // PDFKit shapes Devanagari clusters that the browser's built-in fonts cannot represent.
  doc.rect(0, 0, doc.page.width, 7).fill("#0d2746");
  paragraph(
    "TENDER DOCUMENT                                  REF. " +
      society.reference +
      " · OPTION " +
      option,
    10,
    true,
  );
  doc.moveDown(0.5);
  paragraph(
    "Invitation to bid for society redevelopment",
    10,
    false,
    "#52667c",
  );
  paragraph(form.title, 21, true, "#0d2746");
  paragraph(form.summary);
  const top = doc.y + 7;
  const facts = [
    ["Submission deadline", submissionDeadline(closesAt)],
    ["Approved form", "Option " + option],
    ["Questions", String(form.fields.length)],
    [
      "PDF uploads",
      String(form.fields.filter((f) => f.kind === "document").length),
    ],
  ];
  facts.forEach(([label, value], i) => {
    const x = 48 + (i % 2) * 249,
      y = top + Math.floor(i / 2) * 33;
    doc.rect(x, y, 249, 33).fillAndStroke("#f5f7fb", "#dfe6ef");
    doc
      .font("Bold")
      .fontSize(9)
      .fillColor("#52667c")
      .text(label, x + 6, y + 10, { width: 108 });
    doc.fillColor("#0d2746").text(value, x + 117, y + 6, { width: 127 });
  });
  doc.x = 48;
  doc.y = top + 84;
  for (const [letter, name] of [
    ["A", "Technical bid"],
    ["B", "Financial bid"],
    ["C", "Submission and evaluation conditions"],
  ]) {
    if (doc.y > doc.page.height - 165) doc.addPage();
    paragraph("PART " + letter + "    " + name, 13, true, "#0d2746");
    doc.rect(48, doc.y, 499, 1).fill("#0d2746");
    doc.moveDown(0.6);
    const items =
      letter === "C"
        ? form.terms.map((label) => ({ label, guidance: "", kind: "" }))
        : form.fields.filter((f) => f.section === name);
    items.forEach((item, i) => {
      if (doc.y > doc.page.height - 128) doc.addPage();
      paragraph(letter + (i + 1) + "    " + item.label, 11, true);
      if (item.guidance) paragraph(item.guidance);
      if (item.kind)
        paragraph(
          "Response: " +
            (item.kind === "document"
              ? "PDF upload"
              : item.kind === "number"
                ? "Number"
                : "Written answer"),
          9,
          false,
          "#52667c",
        );
    });
  }
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(i);
    doc.fontSize(8).fillColor("#52667c");
    const footer = society.name + " · Approved form, option " + option;
    doc.x = 48;
    doc.y = doc.page.height - 35;
    const runs = footer.split(/([\u0900-\u097f\u200c\u200d]+)/).filter(Boolean);
    const font = (part: string) =>
      /[\u0900-\u097f]/.test(part) ? "Devanagari" : "Regular";
    const width = runs.reduce(
      (sum, s) => sum + doc.font(font(s)).widthOfString(s),
      0,
    );
    if (width > 420) doc.fontSize((8 * 420) / width);
    for (const part of runs) {
      doc.font(font(part)).text(part, doc.x, doc.y, { lineBreak: false });
    }
    doc
      .font("Regular")
      .fontSize(8)
      .text(
        "Page " + (i + 1) + " of " + range.count,
        485,
        doc.page.height - 35,
        { lineBreak: false },
      );
  }
  doc.end();
  return result;
}
