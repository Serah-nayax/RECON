import { Router, type IRouter } from "express";
import { apiKeyMiddleware } from "../lib/apiKeyMiddleware.js";
import { createBatch, getBatch, listBatches, cancelBatch, deleteBatch } from "../lib/qualify/qualifyStore.js";
import { runQualifyBatch } from "../lib/qualify/qualifyRunner.js";
import {
  checkClaudeKey,
  claudeKeyRejected,
  isClaudeConfigured,
  KEY_REFUSED_MESSAGE,
  NO_KEY_MESSAGE,
} from "../lib/qualify/claudeClient.js";
import { qualifyIcpLabel } from "../lib/icpStore.js";
import { logger } from "../lib/logger.js";
import type { LeadInput } from "../lib/qualify/qualifyStore.js";
import { canonicalizeLeadUrl } from "../lib/qualify/leadIdentity.js";
import { summarizeByMonth, summarizeUsage } from "../lib/qualify/aiUsage.js";
import { searchLabelsOf } from "../lib/maps/mapsStore.js";
import { findTigapoLocations } from "../lib/tigapoLocations.js";
import type { QualifyBatch } from "../lib/qualify/qualifyStore.js";
import { getQualifyOverview } from "../lib/qualify/overview.js";
import { needsCheck } from "../lib/qualify/toCheck.js";
import { gzipSync } from "node:zlib";

/**
 * Where a batch's leads come from, for the past qualifications list: the Maps search they were found by
 * ("arcade · Santa Rosa"), matched by name and address since a batch does not store its search.
 * A batch from an uploaded or pasted list gets null (the list shows its first lead names).
 */
const sourceCache = new Map<string, string | null>();
let sourceCacheAt = Date.now();
const SOURCE_CACHE_MS = 10 * 60_000;
/**
 * Only the first 20 leads of each batch are looked up, in the database (the searches are not all in
 * memory), and the answers kept 10 minutes: the list is opened often, its batches rarely change.
 * When the database cannot be reached, the batches show no source rather than fail.
 */
async function sourceIndex(batches: QualifyBatch[]): Promise<Map<string, string | null>> {
  if (Date.now() - sourceCacheAt > SOURCE_CACHE_MS) { sourceCache.clear(); sourceCacheAt = Date.now(); }
  const missing = new Set<string>();
  for (const b of batches) for (const lead of b.leads.slice(0, 20)) {
    if (!sourceCache.has(`${lead.input.name}|${lead.input.city ?? ""}`)) missing.add(lead.input.name);
  }
  if (missing.size) {
    try {
      const found = await searchLabelsOf([...missing]);
      for (const [key, label] of found) sourceCache.set(key, label);
      // Not found in any search (an uploaded list): remembered as such.
      for (const b of batches) for (const lead of b.leads.slice(0, 20)) {
        const key = `${lead.input.name}|${lead.input.city ?? ""}`;
        if (!sourceCache.has(key)) sourceCache.set(key, null);
      }
    } catch (err) {
      logger.warn({ err: err instanceof Error ? err.message : String(err) }, "Batch sources not read (database unreachable)");
    }
  }
  return sourceCache;
}

function batchSource(batch: QualifyBatch, index: Map<string, string | null>): string | null {
  const votes = new Map<string, number>();
  for (const lead of batch.leads.slice(0, 20)) {
    const label = index.get(`${lead.input.name}|${lead.input.city ?? ""}`);
    if (label) votes.set(label, (votes.get(label) ?? 0) + 1);
  }
  let best: string | null = null;
  for (const [label, n] of votes) if (!best || n > (votes.get(best) ?? 0)) best = label;
  return best;
}

const router: IRouter = Router();
// Leads are processed one by one and stored in the DB, so the cap only guards request size (body limit is 10mb).
const MAX_BATCH_SIZE = 5000;

router.use(apiKeyMiddleware);

/** Why a batch cannot run now (no key, or the key refused), or null when Claude is ready. */
async function qualifyBlockedReason(): Promise<string | null> {
  if (!isClaudeConfigured()) return NO_KEY_MESSAGE;
  // Checks the key if it was not checked in the last 10 minutes; waits at most 5 s.
  await Promise.race([checkClaudeKey(), new Promise((resolve) => setTimeout(resolve, 5000))]);
  return claudeKeyRejected() ? KEY_REFUSED_MESSAGE : null;
}

router.post("/qualify", async (req, res) => {
  const blocked = await qualifyBlockedReason();
  if (blocked) {
    res.status(409).json({ error: blocked });
    return;
  }
  const body = req.body as Record<string, unknown>;

  if (!body || !Array.isArray(body.leads) || body.leads.length === 0) {
    res.status(400).json({ error: "leads must be a non-empty array" });
    return;
  }
  if (body.leads.length > MAX_BATCH_SIZE) {
    res.status(400).json({ error: `A qualification batch can contain at most ${MAX_BATCH_SIZE} leads` });
    return;
  }

  const leads: LeadInput[] = [];
  const seenUrls = new Set<string>();
  for (const item of body.leads) {
    if (!item || typeof item !== "object") {
      res.status(400).json({ error: "Each lead must be an object" });
      return;
    }
    const l = item as Record<string, unknown>;
    if (!l.name || typeof l.name !== "string") {
      res.status(400).json({ error: "Each lead must have a name string" });
      return;
    }
    if (l.url != null && typeof l.url !== "string") {
      res.status(400).json({ error: "A lead's url must be a string" });
      return;
    }
    // A place with no website (many on Google Maps) is still qualified, from its name and category.
    const url = String(l.url ?? "").trim();
    const identity = url
      ? canonicalizeLeadUrl(url)
      : `name:${String(l.name).trim().toLowerCase()}|${String(l.city ?? "").trim().toLowerCase()}`;
    if (seenUrls.has(identity)) continue;
    seenUrls.add(identity);
    leads.push({
      name: String(l.name).trim(),
      url,
      category: l.category ? String(l.category) : undefined,
      city: l.city ? String(l.city) : undefined,
      country: l.country ? String(l.country) : undefined,
      notes: l.notes ? String(l.notes) : undefined,
      lat: typeof l.lat === "number" && Number.isFinite(l.lat) ? l.lat : undefined,
      lng: typeof l.lng === "number" && Number.isFinite(l.lng) ? l.lng : undefined,
    });
  }
  if (leads.length === 0) {
    res.status(400).json({ error: "No unique leads were provided" });
    return;
  }

  const batch = createBatch(leads, qualifyIcpLabel());

  setImmediate(() => {
    runQualifyBatch(batch.batchId);
  });

  res.status(202).json({
    batchId: batch.batchId,
    status: "pending",
    totalCount: batch.totalCount,
    message: `Qualification batch started. Poll GET /api/qualify/${batch.batchId} for results.`,
  });
});

router.get("/qualify", async (_req, res) => {
  const index = await sourceIndex(listBatches());
  const batches = listBatches().map((b) => ({
    source: batchSource(b, index),
    firstLeads: b.leads.slice(0, 3).map((l) => l.input.name),
    /** Every lead name, so the history search finds a lead anywhere in the batch. */
    leadNames: b.leads.map((l) => l.input.name),
    verdicts: {
      qualify: b.leads.filter((l) => l.verdict === "QUALIFY").length,
      borderline: b.leads.filter((l) => l.verdict === "BORDERLINE").length,
      disqualify: b.leads.filter((l) => l.verdict === "DISQUALIFY").length,
    },
    batchId: b.batchId,
    status: b.status,
    /** Leads scored without AI (no key, or AI off when the batch ran). */
    freeScored: b.leads.filter((l) => l.scorer === "free").length,
    icpSnapshot: b.icpSnapshot,
    totalCount: b.totalCount,
    completedCount: b.completedCount,
    createdAt: b.createdAt,
    updatedAt: b.updatedAt,
    usage: summarizeUsage(b.leads),
  }));
  res.json({ batches });
});

// AI consumption per month across all batches. Declared before /qualify/:batchId, which would match it.
router.get("/qualify/usage", (_req, res) => {
  const leads = listBatches().flatMap((b) =>
    b.leads.map((l) => ({ aiUsage: l.aiUsage, completedAt: l.completedAt ?? b.createdAt })),
  );
  res.json({ months: summarizeByMonth(leads) });
});

// Dashboard: every venue once, with its latest result. Declared before /qualify/:batchId.
// Gzipped by hand (a few thousand venues, about 1 MB of JSON; the app has no compression middleware).
router.get("/qualify/overview", (req, res) => {
  const body = JSON.stringify(getQualifyOverview());
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Vary", "Accept-Encoding");
  if (req.acceptsEncodings("gzip", "identity") === "gzip") {
    res.setHeader("Content-Encoding", "gzip");
    res.end(gzipSync(body));
    return;
  }
  res.end(body);
});

// Full results of the venues named ({ batchId, leadId }), for the dashboard's full Excel report.
// POST: a city or a country can be thousands of venues, too long for a URL.
router.post("/qualify/leads", (req, res) => {
  const refs = (req.body as { refs?: { batchId?: unknown; leadId?: unknown }[] })?.refs;
  if (!Array.isArray(refs) || refs.length > 20_000) {
    res.status(400).json({ error: "refs must be a list of at most 20000 { batchId, leadId }" });
    return;
  }
  const leads = [];
  for (const ref of refs) {
    const batch = typeof ref?.batchId === "string" ? getBatch(ref.batchId) : undefined;
    const lead = batch?.leads.find((l) => l.leadId === ref.leadId);
    if (batch && lead) leads.push({ batchId: batch.batchId, icpSnapshot: batch.icpSnapshot, lead });
  }
  const tigapo = findTigapoLocations(
    leads.map(({ lead }) => ({ name: lead.input.name, lat: lead.input.lat, lng: lead.input.lng, city: lead.input.city })),
  );
  const body = JSON.stringify({
    leads: leads.map((l, i) => ({ ...l, lead: { ...l.lead, tigapo: tigapo[i], toCheck: needsCheck(l.lead) } })),
  });
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  if (req.acceptsEncodings("gzip", "identity") === "gzip") {
    res.setHeader("Content-Encoding", "gzip");
    res.end(gzipSync(body));
    return;
  }
  res.end(body);
});

router.get("/qualify/:batchId", (req, res) => {
  const batch = getBatch(req.params.batchId);
  if (!batch) {
    res.status(404).json({ error: "Batch not found" });
    return;
  }
  // Each lead also says whether it is already a Tigapo location (see tigapoLocations.ts).
  const tigapo = findTigapoLocations(
    batch.leads.map((lead) => ({ name: lead.input.name, lat: lead.input.lat, lng: lead.input.lng, city: lead.input.city })),
  );
  const leads = batch.leads.map((lead, i) => ({ ...lead, tigapo: tigapo[i], toCheck: needsCheck(lead) }));
  res.json({ ...batch, leads, usage: summarizeUsage(batch.leads) });
});

router.post("/qualify/:batchId/stop", (req, res) => {
  const ok = cancelBatch(req.params.batchId);
  if (!ok) {
    res.status(400).json({ error: "Batch not found or not running" });
    return;
  }
  res.json({ ok: true });
});

router.delete("/qualify/:batchId", async (req, res) => {
  const result = await deleteBatch(req.params.batchId);
  if (result === "missing") {
    res.status(404).json({ error: "Batch not found" });
    return;
  }
  if (result === "running") {
    res.status(409).json({ error: "This batch is still running: stop it before deleting it" });
    return;
  }
  res.json({ ok: true });
});

router.post("/qualify/:batchId/retry", async (req, res) => {
  const blocked = await qualifyBlockedReason();
  if (blocked) {
    res.status(409).json({ error: blocked });
    return;
  }
  const source = getBatch(req.params.batchId);
  if (!source) {
    res.status(404).json({ error: "Batch not found" });
    return;
  }
  // Retrying a batch still at work would score (and pay for) its remaining leads twice.
  if (source.status === "pending" || source.status === "running") {
    res.status(409).json({ error: "This batch is still running: stop it or wait for it to finish before retrying" });
    return;
  }

  const incomplete = source.leads
    .filter((l) => l.status !== "done")
    .map((l) => l.input);

  if (incomplete.length === 0) {
    res.status(400).json({ error: "No incomplete leads to retry" });
    return;
  }

  const newBatch = createBatch(incomplete, qualifyIcpLabel());

  setImmediate(() => {
    runQualifyBatch(newBatch.batchId);
  });

  res.status(202).json({
    batchId: newBatch.batchId,
    status: "pending",
    totalCount: newBatch.totalCount,
    message: `Retrying ${newBatch.totalCount} incomplete leads.`,
  });
});

export default router;
