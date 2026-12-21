import { Router, type RequestHandler } from "express";
import multer from "multer";
import { bidLimit } from "../middleware/rate-limit.middleware.js";
import { HttpError } from "../utils/http-error.js";
import * as c from "../controllers/procurement.controller.js";
import * as service from "../services/procurement.service.js";
import { assessBid, researchBid } from "../services/bid-review.service.js";
const parser = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024, files: 1, fields: 0 },
}).single("file");
const upload: RequestHandler = (req, res, next) =>
  parser(req, res, (e) =>
    next(
      e instanceof multer.MulterError
        ? new HttpError(400, "Choose one file up to 4 MB.")
        : e,
    ),
  );
export const publicBids = Router();
publicBids.post("/access", bidLimit, c.exchange);
publicBids.use(c.authorizedBid);
publicBids
  .get("/", c.view)
  .put("/draft", c.save)
  .post("/sign", c.save)
  .post("/evidence/:field", upload, c.attach)
  .delete("/files/:fileId", c.detach)
  .get("/files/:fileId", c.ownFile);
const router = Router();
router
  .get("/developers", c.developers)
  .get("/developers/export", c.exportDevelopers)
  .post("/developers", c.manager, c.saveDeveloper)
  .put("/developers/:id", c.manager, c.saveDeveloper)
  .delete("/developers/:id", c.manager, c.removeDeveloper)
  .post("/developers/import", c.manager, upload, c.importDevelopers);
router
  .get("/tenders", c.index)
  .post("/tenders", c.manager, c.create)
  .get("/tenders/:id", c.detail)
  .get("/tenders/:id/pdf", c.download)
  .get("/tenders/:id/files/:fileId", c.evidence);
router
  .post("/tenders/:id/generate", c.manager, c.action(service.generate))
  .post("/tenders/:id/approve", c.manager, c.action(service.approve))
  .post("/tenders/:id/extend", c.manager, c.action(service.extend))
  .post("/tenders/:id/cancel", c.manager, c.action(service.cancel))
  .post(
    "/tenders/:id/invitations/:invitationId/resend",
    c.manager,
    async (req, res) => {
      const { workspaceId } = res.locals.atelier;
      await service.resend(
        workspaceId,
        req.params.id,
        req.params.invitationId,
        req.body,
      );
      res.json(await service.getTender(workspaceId, req.params.id));
    },
  )
  .post("/tenders/:id/reopen", c.manager, c.action(service.reopen))
  .post("/tenders/:id/float", c.manager, c.action(service.floatTender))
  .post("/tenders/:id/prepare-comparison", c.manager, c.prepareComparison)
  .post("/tenders/:id/assess", c.manager, c.action(assessBid))
  .post("/tenders/:id/research", c.manager, c.action(researchBid))
  .post("/tenders/:id/compare", c.manager, c.action(service.compare))
  .post("/tenders/:id/award", c.manager, c.action(service.award));
export default router;
