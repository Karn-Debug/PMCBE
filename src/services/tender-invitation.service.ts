import {
  submissionDeadline,
  type TenderDetails,
} from "./issued-tender.service.js";

function escape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// Use inline styles and presentation tables for email clients. The private
// invitation stays in the button target, never in the preheader or body copy.
export function invitationHtml(
  s: TenderDetails,
  developer: string,
  email: string,
  closesAt: Date,
  link: URL,
) {
  const deadline = escape(submissionDeadline(closesAt));
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tender invitation</title></head>
<body style="margin:0;background:#f1f5fa;font-family:Arial,sans-serif;color:#153350">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all">Review the attached redevelopment tender and submit your bid by ${deadline}.</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f1f5fa"><tr><td align="center" style="padding:24px 12px">
<!--[if mso]><table role="presentation" width="600"><tr><td><![endif]-->
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;table-layout:fixed;word-wrap:break-word;overflow-wrap:anywhere;background:#fff;border:1px solid #dbe5ef;border-radius:16px;text-align:left">
<tr><td bgcolor="#103459" style="padding:26px;border-radius:15px 15px 0 0;background:linear-gradient(120deg,#082543,#214f79);color:white">
<div style="font-size:13px;font-weight:bold;letter-spacing:2px;color:#d6e8f9">STALLION / PMC</div>
<h1 style="font-size:27px;line-height:1.25;margin:18px 0 0">Invitation to bid</h1>
</td></tr>
<tr><td style="padding:25px 26px;font-size:15px;line-height:1.55">
<p style="margin:0 0 12px">Dear ${escape(developer)} team,</p>
<p style="margin:0 0 18px">We invite you to submit a bid for the redevelopment of the following society.</p>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="table-layout:fixed;background:#f2f6fc;border:1px solid #dae5f3;border-radius:10px"><tr><td style="padding:16px 18px">
<div style="font-size:12px;color:#225787;font-weight:bold;letter-spacing:1px">${escape(s.reference)}</div>
<h2 style="margin:4px 0;font-size:20px;line-height:1.35;color:#103459">${escape(s.name)}</h2>
${[s.location, s.property]
  .filter(Boolean)
  .map(
    (v) => '<div style="font-size:14px;color:#435d76">' + escape(v) + "</div>",
  )
  .join("")}
</td></tr>
<tr><td style="padding:12px 18px;border-top:1px solid #d5e2f1">
<div style="font-size:13px;color:#435d76">Submission deadline</div>
<strong>${deadline}</strong>
</td></tr></table>
<p style="margin:18px 0">Review the attached tender PDF. Open the bid portal and enter <strong>${escape(email)}</strong> to prepare, sign and submit your bid online.</p>
<table role="presentation" cellspacing="0" cellpadding="0"><tr><td bgcolor="#19538a" style="border-radius:8px;mso-padding-alt:13px 26px">
<a href="${escape(link.href)}" style="display:inline-block;padding:13px 26px;font-size:16px;line-height:22px;color:#fff;text-decoration:none;font-weight:bold">Open tender</a>
</td></tr></table>
<p style="margin:22px 0 0">Kind regards,<br><strong>Stallion PMC</strong></p>
</td></tr>
<tr><td style="border-top:1px solid #e1e9f1;padding:16px 26px;font-size:13px;line-height:1.5;color:#51687f">This invitation is private. Please do not forward it.</td></tr>
</table><!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`;
}
