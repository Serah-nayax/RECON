import { Router, type IRouter } from "express";
import { claudeKeyRejected, claudeModel, isClaudeConfigured } from "../lib/qualify/claudeClient.js";

const router: IRouter = Router();

// No key needed: the dashboard reads it to know whether it must ask for an access key.
// It tells nothing secret (local or shared, AI on or off, key refused or not).
router.get("/healthz", (_req, res) => {
  res.json({
    status: "ok",
    local: process.env.RECON_LOCAL === "1",
    ai: isClaudeConfigured()
      ? { provider: "claude", model: claudeModel(), keyRejected: claudeKeyRejected() }
      : null,
  });
});

export default router;
