import { Router } from "express";
import { HttpError } from "../utils/http-error.js";
import multer from "multer";
import * as p from "../controllers/society-permissions.controller.js";
import * as f from "../controllers/permission-files.controller.js";
const router = Router(),
  society = Router();
router.route("/permission-masters").get(p.masters).post(p.persistMaster);
router.put("/permission-masters/:masterId", p.persistMaster);
router.use("/societies/:id/permissions", p.scope, society);
society.post("/search", p.candidates);
society.get("/project", p.project);
society.post("/project/sync", p.refresh);
society.route("/structure").get(p.structure).post(p.persistEntry);
society.post("/structure/initialize", p.setup);
society.patch("/structure/settings", p.updateDays);
society.route("/structure/:recordId").patch(p.persistEntry).delete(p.dropEntry);
const files = "/structure/:recordId/files";
const uploadFile = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 4 * 1024 * 1024,
    files: 1,
    fields: 3,
    fieldSize: 20000,
  },
}).single("file");

society.post(
  files,
  (req, res, next) =>
    uploadFile(req, res, (error) =>
      next(
        error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE"
          ? new HttpError(413, "Permission files must be 4 MB or smaller.")
          : error,
      ),
    ),
  f.upload,
);
society
  .route(files + "/:fileId")
  .patch(f.editFile)
  .delete(f.deleteFile);
society.get(files + "/:fileId/view", f.readFile);
society.get(files + "/:fileId/download", f.readFile);
export default router;
