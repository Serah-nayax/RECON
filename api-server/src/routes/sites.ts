// HTTP routes of the website scan: start, follow and stop. The scan itself runs in
// lib/sites/siteScanRunner.ts. It reads every place's website server-side (off the Nayax network)
// and writes the verdict (site alive? payment? cashless supplier?) onto each place for FEC to read.
import { Router, type IRouter } from "express";
import { apiKeyMiddleware } from "../lib/apiKeyMiddleware.js";
import { startSiteScan, stopSiteScan, getSiteScanStatus } from "../lib/sites/siteScanRunner.js";

const router: IRouter = Router();

router.use(apiKeyMiddleware);

/** Start a scan. { force: true } re-reads every site, even those read recently. */
router.post("/sites/scan", async (req, res) => {
  const force = !!(req.body as Record<string, unknown>)?.force;
  const { started, total } = await startSiteScan({ force });
  if (!started) {
    res.status(409).json({ error: "A site scan is already running", status: getSiteScanStatus() });
    return;
  }
  res.json({ started, total, status: getSiteScanStatus() });
});

/** How the scan is going. */
router.get("/sites/scan", (_req, res) => {
  res.json(getSiteScanStatus());
});

/** Stop a running scan. Progress read so far is kept (saved every 250 sites). */
router.post("/sites/scan/stop", (_req, res) => {
  const stopped = stopSiteScan();
  res.json({ stopped, status: getSiteScanStatus() });
});

export default router;
