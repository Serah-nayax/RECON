import { Router, type IRouter } from "express";
import { KNOWN_COUNTRIES } from "../lib/qualify/place.js";
import { checkClaudeKey, claudeKeyRejected, claudeModel, isClaudeConfigured } from "../lib/qualify/claudeClient.js";

const router: IRouter = Router();

// No key needed: the dashboard reads it to know whether it must ask for an access key.
// It tells nothing secret (local or shared, AI on or off, key refused or not).
router.get("/healthz", async (_req, res) => {
  // The key is checked here (at most every 10 minutes), so the page warns before a batch runs.
  // Waits at most 5 s: a slow network must not hold the page.
  if (isClaudeConfigured()) {
    await Promise.race([checkClaudeKey(), new Promise((resolve) => setTimeout(resolve, 5000))]);
  }
  res.json({
    status: "ok",
    local: process.env.RECON_LOCAL === "1",
    ai: isClaudeConfigured()
      ? { provider: "claude", model: claudeModel(), keyRejected: claudeKeyRejected() }
      : null,
  });
});

// No key needed either: the countries RECON names (the dashboard's country filter, "Other" for the rest).
// FEC reads it to show its "Open in RECON" button only for a country RECON can filter on.
router.get("/countries", (_req, res) => {
  res.json({ countries: [...KNOWN_COUNTRIES] });
});

export default router;
