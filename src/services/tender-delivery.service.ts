import { multilingualSheet } from "./multilingual-sheet.js";
import { tenderPdf as approvedSheet } from "./approved-sheet.js";
import { HttpError } from "../utils/http-error.js";
import type { TenderForm } from "./procurement-form.service.js";
import { issuedForm, type TenderDetails } from "./issued-tender.service.js";
import { invitationHtml } from "./tender-invitation.service.js";
export async function tenderPdf(
  society: TenderDetails,
  form: TenderForm,
  closesAt: Date,
  selected: number | null,
) {
  const issued = issuedForm(society, form);
  if (/[\u0900-\u097f]/.test(JSON.stringify(issued)))
    return multilingualSheet(society, issued, closesAt, (selected ?? 0) + 1);
  const sheet = await approvedSheet(
    {
      selected: selected ?? 0,
      societyId: society.reference,
      society: { societyName: society.name },
      closesAt,
    },
    issued,
  );
  return Buffer.from(sheet.output("arraybuffer"));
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
    developer: string,
    society: TenderDetails,
    token: string,
    attachment: Buffer,
    closesAt: Date,
  ) {
    const config = mailSettings();
    const link = new URL("/bid", config.origin);
    link.hash = token;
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
        subject: "Invitation to bid · " + society.name.replace(/[\r\n]+/g, " "),
        htmlContent: invitationHtml(society, developer, email, closesAt, link),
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
