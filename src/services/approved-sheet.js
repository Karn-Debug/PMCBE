/**
 * The approved tender form as a PDF that looks like its document sheet on the
 * Draft step: a navy rule, the letterhead, the centred title, the facts table,
 * Parts A to C with numbered clauses, and the footer.
 */

const PARTS = [
  ["A", "Technical bid"],
  ["B", "Financial bid"],
];
const RESPONSE = {
  text: "Written answer",
  number: "Number",
  document: "PDF upload",
};

// The sheet's colours
const NAVY = [13, 39, 70];
const BLUE = [23, 76, 133];
const INK = [19, 36, 61];
const BODY = [61, 79, 102];
const MUTED = [82, 102, 124];
const FAINT = [107, 124, 147];
const RULE = [223, 230, 239];
const DOUBLE = [201, 212, 226];
const DOTS = [211, 220, 232];
const SHADE = [245, 247, 251];

// A4 in millimetres
const PAGE_W = 210;
const PAGE_H = 297;
const LEFT = 20;
const RIGHT = PAGE_W - 20;
const WIDTH = RIGHT - LEFT;
const BOTTOM = PAGE_H - 22;
const NUMBER_W = 12;
const PT = 0.3528; // millimetres in a point

/** The PDF's built-in fonts have no rupee sign or characters past Latin-1. */
const clean = (text) =>
  String(text ?? "")
    .replace(/₹\s?/g, "Rs. ")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/[^\n\x20-\x7E\u00A0-\u00FF]/g, "");

export const deadlineText = (closesAt) =>
  closesAt
    ? new Date(closesAt).toLocaleDateString("en-IN", {
        dateStyle: "medium",
        timeZone: "Asia/Kolkata",
      })
    : "Not set";

/** The approved form of a tender as a jsPDF document. */
export async function tenderPdf(tender, form) {
  const [{ jsPDF }, { autoTable }] = await Promise.all([
    import("jspdf"),
    import("jspdf-autotable"),
  ]);
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const option = tender.selected + 1;
  const reference = `Ref. ${tender.societyId} · Option ${option}`;
  doc.setProperties({ title: `${form.title} - tender document` });

  const font = (style, size, colour) =>
    doc.setFont(style === "serif" ? "times" : "helvetica", style === "serif" ? "bold" : style)
      .setFontSize(size)
      .setTextColor(...colour);
  const lineHeight = (size, factor = 1.45) => size * PT * factor;
  const wrap = (text, width) => doc.splitTextToSize(clean(text), width);
  /**
   * Letter-spaced text. jsPDF aligns it as if it had no spacing, so a right or
   * centred line is placed by its spaced width instead.
   */
  const spaced = (text, x, y, align, charSpace) => {
    const width = doc.getTextWidth(text) + charSpace * text.length;
    const left =
      align === "right" ? x - width : align === "center" ? x - width / 2 : x;
    doc.text(text, left, y, { charSpace });
  };
  const caps = (text, x, y, align) =>
    spaced(clean(text).toUpperCase(), x, y, align, 0.35);
  const rule = (y, colour, width = 0.25) => {
    doc.setDrawColor(...colour).setLineWidth(width);
    doc.line(LEFT, y, RIGHT, y);
  };

  /** The navy rule along the top, and on later pages a short letterhead. */
  const sheetTop = (first) => {
    doc.setFillColor(...NAVY).rect(0, 0, PAGE_W, 2.2, "F");
    if (first) return 0;
    font("bold", 7.5, MUTED);
    caps("Tender document", LEFT, 12);
    caps(reference, RIGHT, 12, "right");
    rule(14.5, RULE);
    return 22;
  };

  let y = sheetTop(true);
  /** Starts a new page when the next block will not fit on this one. */
  const room = (height) => {
    if (y + height <= BOTTOM) return;
    doc.addPage();
    y = sheetTop(false);
  };

  // Letterhead
  y = 18;
  font("bold", 8.5, MUTED);
  caps("Tender document", LEFT, y);
  caps(reference, RIGHT, y, "right");
  y += 4;
  rule(y, RULE);

  // Title
  y += 10;
  font("normal", 9.5, FAINT);
  spaced(
    clean("Invitation to bid for society redevelopment"),
    PAGE_W / 2,
    y,
    "center",
    0.15,
  );
  y += 8.5;
  font("serif", 20, NAVY);
  for (const line of wrap(form.title, WIDTH)) {
    doc.text(line, PAGE_W / 2, y, { align: "center" });
    y += lineHeight(20, 1.2);
  }
  if (form.summary) {
    font("normal", 10, BODY);
    for (const line of wrap(form.summary, WIDTH)) {
      doc.text(line, PAGE_W / 2, y, { align: "center" });
      y += lineHeight(10);
    }
  }
  y += 3;
  rule(y, DOUBLE, 0.3);
  rule(y + 0.9, DOUBLE, 0.3);

  // Facts
  const uploads = form.fields.filter((f) => f.kind === "document").length;
  const label = { fillColor: SHADE, textColor: MUTED };
  autoTable(doc, {
    startY: y + 6,
    margin: { left: LEFT, right: PAGE_W - RIGHT },
    theme: "grid",
    styles: {
      font: "helvetica",
      fontStyle: "bold",
      fontSize: 9.5,
      cellPadding: { top: 2.6, bottom: 2.6, left: 3.2, right: 3.2 },
      textColor: INK,
      lineColor: RULE,
      lineWidth: 0.25,
      valign: "middle",
    },
    columnStyles: {
      0: { ...label, cellWidth: WIDTH * 0.22 },
      2: { ...label, cellWidth: WIDTH * 0.22 },
    },
    body: [
      ["Submission deadline", deadlineText(tender.closesAt), "Approved form", `Option ${option}`],
      ["Questions", String(form.fields.length), "PDF uploads", String(uploads)],
    ].map((row) => row.map(clean)),
  });
  y = doc.lastAutoTable.finalY + 4;

  /** "PART A  Technical bid" over a navy rule, kept with its first clause. */
  const heading = (letter, name, next) => {
    room(16 + next);
    y += 8;
    font("bold", 8.5, FAINT);
    caps(`Part ${letter}`, LEFT, y);
    const tag = `PART ${letter}`;
    const after = LEFT + doc.getTextWidth(tag) + tag.length * 0.35 + 3;
    font("serif", 13, NAVY);
    doc.text(clean(name), after, y);
    y += 2.6;
    rule(y, NAVY, 0.5);
    y += 1.5;
  };

  /** One numbered clause: "A1", its title, guidance and the kind of answer. */
  const measure = ({ title, text, response }) => {
    let h = 3.5;
    if (title) {
      font("bold", 10.5, INK);
      h += wrap(title, WIDTH - NUMBER_W).length * lineHeight(10.5, 1.4);
    }
    if (text) {
      font("normal", 10, BODY);
      h += wrap(text, WIDTH - NUMBER_W).length * lineHeight(10, 1.5) + 0.6;
    }
    if (response) h += lineHeight(8.5) + 1.2;
    return h + 3.5;
  };
  const clause = (number, item) => {
    room(measure(item));
    const x = LEFT + NUMBER_W;
    y += 3.5;
    let line = y + 10.5 * PT * 0.75;
    font("bold", 9.5, BLUE);
    doc.text(number, LEFT, line);
    if (item.title) {
      font("bold", 10.5, INK);
      for (const part of wrap(item.title, WIDTH - NUMBER_W)) {
        doc.text(part, x, line);
        line += lineHeight(10.5, 1.4);
      }
    }
    if (item.text) {
      line += 0.6;
      font("normal", 10, BODY);
      for (const part of wrap(item.text, WIDTH - NUMBER_W)) {
        doc.text(part, x, line);
        line += lineHeight(10, 1.5);
      }
    }
    if (item.response) {
      line += 1.2;
      font("italic", 8.5, FAINT);
      doc.text(clean(`Response: ${item.response}`), x, line);
      line += lineHeight(8.5);
    }
    y = line - 10.5 * PT * 0.75 + 3.5;
    doc.setLineDashPattern([0.4, 0.9], 0);
    rule(y, DOTS, 0.25);
    doc.setLineDashPattern([], 0);
  };

  const parts = [
    ...PARTS.map(([letter, name]) => ({
      letter,
      name,
      items: form.fields
        .filter((f) => f.section === name)
        .map((f) => ({
          title: f.label,
          text: f.guidance,
          response: RESPONSE[f.kind] ?? RESPONSE.text,
        })),
    })),
    {
      letter: "C",
      name: "Submission and evaluation conditions",
      items: form.terms.map((term) => ({ text: term })),
    },
  ];
  for (const { letter, name, items } of parts) {
    heading(letter, name, items[0] ? measure(items[0]) : 0);
    items.forEach((item, i) => clause(`${letter}${i + 1}`, item));
  }

  // Footer
  const note =
    "Developers sign the bid and give their consent when they submit it. Any answer or upload may be left out.";
  font("normal", 9.5, MUTED);
  const noteLines = wrap(note, WIDTH);
  room(14 + noteLines.length * lineHeight(9.5));
  y += 9;
  rule(y, RULE);
  y += 5.5;
  for (const line of noteLines) {
    doc.text(line, LEFT, y);
    y += lineHeight(9.5);
  }
  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page);
    font("normal", 8, FAINT);
    const footer = clean(`${tender.society?.societyName ?? form.title} · Approved form, option ${option}`);
    doc.text(footer, LEFT, PAGE_H - 10, {maxWidth: WIDTH - 28});
    doc.text(`Page ${page} of ${pages}`, RIGHT, PAGE_H - 10, {align:"right"});
  }
  return doc;
}
