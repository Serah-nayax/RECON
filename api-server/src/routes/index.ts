import { Router, type IRouter } from "express";
import healthRouter from "./health";
import icpRouter from "./icp";
import qualifyRouter from "./qualify";
import crmRouter from "./crm";
import mapsRouter from "./maps";
import sitesRouter from "./sites";
import configRouter from "./config";
import tigapoRouter from "./tigapo";

const router: IRouter = Router();

router.use(healthRouter);
router.use(icpRouter);
router.use(qualifyRouter);
router.use(crmRouter);
router.use(mapsRouter);
router.use(sitesRouter);
router.use(configRouter);
router.use(tigapoRouter);

export default router;
