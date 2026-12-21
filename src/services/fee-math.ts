// Keep the calculation rules in sync with PMCfe society-fees and fee-payments.
type MemberDocument = { id: string; name: string; type: string; size: number };

/** One part of the PMC's fee, e.g. "Signing of Work Order" at 25%. */
export type FeeStage = {
  id: string;
  description: string;
  percentage: number;
  gst: number;
  /** Set once the stage is billed. */
  invoice?: { number: string; date: string };
};
/** What a payment is for: the fee itself, the GST on it, or the fee's TDS,
    which the society pays to the government on the PMC's behalf. A debit is
    what the society deducts from the fee, so no money comes in. */
export type PaymentKind = "fee" | "gst" | "tds" | "debit";
export type FeePayment = {
  id: string;
  /** The stage whose invoice it pays; null for an advance. */
  stageId: string | null;
  /** What came in now. */
  amount: number;
  /** yyyy-mm-dd */
  date: string;
  reference: string;
  /** Payments from before there were kinds have none: they count towards the
      fee first and then its GST. */
  kind?: PaymentKind;
  /** How a payment of the fee came in, e.g. "NEFT". */
  mode?: string;
  /** Taken from the advances of the same kind, on top of the amount. */
  advance?: number;
  remark?: string;
  file?: MemberDocument;
};
/** A payment that was deleted. It no longer counts, but can be restored. */
export type DeletedPayment = FeePayment & {
  deleted: {
    by: string;
    /** yyyy-mm-dd */
    on: string;
    reason: string;
    /** What it paid, as it was then: the invoice can be cancelled later. */
    invoice?: string;
    stage?: string;
  };
};
/** The PMC's fee for one society. Percentages are whole numbers: 18 is 18%. */
export type SocietyFees = {
  billingAmount: number;
  gst: number;
  tds: number;
  retention: number;
  stages: FeeStage[];
  payments: FeePayment[];
  /** The last one deleted comes first. */
  deletedPayments?: DeletedPayment[];
  /** The number the next invoice gets; a cancelled number is not used again. */
  nextInvoice: number;
};
export type StageStatus = "Pending" | "Due" | "Paid";

const round = (value: number) =>
  Math.round((value + Number.EPSILON) * 100) / 100;
export const percentOf = (amount: number, percent: number) =>
  round((amount * percent) / 100);
/**
 * The percentage an amount is of the fee. It is kept exact when two decimals
 * would give another amount back: 1,00,000 of 18,00,000 is 5.5555…%, not 5.56%.
 */
export const percentFor = (amount: number, fee: number) => {
  const exact = (amount / fee) * 100;
  const short = round(exact);
  return percentOf(fee, short) === round(amount) ? short : exact;
};
/** A percentage as it is shown, with two decimals at most: "5.56". */
export const showPercent = (value: number) =>
  String(round(value) || Number(value.toPrecision(1)));
/** "8,00,000.00" or "8 00 000" as 800000; NaN when it is not a number. */
export const toNumber = (value: string) => {
  const text = value.replace(/[,\s₹]/g, "");
  return /^\d*\.?\d+$|^\d+\.$/.test(text) ? Number(text) : NaN;
};
export const money = (value: number) =>
  "₹" +
  value.toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
/** "₹12,00,000.00" without the paise, when there are none. */
export const shortMoney = (value: number) => money(value).replace(/\.00$/, "");
/** "2026-12-09" as "09-12-26". */
export const shortDate = (value: string) =>
  value.replace(/^\d\d(\d\d)-(\d\d)-(\d\d).*$/, "$3-$2-$1");

/** Stages may miss 100% by this much, so three stages of 33.33% are allowed. */
const STAGE_TOLERANCE = 0.05;
export const stagesAddUp = (percentages: number[]) =>
  Math.abs(percentages.reduce((sum, p) => sum + p, 0) - 100) <=
  STAGE_TOLERANCE + 1e-9;

/** Every amount is worked out here, from the billing amount and percentages. */
export function feeSummary(
  fees: Pick<SocietyFees, "billingAmount" | "tds" | "retention" | "stages"> & {
    payments?: FeePayment[];
  },
  complete = stagesAddUp(fees.stages.map((s) => s.percentage)),
) {
  const { billingAmount, stages, payments = [] } = fees;
  let used = 0;
  const rows = stages.map((stage, i) => {
    // The last stage takes the rounding, so the stages add up to the fee.
    const amount =
      complete && i === stages.length - 1
        ? round(billingAmount - used)
        : percentOf(billingAmount, stage.percentage);
    used = round(used + amount);
    const gstAmount = percentOf(amount, stage.gst);
    const total = round(amount + gstAmount);
    const paidAs = (kind?: PaymentKind) =>
      round(
        payments
          .filter((p) => p.stageId === stage.id && p.kind === kind)
          .reduce((sum, p) => sum + p.amount + (p.advance ?? 0), 0),
      );
    const tdsPaid = paidAs("tds");
    const debited = paidAs("debit");
    const older = paidAs();
    const olderFee = Math.min(
      older,
      Math.max(0, round(amount - paidAs("fee") - tdsPaid - debited)),
    );
    const feePaid = round(paidAs("fee") + olderFee);
    const gstPaid = round(paidAs("gst") + older - olderFee);
    const paid = round(feePaid + tdsPaid + debited + gstPaid);
    const balance = round(total - paid);
    /** TDS is a part of the fee, so paying it lowers the fee that is due. */
    const feeDue = round(amount - feePaid - tdsPaid - debited);
    const tdsDue = Math.max(
      0,
      Math.min(feeDue, round(percentOf(amount, fees.tds) - tdsPaid)),
    );
    const status: StageStatus = !stage.invoice
      ? "Pending"
      : balance > 0
        ? "Due"
        : "Paid";
    return {
      ...stage,
      amount,
      gstAmount,
      total,
      paid,
      balance,
      status,
      feePaid,
      tdsPaid,
      debited,
      gstPaid,
      feeDue,
      tdsDue,
      gstDue: round(gstAmount - gstPaid),
      /** The part of the fee the society keeps back until the end. */
      retention: percentOf(amount, fees.retention),
    };
  });
  const sum = (pick: (row: (typeof rows)[number]) => number, list = rows) =>
    round(list.reduce((total, row) => total + pick(row), 0));
  const invoiced = rows.filter((r) => r.invoice);
  const amount = sum((r) => r.amount);
  const gst = sum((r) => r.gstAmount);
  const total = sum((r) => r.total);
  const tds = percentOf(billingAmount, fees.tds);
  const advanceOf = (kind: PaymentKind) =>
    round(
      payments
        .filter((p) => p.kind === kind)
        .reduce(
          (sum, p) => sum + (p.stageId === null ? p.amount : -(p.advance ?? 0)),
          0,
        ),
    );
  /** Advances that no invoice has used yet. */
  const advances = {
    fee: advanceOf("fee"),
    gst: advanceOf("gst"),
    tds: advanceOf("tds"),
    debit: 0,
  };
  const debited = sum((r) => r.debited);
  const received = round(
    payments.reduce((sum, p) => sum + p.amount, 0) - debited,
  );
  const left = (value: number) => Math.max(0, round(value));
  const feeLeft = left(
    amount -
      sum((r) => r.feePaid + r.tdsPaid + r.debited) -
      advances.fee -
      advances.tds,
  );
  return {
    rows,
    percentage: round(stages.reduce((total, s) => total + s.percentage, 0)),
    amount,
    gst,
    total,
    tds,
    retention: percentOf(billingAmount, fees.retention),
    invoiced: sum((r) => r.total, invoiced),
    /** Everything that came in, with advances. */
    received,
    /** What the contract still has to bring in. */
    balance: round(total - received - debited),
    /** What is paid on the stages, and what they still lack. */
    paid: sum((r) => r.paid),
    unpaid: sum((r) => r.balance),
    /** Billed and not yet paid. */
    due: sum((r) => r.balance, invoiced),
    advances,
    advance: round(advances.fee + advances.gst + advances.tds),
    /** What the contract can still take of each kind, e.g. as an advance. */
    open: {
      fee: feeLeft,
      gst: left(gst - sum((r) => r.gstPaid) - advances.gst),
      tds: Math.min(feeLeft, left(tds - sum((r) => r.tdsPaid) - advances.tds)),
      debit: 0,
    },
  };
}
export type FeeSummary = ReturnType<typeof feeSummary>;
export type FeeRow = FeeSummary["rows"][number];

/** "PMCF/SOC-0001/01/26-27": society, running number, financial year. */
export function invoiceNumber(societyId: string, next: number, date: string) {
  const [year, month] = date.split("-").map(Number);
  const start = month >= 4 ? year : year - 1;
  const short = (y: number) => String(y % 100).padStart(2, "0");
  return `PMCF/${societyId}/${String(next).padStart(2, "0")}/${short(start)}-${short(start + 1)}`;
}
export type PaymentDraft = {
  /** The invoice's stage; null for an advance. */
  row: FeeRow | null;
  kind: PaymentKind;
  /** NaN when what is typed is not a number. */
  amount: number;
  /** Taken from the advances already received. */
  advance: number;
};

/** The most that this kind of payment can be, with any advance used. */
export const mostPayable = (
  summary: FeeSummary,
  { row, kind }: Pick<PaymentDraft, "row" | "kind">,
) =>
  !row
    ? summary.open[kind]
    : {
        fee: row.feeDue,
        gst: row.gstDue,
        tds: row.tdsDue,
        debit: row.feeDue,
      }[kind];

/** What is wrong with a payment and in which box, or null when it can be saved. */
export function paymentProblem(
  summary: FeeSummary,
  draft: PaymentDraft,
): { field: "amount" | "advance"; message: string } | null {
  const { row, kind, amount, advance } = draft;
  if (!(advance >= 0))
    return { field: "advance", message: "Enter an amount in rupees." };
  if (!(amount >= 0))
    return { field: "amount", message: "Enter an amount in rupees." };
  const balance = row ? summary.advances[kind] : 0;
  if (advance > balance)
    return {
      field: "advance",
      message: `Only ${money(balance)} of advance is available.`,
    };
  if (!(amount + advance > 0))
    return {
      field: "amount",
      message:
        kind === "debit"
          ? "Enter the amount deducted."
          : "Enter the amount received.",
    };
  const most = mostPayable(summary, draft);
  if (round(amount + advance) <= most) return null;
  const what = {
    fee: "before GST",
    gst: "of GST",
    tds: "of TDS",
    debit: "before GST",
  }[kind];
  return {
    field: "amount",
    message: row
      ? `Only ${money(most)} ${what} is due on this invoice.`
      : `Only ${money(most)} ${what} is left to receive on this contract.`,
  };
}

/** How much of the retention a payment of the fee takes, if any: what goes
    beyond the part that is due without it. */
export function retentionReleased({
  row,
  kind,
  amount,
  advance,
}: PaymentDraft) {
  if (!row || kind !== "fee") return 0;
  const held = Math.min(row.feeDue, row.retention);
  const kept = Math.min(held, Math.max(0, row.feeDue - amount - advance));
  return round(held - kept) || 0;
}

/** An advance that an invoice has used can no longer be removed. */
export const canRemovePayment = (summary: FeeSummary, p: FeePayment) =>
  p.stageId !== null || p.amount <= summary.advances[p.kind ?? "fee"];

/** Why a deleted payment cannot come back, or "" when it can: its invoice must
    still be there, with that much still due on it. */
export function restoreProblem(summary: FeeSummary, p: DeletedPayment) {
  const row = summary.rows.find((r) => r.id === p.stageId) ?? null;
  if (p.stageId !== null) {
    if (!row?.invoice || row.invoice.number !== p.deleted.invoice)
      return "Its invoice was cancelled.";
    // From before there were kinds: it pays the fee and its GST.
    if (!p.kind)
      return p.amount > row.balance
        ? `Only ${money(row.balance)} is due on this invoice.`
        : "";
  }
  const { kind = "fee", amount, advance = 0 } = p;
  return paymentProblem(summary, { row, kind, amount, advance })?.message ?? "";
}
