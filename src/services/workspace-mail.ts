import { HttpError } from "../utils/http-error.js";
export const mailReady = () =>
  !!(process.env.BREVO_API_KEY && process.env.BREVO_SENDER_EMAIL);
export async function send(
  email: string,
  subject: string,
  htmlContent: string,
) {
  if (!mailReady()) throw new HttpError(503, "Email is not configured.");
  const response = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    signal: AbortSignal.timeout(10000),
    headers: {
      "api-key": process.env.BREVO_API_KEY!,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      sender: {
        name: process.env.BREVO_SENDER_NAME || "Stallion",
        email: process.env.BREVO_SENDER_EMAIL,
      },
      to: [{ email }],
      subject,
      htmlContent,
    }),
  });
  if (!response.ok) throw new HttpError(502, "Email delivery failed.");
}
export async function sendWelcome(email: string) {
  const origin =
    process.env.PMC_PORTAL_ORIGIN || process.env.TENDER_PORTAL_ORIGIN;
  if (!origin || !mailReady() || process.env.NODE_ENV === "test")
    return "unconfigured";
  try {
    const link = new URL("/login#employee", origin);
    if (link.protocol !== "https:" && link.hostname !== "localhost")
      return "unconfigured";
    await send(
      email,
      "Your Stallion PMC workspace",
      '<h2>Welcome to Stallion PMC</h2><p>Choose Employee Login and enter the mobile number registered by your PMC. Use the verification code to sign in.</p><p><a href="' +
        link.href +
        '">Open PMC</a></p>',
    );
    return "sent";
  } catch {
    return "failed";
  }
}
