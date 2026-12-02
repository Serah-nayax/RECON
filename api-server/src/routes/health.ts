import { Router, type IRouter } from "express";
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

export default router;
