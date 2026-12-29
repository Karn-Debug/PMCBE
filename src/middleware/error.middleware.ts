import type express from "express";
import { z } from "zod";
import multer from "multer";
import { Prisma } from "../generated/prisma/client.js";
import { HttpError } from "../utils/http-error.js";
export const errorHandler = (
  error: unknown,
  _req: express.Request,
  res: express.Response,
  _next: express.NextFunction,
) => {
  const kind = (error as { type?: string })?.type;
  if (kind === "entity.parse.failed" || kind === "entity.too.large") {
    res.status(kind === "entity.parse.failed" ? 400 : 413).json({
      error:
        kind === "entity.parse.failed"
          ? "Invalid JSON."
          : "The request is too large.",
    });
    return;
  }
  if (error instanceof z.ZodError) {
    res.status(400).json({
      fields: Object.fromEntries(
        error.issues.map((i) => [i.path.join("."), i.message]),
      ),
      error: error.issues
        .map((i) => i.path.join(".") + ": " + i.message)
        .join("; "),
    });
    return;
  }
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.message, fields: error.fields });
    return;
  }
  if (error instanceof multer.MulterError) {
    res.status(400).json({
      error:
        error.code === "LIMIT_FILE_SIZE"
          ? "Files must be 15 MB or smaller"
          : "Upload failed",
    });
    return;
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2025") {
      res.status(404).json({
        error: "The record was changed or removed. Refresh and try again.",
      });
      return;
    }
    if (error.code === "P2002") {
      const messages: Record<string, string> = {
        PmcPremises: "This room already exists in the selected wing.",
        PmcPermissionEntry: "This permission already exists in the society.",
        PmcPermissionMaster: "This permission is already in the catalogue.",
        PmcEmployee: "Someone else has this mobile number or email.",
        PmcTeamTopic: "A topic with this name already exists.",
        PmcFeeRecord: "The fee structure has changed. Refresh and retry.",
      };
      res.status(409).json({
        error:
          messages[String(error.meta?.modelName)] ||
          "This reference or email already exists",
      });
      return;
    }
    if (error.code === "P2034") {
      res
        .status(409)
        .json({ error: "A concurrent update occurred. Please retry." });
      return;
    }
  }
  console.error(error instanceof Error ? error.message : "Unknown error");
  res
    .status(500)
    .json({ error: "Unable to complete the request. Please retry." });
};
