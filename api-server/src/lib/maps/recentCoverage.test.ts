// Tests of the "already searched" rule. Run: pnpm --filter @workspace/api-server test
import { test } from "node:test";
import assert from "node:assert/strict";
import { isCoreTerm, markRecentlySearched, normalizeTerm, placesInSkippedSquares } from "./recentCoverage.ts";
import type { GridCell } from "./geoGrid.ts";
import type { MapsJob } from "./mapsStore.ts";
import type { MapsLead } from "./googleMapsCrawler.ts";

const NOW = Date.parse("2026-11-30T12:00:00Z");
const DAY = 86_400_000;
const at = (daysAgo = 0) => new Date(NOW - daysAgo * DAY).toISOString();

function job(jobId: string, updatedAt: string, cells: Partial<GridCell>[], term = "arcade", results: Partial<MapsLead>[] = []): MapsJob {
  return { jobId, updatedAt, config: { searchTerm: term }, cells, results } as unknown as MapsJob;
}
/** A square an earlier search finished, not full (10 places). */
const done = (lat: number, lng: number, halfDeg: number, extra: Partial<GridCell> = {}): Partial<GridCell> =>
  ({ status: "done", lat, lng, halfDeg, rawPlaces: 10, viewPlaces: 10, leadsFound: 5, ...extra });
/** A square of the new search. */
const pending = (lat: number, lng: number, halfDeg: number, searchTerm = "arcade") =>
  ({ status: "pending", lat, lng, halfDeg, searchTerm }) as GridCell;
/** Runs the rule on one new square; returns it. */
function run(cell: GridCell, jobs: MapsJob[]): GridCell {
  markRecentlySearched([cell], jobs, NOW);
  return cell;
}
const quarter = (dy: number, dx: number, extra: Partial<GridCell> = {}) => done(10 + dy * 0.05, 10 + dx * 0.05, 0.05, extra);

test("a square inside a bigger covered square is skipped, credited to that search", () => {
  const cells = [pending(10, 10, 0.05)];
  const r = markRecentlySearched(cells, [job("A", at(), [done(10, 10, 0.5)])], NOW);
  assert.equal(cells[0].status, "skipped");
  assert.equal(cells[0].skippedReason, "recent");
  assert.equal(cells[0].skippedBy, "A");
  assert.equal(r.skipped, 1);
  assert.equal(r.lastSearchedOn, at());
});

test("two side-by-side squares together cover it", () => {
  assert.equal(run(pending(10, 10, 0.1), [job("B", at(), [done(10, 9.95, 0.1), done(10, 10.05, 0.1)])]).status, "skipped");
});

test("a gap between covered squares: searched again", () => {
  assert.equal(run(pending(10, 10, 0.1), [job("C", at(), [done(10, 9.95, 0.04), done(10, 10.06, 0.04)])]).status, "pending");
});

test("four quarters of a cut square cover it; the cut square alone does not", () => {
  const parent = done(10, 10, 0.1);
  const quarters = [quarter(-1, -1), quarter(-1, 1), quarter(1, -1), quarter(1, 1)].map((q) => ({ ...q, parentIndex: 0 }));
  assert.equal(run(pending(10, 10, 0.1), [job("D", at(), [parent, ...quarters])]).status, "skipped");
  assert.equal(run(pending(10, 10, 0.1), [job("E", at(), [parent, quarters[0]])]).status, "pending");
});

test("another term does not skip: 'arcade' leaves 'salle d'arcade' to search", () => {
  assert.equal(run(pending(10, 10, 0.05, "salle d'arcade"), [job("F", at(), [done(10, 10, 0.5)], "arcade")]).status, "pending");
  assert.equal(run(pending(10, 10, 0.05, "arcade"), [job("G", at(), [done(10, 10, 0.5, { searchTerm: "salle d'arcade" })])]).status, "pending");
});

test("the same term, written differently (case, accents, spaces), skips", () => {
  assert.equal(normalizeTerm("  Salle   d'Arcadé "), "salle d'arcade");
  assert.equal(run(pending(10, 10, 0.05, "Salle  d'Arcade"), [job("H", at(), [done(10, 10, 0.5, { searchTerm: "salle d'arcade" })])]).status, "skipped");
});

test("a bowling search covers nothing, and is never skipped", () => {
  assert.equal(run(pending(10, 10, 0.05), [job("I", at(), [done(10, 10, 0.5, { searchTerm: "bowling" })], "bowling")]).status, "pending");
  assert.equal(run(pending(10, 10, 0.05, "bowling"), [job("J", at(), [done(10, 10, 0.5, { searchTerm: "bowling" })], "bowling")]).status, "pending");
});

test("core terms: operator / rental / machine are not", () => {
  assert.equal(isCoreTerm("arcade machine operator"), false);
  assert.equal(isCoreTerm("family entertainment center"), true);
});

test("a square not searched in full is searched again", () => {
  const cases: [string, Partial<GridCell>][] = [
    ["full list (saturated)", done(10, 10, 0.5, { rawPlaces: 120, viewPlaces: 25 })],
    ["splitDeferred", done(10, 10, 0.5, { splitDeferred: true })],
    ["splitSkipped", done(10, 10, 0.5, { splitSkipped: true })],
    ["wider than 1°", done(10, 10, 0.6)],
    ["failed", { ...done(10, 10, 0.5), status: "failed" }],
  ];
  for (const [name, cell] of cases) assert.equal(run(pending(10, 10, 0.05), [job("K", at(), [cell])]).status, "pending", name);
});

test("covered 180 days ago: skipped; 184 days ago: searched again", () => {
  assert.equal(run(pending(10, 10, 0.05), [job("L", at(180), [done(10, 10, 0.5)])]).status, "skipped");
  assert.equal(run(pending(10, 10, 0.05), [job("M", at(184), [done(10, 10, 0.5)])]).status, "pending");
});

test("4-decimal rounding of square edges does not break coverage", () => {
  assert.equal(run(pending(10, 10, 0.05), [job("N", at(), [done(10.00005, 10.00005, 0.5)])]).status, "skipped");
});

test("the places found in skipped squares are taken, once, from the latest search", () => {
  const cells = [pending(10, 10, 0.05)];
  const inside = { id: "p1", name: "Arcade One", lat: 10.01, lng: 10.01, foundBy: "arcade", foundInCell: 0 };
  const outside = { id: "p2", name: "Far Away", lat: 11, lng: 11 };
  const jobs = [
    job("old", at(10), [done(10, 10, 0.5)], "arcade", [inside, outside]),
    job("new", at(1), [done(10, 10, 0.5)], "arcade", [{ ...inside, name: "Arcade One (latest)" }]),
  ];
  markRecentlySearched(cells, jobs, NOW);
  const places = placesInSkippedSquares(cells, jobs, NOW);
  assert.deepEqual(places.map((p) => p.name), ["Arcade One (latest)"]);
  assert.deepEqual(places[0].copiedFrom, { jobId: "new", date: at(1) });
  assert.equal(places[0].foundBy, undefined);
});
