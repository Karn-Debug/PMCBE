import { societyRef } from "./atelier-society.service.js";
import type { TenderForm } from "./procurement-form.service.js";
import type { Prisma } from "../generated/prisma/client.js";

// Only project identifiers belong on a tender shared outside the workspace.
export const tenderSociety = {
  number: true,
  societyName: true,
  societyAddress: true,
  locality: true,
  city: true,
  societyRegistrationNumber: true,
  ctsNumber: true,
  csNumber: true,
} as const;
type Society = Prisma.AtelierSocietyGetPayload<{
  select: typeof tenderSociety;
}>;

export function tenderDetails(s: Society) {
  const location = [s.societyAddress, s.locality, s.city]
    .map((v) => v.trim())
    .filter(Boolean)
    .reduce(
      (address, part) =>
        address.toLowerCase().includes(part.toLowerCase())
          ? address
          : [address, part].filter(Boolean).join(", "),
      "",
    );
  const property = [
    s.societyRegistrationNumber.trim() &&
      "Registration " + s.societyRegistrationNumber.trim(),
    s.ctsNumber.trim() && "CTS " + s.ctsNumber.trim(),
    s.csNumber.trim() && "CS " + s.csNumber.trim(),
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    name: s.societyName,
    reference: societyRef(s.number),
    location,
    property,
  };
}
export type TenderDetails = ReturnType<typeof tenderDetails>;

// Project the approved questions without the private draft name or rationale.
// This applies to already-issued invitations without rewriting stored drafts.
export function issuedForm(
  details: TenderDetails,
  form: TenderForm,
): TenderForm {
  return {
    ...form,
    title: details.name,
    summary: [details.reference, details.location, details.property]
      .filter(Boolean)
      .join(" · "),
  };
}

export function submissionDeadline(date: Date) {
  if (date.toISOString().slice(11, 19) === "18:29:59")
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Kolkata",
      day: "numeric",
      month: "short",
      year: "numeric",
    }).format(date);
  return (
    new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "numeric",
      month: "long",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).format(date) + " IST"
  );
}
