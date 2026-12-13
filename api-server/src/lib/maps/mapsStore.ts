import { randomUUID } from "crypto";
import { db, mapsJobs } from "@workspace/db";
import { eq } from "drizzle-orm";
import { logger } from "../logger.js";
import { loadRowsCached } from "../dbRowCache.js";
import type { GridCell, MapsScope } from "./geoGrid.js";
import type { MapsField, MapsLead } from "./googleMapsCrawler.js";
import { relevanceOf, relevanceTerms } from "./relevance.js";
import type { SiteResult } from "../sites/siteScan.js";

export type MapsJobStatus = "pending" | "running" | "paused" | "done" | "failed";

export interface MapsJobConfig {
  searchTerm: string;
  scope: MapsScope;
  location: string;
  selectedFields: MapsField[];
  label?: string;
}

export interface MapsJob {
  jobId: string;
  config: MapsJobConfig;
  cells: GridCell[];
  results: MapsLead[];
  status: MapsJobStatus;
  totalCells: number;
  completedCells: number;
  totalLeads: number;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

const store = new Map<string, MapsJob>();
const pauseSignals = new Map<string, AbortController>();
const interruptedJobIds: string[] = [];

// Each update rewrites the whole job row (all leads), so coalesce bursts of updates
// into one write per job every PERSIST_DEBOUNCE_MS, and never run two writes for the
// same job at once (an older write must not land after a newer one).
const PERSIST_DEBOUNCE_MS = 2000;
const persistTimers = new Map<string, NodeJS.Timeout>();
const persistChains = new Map<string, Promise<void>>();
const PERSIST_RETRY_MS = 30_000;
const PERSIST_MAX_RETRIES = 60; // 30 minutes of outage
const persistFailures = new Map<string, number>();

function schedulePersist(jobId: string): void {
  if (persistTimers.has(jobId)) return;
  persistTimers.set(
    jobId,
    setTimeout(() => {
      persistTimers.delete(jobId);
      const job = store.get(jobId);
      if (!job) return;
      const next = (persistChains.get(jobId) ?? Promise.resolve()).then(() => persistJob(job));
      persistChains.set(jobId, next);
      void next.finally(() => {
        if (persistChains.get(jobId) === next) persistChains.delete(jobId);
      });
    }, PERSIST_DEBOUNCE_MS),
  );
}

/** Writes every pending debounced update now; call before the process exits. */
export async function flushMapsStore(): Promise<void> {
  const pending = [...persistTimers.keys()];
  for (const jobId of pending) {
    clearTimeout(persistTimers.get(jobId));
    persistTimers.delete(jobId);
    const job = store.get(jobId);
    if (!job) continue;
    persistChains.set(
      jobId,
      (persistChains.get(jobId) ?? Promise.resolve()).then(() => persistJob(job)),
    );
  }
  await Promise.all(persistChains.values());
}

/** Jobs that were running when the server last stopped; resumed automatically at startup. */
export function takeInterruptedJobIds(): string[] {
  return interruptedJobIds.splice(0);
}

/**
 * Writes RECON's verdict on each place onto the place itself, for FEC to read (see relevance.ts).
 * Done on the way to the database, so a row is consistent whichever path writes it.
 *
 * The screen does not read this field back: routes/maps.ts judges places again on GET, so a change
 * to the rule shows on old searches at once. The stored field is a copy for FEC, not the truth.
 *
 * A job's terms grow while it runs (translations, Google categories), and that can change the
 * verdict on places found earlier. So: when the terms changed, every place is judged again;
 * otherwise only places that carry no verdict yet. Returns true if a verdict changed.
 */
const stampedTerms = new Map<string, string>();
function stampRelevance(job: MapsJob): boolean {
  const terms = relevanceTerms(job);
  const signature = JSON.stringify([terms.userTerms, terms.autoTerms, terms.synonyms]);
  const termsChanged = stampedTerms.get(job.jobId) !== signature;
  stampedTerms.set(job.jobId, signature);
  let changed = false;
  for (const lead of job.results) {
    if (!termsChanged && lead.relevance) continue;
    const relevance = relevanceOf(lead, terms);
    if (lead.relevance !== relevance) { lead.relevance = relevance; changed = true; }
  }
  return changed;
}

async function persistJob(job: MapsJob): Promise<void> {
  stampRelevance(job);
  // A write queued before a delete must not bring the job back.
  if (!store.has(job.jobId)) return;
  try {
    await db
      .insert(mapsJobs)
      .values({
        jobId: job.jobId,
        searchTerm: job.config.searchTerm,
        scope: job.config.scope,
        location: job.config.location,
        selectedFields: job.config.selectedFields as unknown as Record<string, unknown>,
        cells: job.cells as unknown as Record<string, unknown>,
        results: job.results as unknown as Record<string, unknown>,
        status: job.status,
        totalCells: job.totalCells,
        completedCells: job.completedCells,
        totalLeads: job.totalLeads,
        error: job.error,
        createdAt: new Date(job.createdAt),
        updatedAt: new Date(job.updatedAt),
      })
      .onConflictDoUpdate({
        target: mapsJobs.jobId,
        set: {
          cells: job.cells as unknown as Record<string, unknown>,
          results: job.results as unknown as Record<string, unknown>,
          status: job.status,
          // Grows during the job (category terms, split cells): stale after a restart otherwise.
          totalCells: job.totalCells,
          completedCells: job.completedCells,
          totalLeads: job.totalLeads,
          error: job.error,
          updatedAt: new Date(job.updatedAt),
        },
      });
    persistFailures.delete(job.jobId);
  } catch (err) {
    // A network drop (DNS down, Neon unreachable) must not leave the stored job stale:
    // write the latest state again later, without logging the whole row each time.
    const failures = (persistFailures.get(job.jobId) ?? 0) + 1;
    persistFailures.set(job.jobId, failures);
    const cause = err instanceof Error ? String((err as { cause?: unknown }).cause ?? err.message).slice(0, 200) : String(err);
    logger.error({ jobId: job.jobId, failures, cause }, "Failed to persist maps job, retrying in 30s");
    if (failures <= PERSIST_MAX_RETRIES && store.has(job.jobId)) {
      setTimeout(() => schedulePersist(job.jobId), PERSIST_RETRY_MS);
    }
  }
}

/**
 * Rewrites at start the searches that were healed or newly judged — one at a time, never in
 * parallel. Writing them all at once held every row's JSON in flight together (~120 MB the day the
 * relevance field was added to 102 searches): enough to restart the server, which then loads and
 * rewrites again. Nothing is lost either way — a stored row stays until its new one is written — but
 * RECON is down meanwhile. Runs behind the server, which answers as soon as the rows are loaded.
 */
async function rewriteJobs(jobs: MapsJob[]): Promise<void> {
  if (!jobs.length) return;
  const startedAt = Date.now();
  let written = 0;
  for (const job of jobs) {
    // Deleted while the rewrite was running: nothing to write back.
    if (!store.has(job.jobId)) continue;
    // Through the job's own chain, like every other write: a search resumed at startup must never
    // write the same row at the same time, and an older write must not land after a newer one.
    const next = (persistChains.get(job.jobId) ?? Promise.resolve()).then(() => persistJob(job));
    persistChains.set(job.jobId, next);
    void next.finally(() => {
      if (persistChains.get(job.jobId) === next) persistChains.delete(job.jobId);
    });
    // persistJob keeps its own failures and retries them: this never rejects, and never stops the rest.
    await next;
    written++;
  }
  logger.info({ written, seconds: Math.round((Date.now() - startedAt) / 1000) }, "Maps jobs rewritten at startup");
}

export async function initMapsStore(): Promise<void> {
  const toPersist: MapsJob[] = [];
  try {
    const rows = await loadRowsCached<typeof mapsJobs.$inferSelect>(
      mapsJobs, "maps_jobs", mapsJobs.jobId, "jobId", ["createdAt", "updatedAt"],
    );
    for (const row of rows) {
      const cells = (row.cells as unknown as GridCell[]) ?? [];

      // Any cell stuck in "running" from a prior server instance should be reset
      // to "pending" so it gets retried when the job is resumed.
      const healedCells = cells.map((c) =>
        c.status === "running" ? { ...c, status: "pending" as const } : c,
      );

      // Any job that was "running" or "pending" when the server died is set to
      // "paused" and queued for automatic resume once the server is up.
      let status = row.status as MapsJobStatus;
      const error = row.error;
      if (status === "running" || status === "pending") {
        status = "paused";
        interruptedJobIds.push(row.jobId);
      }

      const completedCells = healedCells.filter(isCellFinished).length;
      const totalCells = healedCells.filter(isCellCounted).length;

      // A lead whose details were loading when the server stopped is marked partial. Results of
      // the former "Enrich" button (removed: qualifying is done in the Lead Qualifier) are dropped.
      const rawResults = (row.results as unknown as (MapsLead & Record<string, unknown>)[]) ?? [];
      const hadEnrichData = rawResults.some((lead) => "enrichStatus" in lead || "enrichResult" in lead);
      const healedResults: MapsLead[] = rawResults.map(
        ({ enrichStatus: _s, enrichResult: _r, enrichError: _e, ...lead }) => ({
          ...lead,
          ...(lead.detailStatus === "running" ? {
            detailStatus: "failed" as const,
            detailError: "Server restarted during detail extraction. Retry the search to continue.",
          } : {}),
        }),
      );
      const resultsChanged = hadEnrichData || healedResults.some(
        (lead, index) => lead.detailStatus !== rawResults[index]?.detailStatus,
      );

      const job: MapsJob = {
        jobId: row.jobId,
        config: {
          searchTerm: row.searchTerm,
          scope: row.scope as MapsScope,
          location: row.location ?? "",
          selectedFields: (row.selectedFields as unknown as MapsField[]) ?? [],
        },
        cells: healedCells,
        results: healedResults,
        status,
        // From the cells, like completedCells: older versions saved the first grid's size and
        // missed the cells added later (split cells, Google categories), showing "48/20".
        totalCells,
        completedCells,
        totalLeads: row.totalLeads,
        error,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      };

      // Places saved before the relevance was stored get it now.
      const relevanceStamped = stampRelevance(job);

      store.set(row.jobId, job);

      // Persist the healed state back to DB if we changed anything
      if (status !== row.status || completedCells !== row.completedCells || totalCells !== row.totalCells || resultsChanged || relevanceStamped) {
        toPersist.push(job);
      }
    }
    logger.info({ count: rows.length, rewriting: toPersist.length }, "Maps jobs loaded from database");
    // Not awaited: RECON answers at once, the rewrite runs behind it.
    void rewriteJobs(toPersist);
  } catch (err) {
    // Starting with no searches would look like lost data: the startup retries instead.
    store.clear();
    interruptedJobIds.length = 0;
    throw err;
  }
}

/**
 * Squares in the job's progress: all but those the user left out (status "skipped" with no reason).
 * Squares skipped by the job itself (already searched, or an off-topic term) count, as done.
 */
export function isCellCounted(c: GridCell): boolean {
  return c.status !== "skipped" || !!c.skippedReason;
}

/** A square the job is finished with: searched, failed, or skipped by the job itself. */
export function isCellFinished(c: GridCell): boolean {
  return c.status === "done" || c.status === "failed" || (c.status === "skipped" && !!c.skippedReason);
}

/**
 * Puts the squares Google refused back in the queue (Resume): they run again, the places found
 * are kept. Returns how many. Sydney (Dec 2026): 148 of 176 squares refused stayed failed.
 */
export function requeueFailedCells(jobId: string): number {
  const job = store.get(jobId);
  if (!job) return 0;
  let count = 0;
  for (const cell of job.cells) {
    if (cell.status !== "failed") continue;
    cell.status = "pending";
    cell.error = undefined;
    count++;
  }
  if (count) {
    job.completedCells = job.cells.filter(isCellFinished).length;
    job.updatedAt = new Date().toISOString();
    schedulePersist(jobId);
  }
  return count;
}

export function createMapsJob(config: MapsJobConfig, cells: GridCell[]): MapsJob {
  const jobId = randomUUID();
  const now = new Date().toISOString();
  const job: MapsJob = {
    jobId,
    config,
    cells,
    results: [],
    status: "pending",
    totalCells: cells.filter(isCellCounted).length,
    completedCells: cells.filter(isCellFinished).length,
    totalLeads: 0,
    error: null,
    createdAt: now,
    updatedAt: now,
  };
  store.set(jobId, job);
  void persistJob(job);
  return job;
}

/**
 * Deletes a search that is not running (finished, paused or failed), from memory and the database.
 * Returns "running" when it is still at work: pause it first.
 */
export async function deleteMapsJob(jobId: string): Promise<"deleted" | "not-found" | "running"> {
  const job = store.get(jobId);
  if (!job) return "not-found";
  if (job.status === "running" || job.status === "pending") return "running";
  store.delete(jobId);
  stampedTerms.delete(jobId);
  clearTimeout(persistTimers.get(jobId));
  persistTimers.delete(jobId);
  persistFailures.delete(jobId);
  await (persistChains.get(jobId) ?? Promise.resolve());
  try {
    await db.delete(mapsJobs).where(eq(mapsJobs.jobId, jobId));
  } catch (err) {
    // Not deleted in the database: keep it listed rather than have it come back at the next start.
    store.set(jobId, job);
    throw err;
  }
  return "deleted";
}

export function getMapsJob(jobId: string): MapsJob | undefined {
  return store.get(jobId);
}

export function listMapsJobs(): MapsJob[] {
  return Array.from(store.values()).sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
}

export function updateMapsJob(jobId: string, updates: Partial<MapsJob>): void {
  const job = store.get(jobId);
  if (!job) return;
  Object.assign(job, updates, { updatedAt: new Date().toISOString() });
  schedulePersist(jobId);
}

export function addMapsLeads(
  jobId: string,
  newLeads: MapsLead[],
  source?: { term: string; cellIndex: number },
): string[] {
  const job = store.get(jobId);
  if (!job) return [];

  // Deduplicate by id — prefer mapsUrl-derived IDs; fall back to name+address
  const existingIds = new Set(job.results.map((r) => r.id));
  const deduped = newLeads
    .filter((l) => l.id && !existingIds.has(l.id))
    .map((l) => (source ? { ...l, foundBy: source.term, foundInCell: source.cellIndex } : l));
  job.results.push(...deduped);
  job.totalLeads = job.results.length;
  job.updatedAt = new Date().toISOString();
  schedulePersist(jobId);
  return deduped.map((lead) => lead.id);
}

export interface TermYield {
  term: string;
  /** Learned from Google's categories, not typed or translated. */
  auto: boolean;
  minutes: number;
  /** Places this term's cells found first. */
  places: number;
  /** Of those, places the list shows (not hidden as unrelated). */
  shown: number;
}

/**
 * What each search term cost and brought. A term with many minutes and few shown places is
 * not worth searching. Places found before Nov 2026 have no term: they are not counted.
 */
export function termYield(job: MapsJob, isShown: (lead: MapsLead) => boolean): TermYield[] {
  const terms = new Map<string, TermYield>();
  const entry = (term: string) => {
    let t = terms.get(term);
    if (!t) terms.set(term, (t = { term, auto: false, minutes: 0, places: 0, shown: 0 }));
    return t;
  };
  for (const c of job.cells) {
    const t = entry(c.searchTerm || job.config.searchTerm);
    t.minutes += (c.durationMs ?? 0) / 60_000;
    if (c.autoTerm) t.auto = true;
  }
  for (const lead of job.results) {
    if (!lead.foundBy) continue;
    const t = entry(lead.foundBy);
    t.places++;
    if (isShown(lead)) t.shown++;
  }
  return [...terms.values()]
    .map((t) => ({ ...t, minutes: Math.round(t.minutes * 10) / 10 }))
    .sort((a, b) => b.minutes - a.minutes);
}

/**
 * Two moments of work closer than this count as one stretch (browser start-up, area grid,
 * Google categories learned between cells). A pause or a restart is longer.
 */
const ACTIVE_GAP_MS = 5 * 60_000;
/**
 * Pages assumed at once for cells finished before endedAt existed: 4 on most PCs then. Checked on
 * searches never paused (Las Vegas 0.23 h → 0.22 h, Sonoma 0.28 h → 0.22 h).
 */
const OLD_PAGES = 4;

/**
 * Time the search really ran, pauses and restarts left out: the union of the cells' run times
 * (several cells run at once), from the search's start. "From start to end" showed Finland at
 * 24 h after 15 pauses. Cells finished before endedAt existed (Nov 26, 2026) only have their
 * duration: their time is estimated (sum over OLD_PAGES). Never more than start to end.
 */
export function activeSearchTime(job: MapsJob): { ms: number; estimated: boolean } | null {
  const createdAt = new Date(job.createdAt).getTime();
  const wallMs = new Date(job.updatedAt).getTime() - createdAt;
  const intervals: [number, number][] = [[createdAt, createdAt]];
  let untimedMs = 0;
  for (const c of job.cells) {
    if (!c.durationMs) continue;
    if (c.endedAt) intervals.push([c.endedAt - c.durationMs, c.endedAt]);
    else untimedMs += c.durationMs;
  }
  intervals.sort((a, b) => a[0] - b[0]);
  let ms = 0;
  let [start, end] = intervals[0];
  for (const [s, e] of intervals.slice(1)) {
    if (s - end <= ACTIVE_GAP_MS) {
      end = Math.max(end, e);
      continue;
    }
    ms += end - start;
    [start, end] = [s, e];
  }
  ms += end - start + untimedMs / OLD_PAGES;
  ms = Math.min(ms, wallMs);
  return ms > 0 ? { ms: Math.round(ms), estimated: untimedMs > 0 } : null;
}

export function updateCell(jobId: string, cellIndex: number, updates: Partial<GridCell>): void {
  const job = store.get(jobId);
  if (!job) return;
  const cell = job.cells[cellIndex];
  if (!cell) return;
  Object.assign(cell, updates);
  if (
    updates.status === "done" ||
    updates.status === "failed" ||
    updates.status === "skipped"
  ) {
    job.completedCells = job.cells.filter(isCellFinished).length;
  }
  job.updatedAt = new Date().toISOString();
  schedulePersist(jobId);
}

export function pauseMapsJob(jobId: string): boolean {
  const job = store.get(jobId);
  // A search waiting for its turn (pending) can be paused too: it is then skipped when its turn comes.
  if (!job || (job.status !== "running" && job.status !== "pending")) return false;
  const ctrl = pauseSignals.get(jobId);
  if (ctrl) ctrl.abort();
  updateMapsJob(jobId, { status: "paused" });
  return true;
}

export function getAbortSignal(jobId: string): AbortSignal {
  const ctrl = new AbortController();
  pauseSignals.set(jobId, ctrl);
  return ctrl.signal;
}

export function clearAbortSignal(jobId: string): void {
  pauseSignals.delete(jobId);
}

export function isJobPausedOrDone(jobId: string): boolean {
  const job = store.get(jobId);
  if (!job) return true;
  return job.status === "paused" || job.status === "done" || job.status === "failed";
}

/** Every term the job searches: the first term and each cell's term (expansions included). */
export function jobSearchTerms(jobId: string): string[] {
  const job = store.get(jobId);
  if (!job) return [];
  return [...new Set([job.config.searchTerm, ...job.cells.map((c) => c.searchTerm ?? "")].filter(Boolean))];
}

/**
 * Writes the site-scan verdict (see lib/sites/siteScan.ts) onto the given places of a job, then
 * schedules ONE write for the whole job — never one write per place: a job row holds all its leads
 * as JSON, so a write per place would rewrite the whole row each time. Returns how many places got
 * a verdict. The scan runner collects a job's results and calls this once per job.
 */
export function applySiteResults(jobId: string, results: Map<string, SiteResult>): number {
  const job = store.get(jobId);
  if (!job) return 0;
  let changed = 0;
  for (const lead of job.results) {
    const r = results.get(lead.id);
    if (!r) continue;
    lead.siteStatus = r.status;
    lead.siteHttp = r.http || undefined;
    lead.siteFinalUrl = r.finalUrl || undefined;
    lead.payment = r.payment || undefined;
    lead.supplier = r.supplier || undefined;
    lead.proof = r.proof || undefined;
    lead.proofUrl = r.proofUrl || undefined;
    lead.siteCheckedAt = r.date;
    changed++;
  }
  if (changed) {
    job.updatedAt = new Date().toISOString();
    schedulePersist(jobId);
  }
  return changed;
}

export function updateMapsLead(jobId: string, leadId: string, updates: Partial<MapsLead>): void {
  const job = store.get(jobId);
  if (!job) return;
  const index = job.results.findIndex((r) => r.id === leadId);
  if (index === -1) return;
  Object.assign(job.results[index], updates);
  // The verdict was based on the name and the category: judge this place again if either moved.
  if (updates.name !== undefined || updates.category !== undefined) job.results[index].relevance = undefined;
  job.updatedAt = new Date().toISOString();
  schedulePersist(jobId);
}
