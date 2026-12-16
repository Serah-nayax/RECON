// HTTP routes of the Google Maps search: start, follow, pause and resume a search, suggest
// areas, preview the grid, send the places to the Lead Qualifier. The search itself runs in
// lib/mapsJobRunner.ts.
import { Router, type IRouter } from "express";
import { apiKeyMiddleware } from "../lib/apiKeyMiddleware.js";
import {
  createMapsJob,
  addMapsLeads,
  loadMapsJob,
  listMapsJobSummaries,
  uniquePlaceCount,
  coverageSources,
  placesInBoxes,
  updateMapsJob,
  pauseMapsJob,
  deleteMapsJob,
  requeueFailedCells,
  termYield,
  activeSearchTime,
  type MapsJob,
} from "../lib/maps/mapsStore.js";
import { generateSmartGrid, generateGridFromBbox, type AreaInput, type GridCell, type MapsScope } from "../lib/maps/geoGrid.js";
import { resolveArea, suggestOsmAreas } from "../lib/maps/areas.js";
import { suggestPlaces } from "../lib/maps/gazetteer.js";
import { ALL_FIELDS, type MapsField, type MapsLead } from "../lib/maps/googleMapsCrawler.js";
import { qualifyIcpLabel } from "../lib/icpStore.js";
import { createBatch, listBatches } from "../lib/qualify/qualifyStore.js";
import { canonicalizeLeadUrl, sameVenueNearby } from "../lib/qualify/leadIdentity.js";
import { runQualifyBatch } from "../lib/qualify/qualifyRunner.js";
import { localiseTerms, termSynonyms } from "../lib/maps/translateTerms.js";
import { type PlaceRelevance } from "../lib/maps/searchProfile.js";
import { relevanceOf, relevanceTerms } from "../lib/maps/relevance.js";
import { MAX_JOB_CELLS, startMapsJob } from "../lib/maps/mapsJobRunner.js";
import { findTigapoLocations } from "../lib/tigapoLocations.js";
import { markRecentlySearched, placesInSkippedSquares, skippedSquares, RECENT_DAYS } from "../lib/maps/recentCoverage.js";

const router: IRouter = Router();

router.use(apiKeyMiddleware);

/** "Paris" (typed) or { label: "Paris", osmId: "R7444" } (picked in the suggestions). */
function parseAreaInput(raw: unknown): AreaInput[] {
  if (typeof raw === "string") return raw.trim() ? [{ label: raw.trim() }] : [];
  if (raw && typeof raw === "object") {
    const { label, osmId } = raw as Record<string, unknown>;
    if (typeof label !== "string" || !label.trim()) return [];
    return [{ label: label.trim(), osmId: typeof osmId === "string" && osmId.trim() ? osmId.trim() : undefined }];
  }
  return [];
}

router.post("/maps/search", async (req, res) => {
  const body = req.body as Record<string, unknown>;

  // Accept searchTerms[] (new) or legacy searchTerm string
  let searchTerms: string[] = [];
  if (Array.isArray(body.searchTerms) && body.searchTerms.length > 0) {
    searchTerms = body.searchTerms.map(String).map((s) => s.trim()).filter(Boolean);
  } else if (body.searchTerm && typeof body.searchTerm === "string") {
    searchTerms = [body.searchTerm.trim()];
  }
  if (searchTerms.length === 0) {
    res.status(400).json({ error: "searchTerms is required" });
    return;
  }

  const rawFields = Array.isArray(body.selectedFields) ? body.selectedFields : ALL_FIELDS;
  const selectedFields = rawFields.filter((f): f is MapsField =>
    ALL_FIELDS.includes(f as MapsField),
  );
  const label = typeof body.label === "string" ? body.label.trim() || undefined : undefined;

  // Accept areas[] (new) or legacy area string. An area is free text, or a suggestion picked
  // in the list: { label, osmId } (exact OpenStreetMap area, see areas.ts).
  let areas: AreaInput[] = [];
  if (Array.isArray(body.areas) && body.areas.length > 0) {
    areas = (body.areas as unknown[]).flatMap(parseAreaInput);
  } else {
    const legacy = String(body.area ?? body.location ?? "").trim();
    if (legacy) areas = [{ label: legacy }];
  }

  const rawBbox = body.bbox as Record<string, unknown> | undefined;
  const hasBbox = rawBbox && typeof rawBbox === "object" &&
    ["minLat", "maxLat", "minLng", "maxLng"].every((k) => k in rawBbox!);

  if (areas.length === 0 && !hasBbox) {
    res.status(400).json({ error: "area or bbox is required" });
    return;
  }

  // Build one cell grid per area (+ one for bbox if provided)
  type AreaGrid = { location: string; countryCode?: string; cells: GridCell[] };
  const areaGrids: AreaGrid[] = [];

  try {
    if (hasBbox) {
      const bbox = {
        minLat: Number(rawBbox!.minLat), maxLat: Number(rawBbox!.maxLat),
        minLng: Number(rawBbox!.minLng), maxLng: Number(rawBbox!.maxLng),
      };
      areaGrids.push({ location: label || "Custom area", cells: generateGridFromBbox(bbox, searchTerms[0]) });
    }
    // Keep the full grid density for every term: Google only lists the top places per
    // search, so larger cells lose venues (Chicago, 7 terms: 28 cells found far fewer
    // leads than the full 140).
    for (const area of areas) {
      const cells = await generateSmartGrid(area, searchTerms[0]);
      // Already resolved by the grid (cached): its country picks the search languages.
      const resolved = await resolveArea({ osmId: area.osmId, text: area.label });
      areaGrids.push({ location: area.label, countryCode: resolved?.countryCode, cells });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
    return;
  }

  // Apply cell selection only when there's exactly one area (single preview)
  const rawSelected = body.selectedCellIndices;
  const selSet = Array.isArray(rawSelected) && rawSelected.length > 0 && areaGrids.length === 1
    ? new Set(rawSelected.map(Number))
    : null;

  const scope = "city" as MapsScope;

  const MAX_CELLS = MAX_JOB_CELLS;

  // Each term in the area's language(s) (Japan: ゲームセンター), plus the term as typed: in Paris
  // "salle d'arcade" finds most venues, but "arcade" adds real ones Google only tags in English
  // (VR arcades, chains, game shops).
  const localTermsByArea = await Promise.all(
    areaGrids.map(({ location: loc, countryCode }) => localiseTerms(searchTerms, loc, countryCode)),
  );

  // One combined job — flatten all (area × term) cells into a single cell list.
  // Each cell carries its own searchTerm override (localised) so the scraper uses the right query.
  // The job itself may add cells for the main Google category once it has learned it
  // (see runMapsJob / searchProfile.ts).
  const allCells = areaGrids.flatMap(({ cells }, areaIndex) => {
    const localTerms = localTermsByArea[areaIndex].length ? localTermsByArea[areaIndex] : searchTerms;
    const resolvedCells = selSet
      ? cells.map((cell, idx) => selSet.has(idx) ? cell : { ...cell, status: "skipped" as const })
      : cells;
    return localTerms.flatMap((term) =>
      resolvedCells.map((c) => ({ ...c, searchTerm: term, label: localTerms.length > 1 ? `${term} — ${c.label}` : c.label })),
    );
  });

  // Re-index cells so indices are sequential across the combined list
  const indexedCells = allCells.map((c, i) => ({ ...c, index: i }));

  // Squares an earlier search already covered (within 183 days) are skipped, unless the team asks to
  // search again anyway ("force"). The places the earlier searches found there are added to this
  // search, so its list (and Qualify All) covers the whole area.
  const force = body.force === true;
  // The squares each search covered are kept in memory; the places are read from the database, only
  // those of recent searches inside the skipped squares.
  const coverage = force ? { skipped: 0, lastSearchedOn: null } : markRecentlySearched(indexedCells, coverageSources());
  let copiedPlaces: MapsLead[] = [];
  if (coverage.skipped) {
    const cutoff = Date.now() - RECENT_DAYS * 86_400_000;
    const recentIds = listMapsJobSummaries().filter((j) => Date.parse(j.updatedAt) >= cutoff).map((j) => j.jobId);
    try {
      copiedPlaces = placesInSkippedSquares(indexedCells, await placesInBoxes(recentIds, skippedSquares(indexedCells)));
    } catch (err) {
      res.status(503).json({ error: `Could not read the earlier searches' places (database unreachable): ${err instanceof Error ? err.message : String(err)}` });
      return;
    }
  }

  const activeCells = indexedCells.filter((c) => c.status !== "skipped");
  if (activeCells.length > MAX_CELLS) {
    res.status(400).json({
      error: `Too many grid cells: ${activeCells.length} (max ${MAX_CELLS}). Reduce the number of areas or search terms, or use cell selection to limit the area.`,
    });
    return;
  }

  const combinedLabel = label || searchTerms.join(", ");
  const combinedLocation = areas.map((a) => a.label).join(", ") || (label ?? "Custom area");

  // Dry run: the same plan, nothing started (the dashboard shows the squares skipped before the launch).
  if (body.dryRun === true) {
    res.json({
      dryRun: true,
      cellsToSearch: activeCells.length,
      skippedCells: coverage.skipped,
      lastSearchedOn: coverage.lastSearchedOn,
      copiedPlaces: copiedPlaces.length,
      force,
    });
    return;
  }

  const job = createMapsJob(
    { searchTerm: searchTerms[0], scope, location: combinedLocation, selectedFields, label: combinedLabel },
    indexedCells,
  );
  if (copiedPlaces.length) addMapsLeads(job.jobId, copiedPlaces);

  setImmediate(() => startMapsJob(job.jobId));

  res.status(202).json({
    jobId: job.jobId,
    jobIds: [job.jobId],
    status: "pending",
    totalCells: job.totalCells,
    cellsToSearch: activeCells.length,
    skippedCells: coverage.skipped,
    lastSearchedOn: coverage.lastSearchedOn,
    copiedPlaces: copiedPlaces.length,
    force,
    jobCount: 1,
    termCount: searchTerms.length,
    message: `Maps search started. ${activeCells.length} grid cell(s) to process${coverage.skipped ? `, ${coverage.skipped} already searched on ${coverage.lastSearchedOn?.slice(0, 10)} skipped (their ${copiedPlaces.length} places added)` : ""}.`,
  });
});

/**
 * Countries, regions, departments and towns matching what the user is typing: instant, from the
 * area list. `source=osm` asks OpenStreetMap instead (districts, small towns; takes seconds).
 */
router.get("/maps/areas/suggest", async (req, res) => {
  const q = String(req.query.q ?? "");
  if (req.query.source === "osm") {
    const lang = String(req.query.lang ?? "en");
    res.json({ suggestions: await suggestOsmAreas(q, lang) });
    return;
  }
  res.json({ suggestions: suggestPlaces(q) });
});

router.post("/maps/preview-grid", async (req, res) => {
  const body = req.body as Record<string, unknown>;
  const rawBbox = body.bbox as Record<string, unknown> | undefined;
  try {
    let cells;
    if (rawBbox && typeof rawBbox === "object") {
      const bbox = {
        minLat: Number(rawBbox.minLat),
        maxLat: Number(rawBbox.maxLat),
        minLng: Number(rawBbox.minLng),
        maxLng: Number(rawBbox.maxLng),
      };
      cells = generateGridFromBbox(bbox, "preview");
    } else {
      const area = String(body.area ?? body.location ?? "").trim();
      const osmId = typeof body.osmId === "string" ? body.osmId : undefined;
      cells = await generateSmartGrid({ label: area, osmId }, "preview");
    }
    res.json({ cells, count: cells.length });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message });
  }
});


const RELEVANCE_RANK: Record<PlaceRelevance, number> = { match: 0, other: 1, offTopic: 2 };

/**
 * Each place with its relevance to the search (see placeRelevance). "offTopic" places stay stored
 * (the rule can change, and they can be checked) but are left out of the list, export and qualifying.
 *
 * Judged here on every GET, never read from the stored `relevance` field: that way a change to the
 * rule shows on old searches without rewriting them. The stored field (mapsStore.stampRelevance)
 * is the copy FEC reads; this is what the screen shows.
 */
function withRelevance(job: MapsJob): (MapsLead & { relevance: PlaceRelevance })[] {
  const terms = relevanceTerms(job);
  return job.results.map((lead) => ({ ...lead, relevance: relevanceOf(lead, terms) }));
}

router.get("/maps", (_req, res) => {
  // From the index kept in memory (see mapsStore): the searches' places are not read.
  // Unique places over all searches: a Google place id found by two searches counts once.
  res.json({ jobs: listMapsJobSummaries(), uniquePlaces: uniquePlaceCount() });
});

/** The whole search, read from the database when it is not in memory; 404 / 503 answered here. */
async function jobOr404(jobId: string, res: Parameters<Parameters<typeof router.get>[1]>[1], notFound = "Maps job not found"): Promise<MapsJob | undefined> {
  try {
    const job = await loadMapsJob(jobId);
    if (!job) res.status(404).json({ error: notFound });
    return job;
  } catch (err) {
    res.status(503).json({ error: `Could not read the search (database unreachable): ${err instanceof Error ? err.message : String(err)}` });
    return undefined;
  }
}

router.get("/maps/:jobId", async (req, res) => {
  const job = await jobOr404(req.params.jobId, res);
  if (!job) return;
  // Each place also says whether it is already a Tigapo location (see tigapoLocations.ts).
  const leads = withRelevance(job);
  const tigapo = findTigapoLocations(leads);
  const results = leads.map((lead, i) => ({ ...lead, tigapo: tigapo[i] }));
  const shownIds = new Set(results.filter((lead) => lead.relevance !== "offTopic").map((lead) => lead.id));
  const skippedCells = job.cells.filter((c) => c.status === "skipped" && c.skippedReason === "recent").length;
  // Terms the search stopped because they list mostly unrelated places (see isOffTopicTerm).
  const stopped = new Map<string, number>();
  for (const c of job.cells) {
    if (c.skippedReason !== "offTopicTerm") continue;
    const term = c.searchTerm || job.config.searchTerm;
    stopped.set(term, (stopped.get(term) ?? 0) + 1);
  }
  const stoppedTerms = [...stopped].map(([term, cells]) => ({ term, cells }));
  res.json({ ...job, results, skippedCells, stoppedTerms, activeTime: activeSearchTime(job), termYield:termYield(job, (lead) => shownIds.has(lead.id)) });
});

router.post("/maps/:jobId/pause", (req, res) => {
  const ok = pauseMapsJob(req.params.jobId);
  if (!ok) {
    res.status(400).json({ error: "Job not found or not running" });
    return;
  }
  res.json({ ok: true });
});

/** Keys that identify a lead: its website (canonical) and its name + city. Two leads sharing one are the same venue. */
function leadKeys(input: { name: string; url?: string; city?: string }): string[] {
  const city = String(input.city ?? "").trim().toLowerCase();
  const keys = [`n:${input.name.trim().toLowerCase()}|${city}`];
  const url = String(input.url ?? "").trim();
  if (url) keys.push(`u:${canonicalizeLeadUrl(url)}|${city}`);
  return keys;
}

type Seen = { name: string; url?: string; lat?: number; lng?: number };
/** Every lead already in a qualification batch, whatever started it (FEC, CSV, Maps, RECON): exact keys, and the
 *  leads with GPS on a ~1 km grid to find the same venue under another city text (FEC sends "Madrid", Maps the full address). */
function qualifiedIdentities(): { keys: Set<string>; grid: Map<string, Seen[]> } {
  const keys = new Set<string>(), grid = new Map<string, Seen[]>();
  for (const batch of listBatches()) for (const l of batch.leads) {
    for (const k of leadKeys(l.input)) keys.add(k);
    const { lat, lng } = l.input;
    if (typeof lat === "number" && typeof lng === "number") {
      const g = cellOf(lat, lng); if (!grid.has(g)) grid.set(g, []); grid.get(g)!.push(l.input);
    }
  }
  return { keys, grid };
}
const cellOf = (lat: number, lng: number) => `${Math.floor(lat * 100)}:${Math.floor(lng * 100)}`;
/** The lead already qualified that is this venue (exact key, or same name / website less than 150 m away), else null. */
function alreadyQualifiedAs(input: ReturnType<typeof toQualifyInput>, seen: ReturnType<typeof qualifiedIdentities>): { name: string; metres: number | null } | null {
  if (leadKeys(input).some((k) => seen.keys.has(k))) return { name: input.name, metres: null };
  if (typeof input.lat !== "number" || typeof input.lng !== "number") return null;
  const i = Math.floor(input.lat * 100), j = Math.floor(input.lng * 100);
  for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++)
    for (const s of seen.grid.get(`${i + di}:${j + dj}`) ?? []) {
      const m = sameVenueNearby(input, s);
      if (m != null) return { name: s.name, metres: m };
    }
  return null;
}

/** What the qualifier gets for a Maps place: its website when it has one, and what Google Maps says of it. */
function toQualifyInput(lead: MapsLead) {
  const notes = [
    lead.rating != null
      ? `Google Maps rating ${lead.rating}★${lead.reviewCount != null ? ` from ${lead.reviewCount} reviews` : ""}`
      : "",
    lead.phone ? `phone ${lead.phone}` : "",
  ].filter(Boolean).join("; ");
  return {
    name: lead.name,
    url: lead.website ?? "",
    category: lead.category,
    city: lead.address,
    notes: notes || undefined,
    lat: lead.lat,
    lng: lead.lng,
  };
}

/**
 * Sends the job's places to the Lead Qualifier: the ones in `leadIds`, or every place of the list
 * (off-topic places left out). Places without a website are qualified too (from their name,
 * category and Google Maps data); the places matching the search go first.
 */
router.post("/maps/:jobId/qualify-all", async (req, res) => {
  const job = await jobOr404(req.params.jobId, res);
  if (!job) return;

  const body = (req.body ?? {}) as { leadIds?: unknown };
  const wanted = Array.isArray(body.leadIds) ? new Set(body.leadIds.map(String)) : null;
  // Places already qualified in an earlier batch (any source) are not paid for again. Each one skipped is listed with
  // the lead it matched, so the team can check no venue was lost.
  const seen = qualifiedIdentities();
  const candidates = withRelevance(job)
    .filter((lead) => lead.name && (wanted ? wanted.has(lead.id) : lead.relevance !== "offTopic"))
    .sort((a, b) => RELEVANCE_RANK[a.relevance] - RELEVANCE_RANK[b.relevance]);
  const skippedPlaces: { name: string; matched: string; metres: number | null }[] = [];
  const eligibleLeads = candidates.filter((lead) => {
    const hit = alreadyQualifiedAs(toQualifyInput(lead), seen);
    if (hit) skippedPlaces.push({ name: lead.name, matched: hit.name, metres: hit.metres });
    return !hit;
  });
  const skipped = skippedPlaces.length;

  if (eligibleLeads.length === 0) {
    res.status(409).json({ error: skipped ? "Every place was already qualified in an earlier batch" : "No places to qualify", skipped, skippedPlaces });
    return;
  }

  const batch = createBatch(eligibleLeads.map(toQualifyInput), qualifyIcpLabel());

  setImmediate(() => {
    runQualifyBatch(batch.batchId);
  });

  res.status(202).json({
    ok: true,
    batchId: batch.batchId,
    count: eligibleLeads.length,
    skipped,
    skippedPlaces,
    message: `Qualify batch started for ${eligibleLeads.length} lead(s)${skipped ? `, ${skipped} already qualified in an earlier batch skipped` : ""}`,
  });
});

router.post("/maps/:jobId/resume", async (req, res) => {
  const job = await jobOr404(req.params.jobId, res, "Job not found");
  if (!job) return;
  // A failed search (e.g. a timeout near the end) resumes too: only its cells not done yet run again.
  // A finished search resumes when Google refused some of its squares: those run again.
  const hasRefusedCells = job.cells.some((c) => c.status === "failed");
  if (job.status !== "paused" && job.status !== "failed" && !(job.status === "done" && hasRefusedCells)) {
    res.status(400).json({ error: "Job is not paused or failed" });
    return;
  }

  requeueFailedCells(job.jobId);
  updateMapsJob(job.jobId, { status: "running", error: null });

  setImmediate(() => {
    startMapsJob(job.jobId);
  });

  res.status(202).json({
    jobId: job.jobId,
    status: "running",
    message: "Job resumed.",
  });
});

/** Deletes a finished, paused or failed search and its places. A running search must be paused first. */
router.delete("/maps/:jobId", async (req, res) => {
  try {
    const outcome = await deleteMapsJob(req.params.jobId);
    if (outcome === "not-found") {
      res.status(404).json({ error: "Maps job not found" });
      return;
    }
    if (outcome === "running") {
      res.status(409).json({ error: "This search is running: pause it before deleting it" });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(503).json({ error: `Could not delete the search (database unreachable): ${err instanceof Error ? err.message : String(err)}` });
  }
});


export default router;
