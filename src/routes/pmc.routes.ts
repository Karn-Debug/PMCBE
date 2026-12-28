import {
  sendOtp,
  verifyOtp,
  employeeReply,
} from "../controllers/employee-login.controller.js";
import accounts from "./pmc-accounts.routes.js";
import { Router } from "express";
import multer from "multer";
import { HttpError } from "../utils/http-error.js";
import { loginLimit, resetLimit } from "../middleware/rate-limit.middleware.js";
import * as auth from "../controllers/pmc-auth.controller.js";
import * as societies from "../controllers/pmc-society.controller.js";
import * as reports from "../controllers/pmc-feasibility.controller.js";
import procurementRoutes, { publicBids } from "./procurement.routes.js";
import registerRoutes from "./society-register.routes.js";
import permissionRoutes from "./society-permissions.routes.js";
import {
  beginReset,
  finishReset,
} from "../controllers/pmc-reset.controller.js";
const router = Router();
const reportFile = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024, fields: 0, files: 1 },
}).single("file");
router.use(accounts);
router.post("/auth/invitation", loginLimit, auth.invitation);
router.post("/auth/set-password", loginLimit, auth.setPassword);
router.post("/auth/employee/send-otp", loginLimit, sendOtp);
router.post("/auth/employee/verify-otp", loginLimit, verifyOtp);
router.post("/auth/invitation-login", loginLimit, auth.invitationLogin);
router.post("/auth/login", loginLimit, auth.login);
router.post("/auth/forgot-password", resetLimit, beginReset);
router.post("/auth/reset-password", resetLimit, finishReset);
router.post("/auth/logout", auth.logout);
router.use("/bid", publicBids);
router.use(auth.authenticate);
import workspace from "./workspace.routes.js";
router.use(workspace);
router.use(procurementRoutes);
router.use(registerRoutes);
router.get("/auth/me", (_req, res) =>
  res.json(
    res.locals.companies ? employeeReply(res.locals.companies) : res.locals.pmc,
  ),
);
router.get("/societies", societies.list);
router.post("/societies", societies.create);
router.patch("/societies", societies.update);
router.get("/societies/:id", societies.get);
router.use(permissionRoutes);
const path = "/societies/:id/feasibility";
router.get(path, reports.list);
router.get(path + "/workbook", reports.download);
router.post(
  path,
  (req, res, next) =>
    reportFile(req, res, (error) =>
      next(
        error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE"
          ? new HttpError(
              413,
              "Choose an Excel workbook or PDF of 4 MB or less.",
            )
          : error,
      ),
    ),
  reports.upload,
);
router.get(path + "/:revision", reports.get);
router.patch(path + "/:revision/remarks", reports.remarks);
router.use((_req, res) =>
  res.status(404).json({ error: "Endpoint not found." }),
);
export default router;
