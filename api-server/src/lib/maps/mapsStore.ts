import { randomUUID } from "crypto";
import { db, mapsJobs } from "@workspace/db";
import { eq, inArray, sql, type SQL } from "drizzle-orm";
import { logger } from "../logger.js";
import type { GridCell, MapsScope } from "./geoGrid.js";
import type { MapsField, MapsLead } from "./googleMapsCrawler.js";
import { relevanceOf, relevanceTerms } from "./relevance.js";
import { coveredSquares, type CoveredSquare } from "./recentCoverage.js";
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

/** A search without its places and squares: what the searches list shows. */
export interface MapsJobSummary extends Omit<MapsJob, "results" | "cells"> {
  /** Places the list shows (not off-topic). */
  shownLeads: number;
  /** Squares skipped because an earlier search covered them. */
  skippedCells: number;
  activeTime: { ms: number; estimated: boolean } | null;
}

/** The terms a search ran, for the next search with the same term (see previousExpansions). */
export interface JobTermHistory {
  /** From before autoTerm existed: the extra terms are the ones other than the search's own. */
  legacy: boolean;
  /** The search's first term, lower case, trimmed. */
  searchTerm: string;
  /** Terms of the squares searched (lower case, trimmed): every term when legacy, else only those typed or translated. */
  ownTerms: string[];
  /** Terms the search learned from Google's categories, as written. Empty when legacy. */
  autoTerms: string[];
}

/*
 * Memory. A search's places and squares are its weight (161,514 places in 102 searches = 120 MB on
 * Dec 1, 2026, and growing with every search). Keeping every search whole in memory let the server
 * grow until it ran out (503, Dec 16, 2026). So:
 *  - every search keeps a small index in memory: its summary, the squares it covered, its terms,
 *    a hash of each place it shows (the unique-places count);
 *  - the whole search (places, squares) is in memory only while it runs, while a write of it is
 *    pending, or among the searches opened last (at most HOT_MAX_LEADS places together). The others
 *    are read from the database when opened (loadMapsJob).
 * Questions over every search's places (site scan, coverage, batch sources) are asked to the database.
 */
const hot = new Map<string, MapsJob>();
const indexById = new Map<string, JobIndex>();
const pinCounts = new Map<string, number>();
/** Searches interrupted by the last restart, held in memory until resumed (or left paused). */
const held = new Set<string>();
const loading = new Map<string, Promise<MapsJob | undefined>>();
const HOT_MAX_LEADS = Number(process.env.RECON_HOT_MAX_LEADS) || 40_000;
/** Rows read per query at startup: a few at a time, never the whole table at once. */
const LOAD_CHUNK = 4;
let indexVersion = 0;

interface JobIndex {
  summary: MapsJobSummary;
  covered: CoveredSquare[];
  terms: JobTermHistory;
  shownHashes: Float64Array;
  leadCount: number;
}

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

/** Queues a write of the job behind the ones already queued for it. */
function chainPersist(job: MapsJob): Promise<void> {
  const jobId = job.jobId;
  const next = (persistChains.get(jobId) ?? Promise.resolve()).then(() => persistJob(job));
  persistChains.set(jobId, next);
  void next.finally(() => {
    if (persistChains.get(jobId) === next) persistChains.delete(jobId);
    // Written: the job may leave memory now if it is not in use.
    trimHot();
  });
  return next;
}

function schedulePersist(jobId: string): void {
  if (persistTimers.has(jobId)) return;
  persistTimers.set(
    jobId,
    setTimeout(() => {
      persistTimers.delete(jobId);
      const job = hot.get(jobId);
      if (!job) return;
      void chainPersist(job);
    }, PERSIST_DEBOUNCE_MS),
  );
}

/** Writes every pending debounced update now; call before the process exits. */
export async function flushMapsStore(): Promise<void> {
  const pending = [...persistTimers.keys()];
  for (const jobId of pending) {
    clearTimeout(persistTimers.get(jobId));
    persistTimers.delete(jobId);
    const job = hot.get(jobId);
    if (!job) continue;
    void chainPersist(job);
  }
  await Promise.all(persistChains.values());
}

/** Jobs that were running when the server last stopped; resumed automatically at startup. */
export function takeInterruptedJobIds(): string[] {
  const ids = interruptedJobIds.splice(0);
  for (const id of ids) held.delete(id);
  return ids;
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
  if (!indexById.has(job.jobId)) return;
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
    if (failures <= PERSIST_MAX_RETRIES && indexById.has(job.jobId)) {
      // Kept in memory until written: the retry needs it, and the database has an older copy.
      pinMapsJob(job.jobId);
      setTimeout(() => {
        unpinMapsJob(job.jobId);
        schedulePersist(job.jobId);
      }, PERSIST_RETRY_MS);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Index: what every search keeps in memory.

/** A 52-bit hash of a place id (exact in a double; ~1 collision in 4 billion pairs). */
function placeHash(id: string): number {
  let h1 = 0x811c9dc5, h2 = 0x5bd1e995;
  for (let i = 0; i < id.length; i++) {
    const c = id.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x5bd1e995);
    h2 ^= h2 >>> 15;
  }
  return (h1 >>> 0) * 0x100000 + ((h2 >>> 0) & 0xfffff);
}

function termHistory(job: MapsJob): JobTermHistory {
  const termOf = (c: GridCell) => (c.searchTerm || job.config.searchTerm).toLowerCase().trim();
  const searched = job.cells.filter((c) => c.status !== "skipped");
  const legacy = !job.cells.some((c) => c.autoTerm);
  return {
    legacy,
    searchTerm: job.config.searchTerm.toLowerCase().trim(),
    ownTerms: [...new Set((legacy ? searched : searched.filter((c) => !c.autoTerm)).map(termOf))],
    autoTerms: legacy ? [] : [...new Set(job.cells.filter((c) => c.autoTerm && c.searchTerm).map((c) => c.searchTerm!))],
  };
}

function buildIndex(job: MapsJob): JobIndex {
  const terms = relevanceTerms(job);
  const hashes: number[] = [];
  for (const lead of job.results) {
    if (relevanceOf(lead, terms) !== "offTopic") hashes.push(placeHash(lead.id ?? ""));
  }
  const { results: _r, cells: _c, ...base } = job;
  return {
    summary: {
      ...base,
      config: { ...job.config },
      shownLeads: hashes.length,
      skippedCells: job.cells.filter((c) => c.status === "skipped" && c.skippedReason === "recent").length,
      activeTime: activeSearchTime(job),
    },
    covered: coveredSquares(job),
    terms: termHistory(job),
    shownHashes: Float64Array.from(hashes),
    leadCount: job.results.length,
  };
}

/** The job's index, worked out again if the job is in memory and changed since. */
function currentIndex(jobId: string): JobIndex | undefined {
  const entry = indexById.get(jobId);
  const job = hot.get(jobId);
  if (
    job &&
    (!entry ||
      entry.summary.updatedAt !== job.updatedAt ||
      entry.summary.status !== job.status ||
      entry.leadCount !== job.results.length)
  ) {
    const fresh = buildIndex(job);
    indexById.set(jobId, fresh);
    indexVersion++;
    return fresh;
  }
  return entry;
}

function allIndexes(): { jobId: string; entry: JobIndex }[] {
  const out: { jobId: string; entry: JobIndex }[] = [];
  for (const jobId of indexById.keys()) {
    const entry = currentIndex(jobId);
    if (entry) out.push({ jobId, entry });
  }
  return out;
}

/** Every search, newest first, without its places and squares. */
export function listMapsJobSummaries(): MapsJobSummary[] {
  return allIndexes()
    .map(({ entry }) => entry.summary)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

export function getMapsJobSummary(jobId: string): MapsJobSummary | undefined {
  return currentIndex(jobId)?.summary;
}

/** The squares each search covered, for the next search to skip (see recentCoverage.ts). */
export function coverageSources(): { jobId: string; updatedAt: string; covered: CoveredSquare[] }[] {
  return allIndexes().map(({ jobId, entry }) => ({ jobId, updatedAt: entry.summary.updatedAt, covered: entry.covered }));
}

/** The terms each search ran (see mapsJobRunner previousExpansions). */
export function termHistories(): { jobId: string; createdAt: string; terms: JobTermHistory }[] {
  return allIndexes().map(({ jobId, entry }) => ({ jobId, createdAt: entry.summary.createdAt, terms: entry.terms }));
}

let uniqueCache = { version: -1, count: 0 };
/** Unique places shown over all searches (a Google place found by two searches counts once). */
export function uniquePlaceCount(): number {
  const indexes = allIndexes();
  if (uniqueCache.version === indexVersion) return uniqueCache.count;
  // One sorted array of hashes, not a Set: 8 bytes a place.
  const all = new Float64Array(indexes.reduce((n, { entry }) => n + entry.shownHashes.length, 0));
  let at = 0;
  for (const { entry } of indexes) { all.set(entry.shownHashes, at); at += entry.shownHashes.length; }
  all.sort();
  let count = 0;
  for (let i = 0; i < all.length; i++) if (i === 0 || all[i] !== all[i - 1]) count++;
  uniqueCache = { version: indexVersion, count };
  return count;
}

// ---------------------------------------------------------------------------------------------
// Whole searches in memory.

/** Keeps the job in memory (the runner while it runs it). Each pin needs its unpin. */
export function pinMapsJob(jobId: string): void {
  pinCounts.set(jobId, (pinCounts.get(jobId) ?? 0) + 1);
}

export function unpinMapsJob(jobId: string): void {
  const n = (pinCounts.get(jobId) ?? 0) - 1;
  if (n > 0) pinCounts.set(jobId, n);
  else pinCounts.delete(jobId);
}

function canLeaveMemory(job: MapsJob): boolean {
  return (
    !pinCounts.has(job.jobId) &&
    !held.has(job.jobId) &&
    job.status !== "running" &&
    job.status !== "pending" &&
    !persistTimers.has(job.jobId) &&
    !persistChains.has(job.jobId) &&
    !pauseSignals.has(job.jobId)
  );
}

/** Lets the searches opened longest ago leave memory, down to HOT_MAX_LEADS places. */
function trimHot(keep?: string): void {
  let total = 0;
  for (const job of hot.values()) if (canLeaveMemory(job)) total += job.results.length;
  // Map order: the search used longest ago first.
  for (const job of [...hot.values()]) {
    if (total <= HOT_MAX_LEADS) break;
    if (job.jobId === keep || !canLeaveMemory(job)) continue;
    currentIndex(job.jobId); // its summary up to date before the places go
    hot.delete(job.jobId);
    total -= job.results.length;
  }
}
setInterval(() => trimHot(), 60_000).unref();

function touch(job: MapsJob): void {
  hot.delete(job.jobId);
  hot.set(job.jobId, job);
}

/**
 * A row as a job. At startup (heal), a job left running by the previous server is set to paused
 * (resumed automatically), its running squares and place pages are reset.
 */
function rowToJob(row: typeof mapsJobs.$inferSelect, heal: boolean): { job: MapsJob; interrupted: boolean; changed: boolean } {
  const cells = (row.cells as unknown as GridCell[]) ?? [];
  // Any cell stuck in "running" from a prior server instance should be reset
  // to "pending" so it gets retried when the job is resumed.
  const healedCells = heal ? cells.map((c) => (c.status === "running" ? { ...c, status: "pending" as const } : c)) : cells;

  // Any job that was "running" or "pending" when the server died is set to
  // "paused" and queued for automatic resume once the server is up.
  let status = row.status as MapsJobStatus;
  let interrupted = false;
  if (heal && (status === "running" || status === "pending")) {
    status = "paused";
    interrupted = true;
  }

  const completedCells = healedCells.filter(isCellFinished).length;
  const totalCells = healedCells.filter(isCellCounted).length;

  // A lead whose details were loading when the server stopped is marked partial. Results of
  // the former "Enrich" button (removed: qualifying is done in the Lead Qualifier) are dropped.
  const rawResults = (row.results as unknown as (MapsLead & Record<string, unknown>)[]) ?? [];
  const hadEnrichData = rawResults.some((lead) => "enrichStatus" in lead || "enrichResult" in lead);
  const healedResults: MapsLead[] = hadEnrichData || heal
    ? rawResults.map(({ enrichStatus: _s, enrichResult: _r, enrichError: _e, ...lead }) => ({
        ...lead,
        ...(heal && lead.detailStatus === "running" ? {
          detailStatus: "failed" as const,
          detailError: "Server restarted during detail extraction. Retry the search to continue.",
        } : {}),
      }))
    : rawResults;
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
    error: row.error,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
  const changed = status !== row.status || completedCells !== row.completedCells || totalCells !== row.totalCells || resultsChanged;
  return { job, interrupted, changed };
}

/** The search's name is not stored: the one known since it was created is kept. */
function keepLabel(job: MapsJob): void {
  const label = indexById.get(job.jobId)?.summary.config.label;
  if (label && !job.config.label) job.config.label = label;
}

/**
 * The whole search (places, squares): from memory, or read from the database. undefined if there is
 * no such search. Throws when the database cannot be reached.
 */
export async function loadMapsJob(jobId: string): Promise<MapsJob | undefined> {
  const inMemory = hot.get(jobId);
  if (inMemory) {
    touch(inMemory);
    return inMemory;
  }
  if (!indexById.has(jobId)) return undefined;
  let pending = loading.get(jobId);
  if (!pending) {
    pending = (async () => {
      const rows = await db.select().from(mapsJobs).where(eq(mapsJobs.jobId, jobId)).limit(1);
      // Loaded by another path or deleted meanwhile.
      const already = hot.get(jobId);
      if (already) return already;
      if (!rows[0] || !indexById.has(jobId)) return undefined;
      const { job } = rowToJob(rows[0], false);
      keepLabel(job);
      hot.set(jobId, job);
      trimHot(jobId);
      return job;
    })().finally(() => loading.delete(jobId));
    loading.set(jobId, pending);
  }
  return pending;
}

/**
 * Rewrites at start the searches that were healed or newly judged — one at a time, never in
 * parallel, each read again from the database, written, then let go: rewriting them all at once
 * held every row in memory together (~120 MB the day the relevance field was added to 102
 * searches), enough to restart the server, which then loads and rewrites again. Nothing is lost
 * either way — a stored row stays until its new one is written. Runs behind the server, which
 * answers as soon as the index is built.
 */
async function rewriteJobs(jobIds: string[]): Promise<void> {
  if (!jobIds.length) return;
  const startedAt = Date.now();
  let written = 0;
  for (const jobId of jobIds) {
    // Deleted while the rewrite was running: nothing to write back.
    if (!indexById.has(jobId)) continue;
    try {
      let job = hot.get(jobId);
      if (!job) {
        const rows = await db.select().from(mapsJobs).where(eq(mapsJobs.jobId, jobId)).limit(1);
        job = hot.get(jobId);
        if (!job) {
          if (!rows[0] || !indexById.has(jobId)) continue;
          job = rowToJob(rows[0], true).job;
          keepLabel(job);
          hot.set(jobId, job);
        }
      }
      // Every place judged again (the rule may have changed since the row was written).
      stampedTerms.delete(jobId);
      pinMapsJob(jobId);
      try {
        // Through the job's own chain, like every other write: a search resumed at startup must never
        // write the same row at the same time, and an older write must not land after a newer one.
        // persistJob keeps its own failures and retries them: this never rejects.
        await chainPersist(job);
      } finally {
        unpinMapsJob(jobId);
      }
      written++;
      trimHot();
    } catch (err) {
      logger.warn({ jobId, err: err instanceof Error ? err.message : String(err) }, "Maps job not rewritten at startup");
    }
  }
  logger.info({ written, seconds: Math.round((Date.now() - startedAt) / 1000) }, "Maps jobs rewritten at startup");
}

/**
 * Builds the index of every search, reading the rows a few at a time: the whole table is never in
 * memory at once. Searches interrupted by the restart stay in memory, to be resumed.
 */
export async function initMapsStore(): Promise<void> {
  const toRewrite: string[] = [];
  try {
    const ids = (await db.select({ jobId: mapsJobs.jobId }).from(mapsJobs)).map((r) => r.jobId);
    for (let i = 0; i < ids.length; i += LOAD_CHUNK) {
      const rows = await db.select().from(mapsJobs).where(inArray(mapsJobs.jobId, ids.slice(i, i + LOAD_CHUNK)));
      for (const row of rows) {
        const { job, interrupted, changed } = rowToJob(row, true);
        // Places saved before the relevance was stored, or judged by an older rule, get it now.
        const relevanceStamped = stampRelevance(job);
        indexById.set(job.jobId, buildIndex(job));
        if (interrupted) {
          interruptedJobIds.push(job.jobId);
          held.add(job.jobId);
          hot.set(job.jobId, job);
        }
        if (changed || relevanceStamped) toRewrite.push(job.jobId);
      }
    }
    indexVersion++;
    logger.info(
      { count: indexById.size, inMemory: hot.size, rewriting: toRewrite.length, heapMb: Math.round(process.memoryUsage().heapUsed / 1e6) },
      "Maps jobs indexed from database",
    );
    // Not awaited: RECON answers at once, the rewrite runs behind it. A local server shares the
    // database with the hosted one: it rewrites nothing (a search "running" there is not interrupted).
    if (process.env.RECON_LOCAL !== "1") void rewriteJobs(toRewrite);
  } catch (err) {
    // Starting with no searches would look like lost data: the startup retries instead.
    indexById.clear();
    hot.clear();
    held.clear();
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
 * The job must be in memory (loadMapsJob).
 */
export function requeueFailedCells(jobId: string): number {
  const job = hot.get(jobId);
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
  hot.set(jobId, job);
  indexById.set(jobId, buildIndex(job));
  indexVersion++;
  void chainPersist(job);
  return job;
}

/**
 * Deletes a search that is not running (finished, paused or failed), from memory and the database.
 * Returns "running" when it is still at work: pause it first.
 */
export async function deleteMapsJob(jobId: string): Promise<"deleted" | "not-found" | "running"> {
  const entry = indexById.get(jobId);
  if (!entry) return "not-found";
  const job = hot.get(jobId);
  const status = job?.status ?? entry.summary.status;
  if (status === "running" || status === "pending") return "running";
  indexById.delete(jobId);
  hot.delete(jobId);
  indexVersion++;
  stampedTerms.delete(jobId);
  clearTimeout(persistTimers.get(jobId));
  persistTimers.delete(jobId);
  persistFailures.delete(jobId);
  await (persistChains.get(jobId) ?? Promise.resolve());
  try {
    await db.delete(mapsJobs).where(eq(mapsJobs.jobId, jobId));
  } catch (err) {
    // Not deleted in the database: keep it listed rather than have it come back at the next start.
    indexById.set(jobId, entry);
    if (job) hot.set(jobId, job);
    indexVersion++;
    throw err;
  }
  return "deleted";
}

/**
 * The whole job if it is in memory (running, or opened lately), else undefined: the search runner
 * uses it for the job it runs. Routes use loadMapsJob, which reads the database when needed.
 */
export function getMapsJob(jobId: string): MapsJob | undefined {
  return hot.get(jobId);
}

export function updateMapsJob(jobId: string, updates: Partial<MapsJob>): void {
  const job = hot.get(jobId);
  if (!job) {
    logger.warn({ jobId, updates: Object.keys(updates) }, "Maps job update skipped: the job is not in memory");
    return;
  }
  Object.assign(job, updates, { updatedAt: new Date().toISOString() });
  schedulePersist(jobId);
}

export function addMapsLeads(
  jobId: string,
  newLeads: MapsLead[],
  source?: { term: string; cellIndex: number },
): string[] {
  const job = hot.get(jobId);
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
  const job = hot.get(jobId);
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
  const job = hot.get(jobId);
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
  const job = hot.get(jobId);
  if (!job) return true;
  return job.status === "paused" || job.status === "done" || job.status === "failed";
}

/** Every term the job searches: the first term and each cell's term (expansions included). */
export function jobSearchTerms(jobId: string): string[] {
  const job = hot.get(jobId);
  if (!job) return [];
  return [...new Set([job.config.searchTerm, ...job.cells.map((c) => c.searchTerm ?? "")].filter(Boolean))];
}

/**
 * Writes the site-scan verdict (see lib/sites/siteScan.ts) onto the given places of a job, then
 * schedules ONE write for the whole job — never one write per place: a job row holds all its leads
 * as JSON, so a write per place would rewrite the whole row each time. Returns how many places got
 * a verdict. The scan runner collects a job's results and calls this once per job. A job not in
 * memory is read from the database for the write, then let go.
 */
export async function applySiteResults(jobId: string, results: Map<string, SiteResult>): Promise<number> {
  const job = await loadMapsJob(jobId);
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
    // Written now, not in 2 s: the scan goes through every search, one after the other, and each
    // must leave memory before the next is read (a pending write holds the search in memory).
    clearTimeout(persistTimers.get(jobId));
    persistTimers.delete(jobId);
    await chainPersist(job);
  }
  return changed;
}

export function updateMapsLead(jobId: string, leadId: string, updates: Partial<MapsLead>): void {
  const job = hot.get(jobId);
  if (!job) return;
  const index = job.results.findIndex((r) => r.id === leadId);
  if (index === -1) return;
  Object.assign(job.results[index], updates);
  // The verdict was based on the name and the category: judge this place again if either moved.
  if (updates.name !== undefined || updates.category !== undefined) job.results[index].relevance = undefined;
  job.updatedAt = new Date().toISOString();
  schedulePersist(jobId);
}

// ---------------------------------------------------------------------------------------------
// Questions over every search's places, asked to the database (the searches are not all in memory).
// Searches in memory answer from memory: their latest places may not be written yet.

const idList = (ids: string[]): SQL => sql.join(ids.map((id) => sql`${id}`), sql`, `);

/** Searches not in memory, among those given (or all). */
function coldIds(jobIds?: string[]): string[] {
  return (jobIds ?? [...indexById.keys()]).filter((id) => indexById.has(id) && !hot.has(id));
}

type Box = { s: number; w: number; n: number; e: number };

/**
 * The places of the given searches inside any of the boxes, per search (only those places). For a
 * new search's skipped squares (recentCoverage.placesInSkippedSquares), without reading the
 * searches' other places. A place's position: its coordinates, or those in its Google Maps link.
 */
export async function placesInBoxes(jobIds: string[], boxes: Box[]): Promise<Pick<MapsJob, "jobId" | "updatedAt" | "results">[]> {
  if (!boxes.length) return [];
  const out: Pick<MapsJob, "jobId" | "updatedAt" | "results">[] = [];
  for (const id of jobIds) {
    const job = hot.get(id);
    if (job) out.push({ jobId: id, updatedAt: job.updatedAt, results: job.results });
  }
  const cold = coldIds(jobIds);
  if (!cold.length) return out;
  // A few hundred boxes at most per query; beyond that, their bounding box (the caller checks each place again).
  const where = boxes.length <= 300
    ? sql.join(boxes.map((b) => sql`(t.lat between ${b.s} and ${b.n} and t.lng between ${b.w} and ${b.e})`), sql` or `)
    : (() => {
        const s = Math.min(...boxes.map((b) => b.s)), n = Math.max(...boxes.map((b) => b.n));
        const w = Math.min(...boxes.map((b) => b.w)), e = Math.max(...boxes.map((b) => b.e));
        return sql`(t.lat between ${s} and ${n} and t.lng between ${w} and ${e})`;
      })();
  const result = await db.execute(sql`
    select t.job_id, t.lead from (
      select j.job_id, e.value as lead,
        case when jsonb_typeof(e.value->'lat') = 'number' and jsonb_typeof(e.value->'lng') = 'number' then (e.value->>'lat')::float8
             else coalesce(substring(e.value->>'mapsUrl' from '!3d(-?[0-9]+[.][0-9]+)!4d-?[0-9]+[.][0-9]+')::float8,
                           substring(e.value->>'mapsUrl' from '@(-?[0-9]+[.][0-9]+),-?[0-9]+[.][0-9]+')::float8) end as lat,
        case when jsonb_typeof(e.value->'lat') = 'number' and jsonb_typeof(e.value->'lng') = 'number' then (e.value->>'lng')::float8
             else coalesce(substring(e.value->>'mapsUrl' from '!3d-?[0-9]+[.][0-9]+!4d(-?[0-9]+[.][0-9]+)')::float8,
                           substring(e.value->>'mapsUrl' from '@-?[0-9]+[.][0-9]+,(-?[0-9]+[.][0-9]+)')::float8) end as lng
      from maps_jobs j cross join lateral jsonb_array_elements(j.results) e
      where j.job_id in (${idList(cold)})
    ) t
    where ${where}`);
  const byJob = new Map<string, MapsLead[]>();
  for (const row of result.rows as { job_id: string; lead: MapsLead }[]) {
    if (!byJob.has(row.job_id)) byJob.set(row.job_id, []);
    byJob.get(row.job_id)!.push(row.lead);
  }
  for (const [jobId, results] of byJob) {
    const summary = indexById.get(jobId)?.summary;
    if (summary) out.push({ jobId, updatedAt: summary.updatedAt, results });
  }
  return out;
}

/** A place with a website, as the site scan needs it (see siteScanRunner). */
export interface SitePlace {
  jobId: string;
  id: string;
  website: string;
  relevance?: string | null;
  siteCheckedAt?: string | null;
  siteStatus?: string | null;
}

/** Every place with a website, over all searches: a few fields each, not the whole places. */
export async function placesWithWebsite(): Promise<SitePlace[]> {
  const out: SitePlace[] = [];
  for (const job of hot.values()) {
    for (const lead of job.results) {
      if (!lead.website || !lead.id) continue;
      out.push({ jobId: job.jobId, id: lead.id, website: lead.website, relevance: lead.relevance, siteCheckedAt: lead.siteCheckedAt, siteStatus: lead.siteStatus });
    }
  }
  const cold = coldIds();
  for (let i = 0; i < cold.length; i += 50) {
    const result = await db.execute(sql`
      select j.job_id as "jobId", e.value->>'id' as id, e.value->>'website' as website, e.value->>'relevance' as relevance,
             e.value->>'siteCheckedAt' as "siteCheckedAt", e.value->>'siteStatus' as "siteStatus"
      from maps_jobs j cross join lateral jsonb_array_elements(j.results) e
      where j.job_id in (${idList(cold.slice(i, i + 50))})
        and coalesce(e.value->>'website', '') <> '' and coalesce(e.value->>'id', '') <> ''`);
    out.push(...(result.rows as unknown as SitePlace[]));
  }
  return out;
}

/** "arcade · Paris": a search's name in lists. */
export function jobLabel(summary: Pick<MapsJobSummary, "config">): string {
  return summary.config.label || `${summary.config.searchTerm} · ${summary.config.location}`;
}

/**
 * The search that found each place, by `name|address`, for the places named (see routes/qualify.ts
 * batch sources). When several searches found it, the oldest one.
 */
export async function searchLabelsOf(names: string[]): Promise<Map<string, string>> {
  const wanted = new Set(names.filter(Boolean));
  const found = new Map<string, { label: string; createdAt: string }>();
  const offer = (key: string, jobId: string) => {
    const summary = getMapsJobSummary(jobId);
    if (!summary) return;
    const current = found.get(key);
    if (!current || summary.createdAt < current.createdAt) found.set(key, { label: jobLabel(summary), createdAt: summary.createdAt });
  };
  if (!wanted.size) return new Map();
  for (const job of hot.values()) {
    for (const lead of job.results) if (lead.name && wanted.has(lead.name)) offer(`${lead.name}|${lead.address ?? ""}`, job.jobId);
  }
  const cold = coldIds();
  const list = [...wanted];
  // Names in chunks: a query's parameters are limited.
  for (let i = 0; cold.length && i < list.length; i += 1000) {
    const chunk = list.slice(i, i + 1000);
    const result = await db.execute(sql`
      select distinct j.job_id, e.value->>'name' as name, coalesce(e.value->>'address', '') as address
      from maps_jobs j cross join lateral jsonb_array_elements(j.results) e
      where j.job_id in (${idList(cold)}) and e.value->>'name' in (${idList(chunk)})`);
    for (const row of result.rows as { job_id: string; name: string; address: string }[]) offer(`${row.name}|${row.address}`, row.job_id);
  }
  return new Map([...found].map(([key, v]) => [key, v.label]));
}

/** For the logs: how much is in memory. */
export function mapsMemoryStats(): { searches: number; inMemory: number; placesInMemory: number } {
  let places = 0;
  for (const job of hot.values()) places += job.results.length;
  return { searches: indexById.size, inMemory: hot.size, placesInMemory: places };
}
