// Squares an earlier search already covered: a new search skips them, so an area searched before
// (Paris, then France) is not scanned twice. The rule follows FEC's completeCells
// (FEC/scripts/lib/recon-zones.mjs): a square counts as covered when its search finished, was not
// cut into quarters (the quarters count instead), was not left unfinished (splitSkipped /
// splitDeferred), is at most 1° wide, is not saturated (Google's list full), and was searched for
// arcades / family entertainment centres. Those are the venues the team sells to: a search for one
// kind of venue only (bowling) covers none of them. On top of FEC's rules, a square only covers a
// new search for the same term: "arcade" and "salle d'arcade" each find venues the other misses.
import type { GridCell } from "./geoGrid.js";
import type { MapsJob } from "./mapsStore.js";
import type { MapsLead } from "./googleMapsCrawler.js";

/** A covered square is reused for this many days after the search that covered it. */
export const RECENT_DAYS = 183;
const DAY_MS = 86_400_000;
const SATURATED_PLACES = 100, BUSY_PLACES = 20, CITY_HALF_DEG = 0.05, MAX_HALF_DEG = 0.5;
/** Squares are rounded to 4 decimals (~10 m): edges closer than this count as touching. */
const TOLERANCE_DEG = 0.0001;

// Same term list as FEC's recon-zones.mjs (CORE_TERM, NOT_CORE): keep the two in step.
const CORE_TERM = /\barcade\b|family entertainment|amusement cent|spielhalle|salle d.arcade|sala giochi|fliperama|recreativo|pelihalli|spelhall|игровой|ألعاب|משחקים/i;
const NOT_CORE = /operator|rental|machine/i;
export const isCoreTerm = (term: string | undefined): boolean => CORE_TERM.test(term || "") && !NOT_CORE.test(term || "");

/**
 * A search term compared across searches: lower case, no accents, single spaces.
 * "Salle d'Arcade" = "salle d'arcade"; "arcade" ≠ "salle d'arcade" (each finds venues the other misses).
 */
export function normalizeTerm(term: string | undefined): string {
  return String(term ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** A covered square: edges in degrees, the term it was searched for (normalised). */
export interface CoveredSquare { s: number; w: number; n: number; e: number; term: string }
/** A covered square with the job that covered it and when (ms). */
interface Covered extends CoveredSquare { jobId: string; at: number }

/**
 * What coverage needs of an earlier search: its covered squares already worked out (mapsStore keeps
 * them in memory for every search, so the searches' cells need not be), or the search itself.
 */
export type CoverageJob = Pick<MapsJob, "jobId" | "updatedAt"> &
  ({ covered: CoveredSquare[] } | Pick<MapsJob, "cells" | "config">);

/** The squares of one finished job that count as covered (FEC's completeCells, same rules). */
export function coveredSquares(job: Pick<MapsJob, "cells" | "config">): CoveredSquare[] {
  const cells = job.cells;
  const cut = new Set<number>();
  for (const c of cells) if (c.parentIndex != null) cut.add(c.parentIndex);
  const out: CoveredSquare[] = [];
  cells.forEach((c, i) => {
    if (c.status !== "done" || !c.lat || !c.lng || !c.halfDeg) return;
    if (cut.has(i)) return;                                  // its quarters cover it
    if (c.splitSkipped || c.splitDeferred) return;
    if (c.halfDeg > MAX_HALF_DEG) return;
    const raw = c.rawPlaces ?? c.leadsFound ?? 0, view = c.viewPlaces ?? raw;
    if (raw >= SATURATED_PLACES && view >= BUSY_PLACES) return;
    if (c.halfDeg > CITY_HALF_DEG && view >= BUSY_PLACES) return;
    const term = c.searchTerm || job.config.searchTerm;
    if (!isCoreTerm(term)) return;
    out.push({ s: c.lat - c.halfDeg, w: c.lng - c.halfDeg, n: c.lat + c.halfDeg, e: c.lng + c.halfDeg, term: normalizeTerm(term) });
  });
  return out;
}

/**
 * Is the square covered by the given squares together? Either one of them contains it, or several
 * do (their union covers it). `hit` holds the covered squares touching it, edges widened by the tolerance.
 */
function coveredBy(hit: Covered[], r: { s: number; w: number; n: number; e: number }): boolean {
  if (hit.some((b) => b.s <= r.s && b.w <= r.w && b.n >= r.n && b.e >= r.e)) return true;
  // Union: cut the square into horizontal strips at every edge; each strip must be covered end to end.
  const edges = new Set<number>([r.s, r.n]);
  for (const b of hit) {
    if (b.s > r.s && b.s < r.n) edges.add(b.s);
    if (b.n > r.s && b.n < r.n) edges.add(b.n);
  }
  const ys = [...edges].sort((a, b) => a - b);
  for (let i = 0; i + 1 < ys.length; i++) {
    const mid = (ys[i] + ys[i + 1]) / 2;
    const spans = hit
      .filter((b) => b.s <= mid && b.n >= mid)
      .map((b) => [Math.max(b.w, r.w), Math.min(b.e, r.e)] as const)
      .sort((a, b) => a[0] - b[0]);
    let reach = r.w, ok = false;
    for (const [from, to] of spans) {
      if (from > reach) break;
      reach = Math.max(reach, to);
      if (reach >= r.e) { ok = true; break; }
    }
    if (!ok) return false;
  }
  return true;
}

/**
 * Marks the pending squares of a new search that an earlier search covered as skipped
 * (status "skipped", skippedReason "recent", skippedBy the covering job). Changes `cells` in place.
 * A square is skipped only when earlier searches for the same term (normalizeTerm) covered it in
 * full: "arcade" does not skip "salle d'arcade". Only arcade / family entertainment centre terms
 * skip: a search for another kind of venue is searched in full. Returns how many were skipped,
 * and the latest date.
 */
export function markRecentlySearched(
  cells: GridCell[],
  jobs: CoverageJob[],
  now = Date.now(),
): { skipped: number; lastSearchedOn: string | null } {
  const cutoff = now - RECENT_DAYS * DAY_MS;
  const covered: Covered[] = [];
  for (const job of jobs) {
    const at = Date.parse(job.updatedAt);
    if (!Number.isFinite(at) || at < cutoff) continue;
    const squares = "covered" in job ? job.covered : coveredSquares(job);
    for (const square of squares) covered.push({ ...square, jobId: job.jobId, at });
  }
  const T = TOLERANCE_DEG;
  let skipped = 0, lastAt = 0;
  for (const cell of cells) {
    if (cell.status !== "pending" || !cell.lat || !cell.lng || !cell.halfDeg) continue;
    if (!isCoreTerm(cell.searchTerm)) continue;
    const term = normalizeTerm(cell.searchTerm);
    const h = cell.halfDeg;
    const r = { s: cell.lat - h, w: cell.lng - h, n: cell.lat + h, e: cell.lng + h };
    // Squares searched for the same term touching this one, widened by the tolerance
    const hit = covered
      .filter((b) => b.term === term)
      .filter((b) => b.s - T < r.n && b.n + T > r.s && b.w - T < r.e && b.e + T > r.w)
      .map((b) => ({ ...b, s: b.s - T, w: b.w - T, n: b.n + T, e: b.e + T }));
    if (!hit.length || !coveredBy(hit, r)) continue;
    // Credited to the most recent covering square it touches
    const by = hit.reduce((best, b) => (b.at > best.at ? b : best));
    cell.status = "skipped";
    cell.skippedReason = "recent";
    cell.skippedBy = by.jobId;
    skipped++;
    lastAt = Math.max(lastAt, by.at);
  }
  return { skipped, lastSearchedOn: lastAt ? new Date(lastAt).toISOString() : null };
}

/** A place's position: its coordinates, or those in its Google Maps link. */
export function placePosition(lead: Pick<MapsLead, "lat" | "lng" | "mapsUrl">): { lat: number; lng: number } | null {
  if (typeof lead.lat === "number" && typeof lead.lng === "number") return { lat: lead.lat, lng: lead.lng };
  const url = String(lead.mapsUrl ?? "");
  const m = url.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/) ?? url.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
  return m ? { lat: Number(m[1]), lng: Number(m[2]) } : null;
}

/** The squares of a new search skipped as "recent", edges widened by the tolerance. */
export function skippedSquares(cells: GridCell[]): { s: number; w: number; n: number; e: number }[] {
  return cells
    .filter((c) => c.status === "skipped" && c.skippedReason === "recent" && c.halfDeg)
    .map((c) => ({ s: c.lat - c.halfDeg! - TOLERANCE_DEG, w: c.lng - c.halfDeg! - TOLERANCE_DEG, n: c.lat + c.halfDeg! + TOLERANCE_DEG, e: c.lng + c.halfDeg! + TOLERANCE_DEG }));
}

/**
 * The places earlier searches (within 183 days, any term) found inside the squares skipped as
 * "recent": the new search lists them too, so its list covers its whole area. Each place once
 * (Google id), from the most recent search that found it, marked with that search (copiedFrom).
 */
export function placesInSkippedSquares(
  cells: GridCell[],
  jobs: Pick<MapsJob, "jobId" | "updatedAt" | "results">[],
  now = Date.now(),
): MapsLead[] {
  const squares = skippedSquares(cells);
  if (!squares.length) return [];
  const cutoff = now - RECENT_DAYS * DAY_MS;
  const recent = jobs
    .filter((job) => { const at = Date.parse(job.updatedAt); return Number.isFinite(at) && at >= cutoff; })
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const byId = new Map<string, MapsLead>();
  for (const job of recent) {
    for (const lead of job.results) {
      if (!lead.id || !lead.name || byId.has(lead.id)) continue;
      const p = placePosition(lead);
      if (!p || !squares.some((q) => p.lat >= q.s && p.lat <= q.n && p.lng >= q.w && p.lng <= q.e)) continue;
      // Not found by this search's terms or squares: left out of its per-term figures.
      const { foundBy: _t, foundInCell: _c, copiedFrom: _f, ...place } = lead;
      byId.set(lead.id, { ...place, copiedFrom: { jobId: job.jobId, date: job.updatedAt } });
    }
  }
  return [...byId.values()];
}
