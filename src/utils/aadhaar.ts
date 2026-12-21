// Verhoeff checksum, the check digit scheme Aadhaar numbers use.
const D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
  [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
  [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
  [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
  [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
  [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
  [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
  [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
  [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
  [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
  [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];
const verhoeff = (digits: string) =>
  [...digits]
    .reverse()
    .reduce((c, digit, i) => D[c][P[i % 8][Number(digit)]], 0);

/** 12 digits, not starting with 0 or 1, with a valid Verhoeff check digit. */
export const isAadhaarNumber = (value: string) =>
  /^[2-9]\d{11}$/.test(value) && verhoeff(value) === 0;

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { HttpError } from "./http-error.js";
function key() {
  const k = Buffer.from(process.env.PMC_AADHAAR_KEY || "", "base64");
  if (k.length !== 32)
    throw new HttpError(
      503,
      "Member identity storage needs a server encryption key.",
    );
  return k;
}
export function seal(value: string, id: string) {
  if (!value) return null;
  const iv = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", key(), iv);
  cipher.setAAD(Buffer.from(id));
  const body = Buffer.concat([cipher.update(value), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}
export function reveal(value: string | null, id: string) {
  if (!value) return "";
  const b = Buffer.from(value, "base64"),
    cipher = createDecipheriv("aes-256-gcm", key(), b.subarray(0, 12));
  cipher.setAAD(Buffer.from(id));
  cipher.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([
    cipher.update(b.subarray(28)),
    cipher.final(),
  ]).toString();
}
