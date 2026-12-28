import { modern } from "./company-login.js";
import { mailReady, send } from "./workspace-mail.js";

function escape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
function frame(title: string, content: string) {
  return `<!doctype html><html lang="en"><body style="margin:0;background:#eff4fa;color:#132d4a;font:15px/1.6 Arial,sans-serif">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center" style="padding:30px 12px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:white;border:1px solid #d4dfed;border-radius:16px">
<tr><td style="padding:22px 28px;border-radius:16px 16px 0 0;background:#092441;color:#fff;font:bold 14px Arial;letter-spacing:2px">STALLION &nbsp; / &nbsp; PMC</td></tr>
<tr><td style="padding:24px 28px"><h1 style="font-size:24px;line-height:1.3;margin:0 0 18px">${title}</h1>${content}</td></tr>
<tr><td style="padding:18px 28px;border-top:1px solid #e2eaf4;color:#506880;font-size:13px">Keep this email private. If you didn’t request access, contact your PMC administrator.</td></tr>
</table></td></tr></table></body></html>`;
}
const panel =
  "background:#eff5ff;border:1px solid #cddff6;border-radius:10px;padding:16px 18px;margin:20px 0";
export async function notifyUsername(email: string, username: string) {
  const login = new URL(
    "/login",
    process.env.PMC_PORTAL_ORIGIN || process.env.TENDER_PORTAL_ORIGIN,
  );
  if (login.protocol !== "https:")
    throw new Error("Configure the HTTPS portal URL before sending.");
  await send(
    email,
    "Your Stallion PMC username",
    frame(
      "Your permanent username",
      `<p>When the new sign-in page appears, enter this username and your existing password.</p>
 <div style="${panel}"><strong>${escape(username)}</strong></div>
 <p>Your company records and access are unchanged. Use Forgot password on the sign-in page if you need a new password.</p>
 <p><a href="${escape(login.href)}" style="display:inline-block;background:#1456bd;color:white;text-decoration:none;padding:12px 22px;border-radius:8px">Open Stallion PMC</a></p>`,
    ),
  );
}
export async function sendCode(email: string, code: string) {
  await send(
    email,
    "Stallion PMC verification code",
    frame(
      "Reset your password",
      `<p>Enter this code in Stallion PMC within 10 minutes.</p><div style="${panel};font:bold 26px monospace;letter-spacing:6px;text-align:center">${code}</div><p>If you didn’t request a reset, you can ignore this email. Your password hasn’t changed.</p>`,
    ),
  );
}
export async function sendAccess(
  user: { email: string; name: string; username: string | null },
  password: string,
  token: string,
) {
  const origin =
    process.env.PMC_PORTAL_ORIGIN || process.env.TENDER_PORTAL_ORIGIN;
  if (!mailReady() || !origin) return "unconfigured" as const;
  try {
    const link = new URL("/login", origin);
    if (
      link.protocol !== "https:" &&
      !(
        process.env.NODE_ENV !== "production" &&
        ["localhost", "127.0.0.1"].includes(link.hostname) &&
        link.protocol === "http:"
      )
    )
      return "unconfigured" as const;
    link.hash = new URLSearchParams({
      invite: token,
      email: user.email,
    }).toString();
    await send(
      user.email,
      "Your Stallion PMC workspace is ready",
      frame(
        "Welcome to your PMC workspace",
        modern()
          ? `<p>Hello ${escape(user.name)},</p>
<p>Your company workspace is ready. Use this permanent username to sign in.</p>
<div style="${panel}">Username<br><strong style="font-size:19px">${escape(user.username || "")}</strong></div>
<p><a href="${escape(link.href)}" style="display:inline-block;padding:13px 24px;color:#fff;background:#1456bd;text-decoration:none;font-weight:bold;border-radius:8px">Create password &rarr;</a></p>
<p>This link expires in 24 hours and works until you set your password. If it expires, choose Forgot password on the sign-in page.</p>`
          : `<p>Hello ${escape(user.name)},</p>
 <p>Your account is ready. Open your workspace to manage your societies, tenders and team.</p>
 <p style="margin:26px 0"><a href="${escape(link.href)}" style="display:inline-block;padding:13px 24px;color:#fff;background:#1456bd;text-decoration:none;font-weight:bold;border-radius:8px">Open my workspace &rarr;</a></p>
 <p>This sign-in link works once. You can also sign in with the details below.</p>
 <div style="${panel}">Email<br><strong>${escape(user.email)}</strong><br><br>Temporary password<br><strong style="font-family:monospace;font-size:18px">${escape(password)}</strong></div>
 <p>The link and temporary password expire in 24 hours. Use <strong>Forgot password?</strong> on the sign-in page to set your own password at any time.</p>`,
      ),
    );
    return "sent" as const;
  } catch {
    return "failed" as const;
  }
}
