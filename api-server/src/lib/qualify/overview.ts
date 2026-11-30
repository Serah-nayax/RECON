// Dashboard overview: every venue qualified so far, counted once.
// A venue qualified several times (re-runs, same place in two searches) counts once, with its latest
// successful result: batch counts add up re-runs, so they overstate what the team has.
import { listBatches, type LeadResult, type QualifyBatch } from "./qualifyStore.js";
import { summarizeByMonth, summarizeUsage, type MonthUsage, type UsageSummary } from "./aiUsage.js";
import { findTigapoLocations } from "../tigapoLocations.js";
import { ALL_PROFILES, listIcps } from "../icpStore.js";
import { needsCheck } from "./toCheck.js";

export type VenueStatus = "CLIENT" | "QUALIFY" | "BORDERLINE" | "DISQUALIFY" | "FAILED" | "PENDING";

export interface OverviewVenue {
  name: string;
  url: string;
  address: string | null;
  country: string;
  icp: string;
  /** CLIENT when the venue is an active Tigapo location (by name), whatever its AI verdict. */
  status: VenueStatus;
  /** The AI verdict behind the status (a CLIENT keeps its verdict here). */
  verdict: LeadResult["verdict"];
  score: number | null;
  phone: string | null;
  recommendedAction: string | null;
  /** Where to open the result. */
  batchId: string;
  leadId: string;
  /** First and latest successful qualification (null if never scored). */
  firstAt: string | null;
  lastAt: string | null;
  /** Successful qualifications of this venue, and whether their verdicts disagree. */
  runs: number;
  verdictChanged: boolean;
  tigapoOperator: string | null;
  /** No website and nothing confirmed what it is: a person checks it (see toCheck.ts). */
  toCheck: boolean;
  /** What the AI says the venue is ("bowling centre with arcade"), else its first Google category. */
  venueType: string | null;
  chain: string | null;
  /** What it offers, from the AI's reading: "Party rooms", "Food & drink", "Redemption". */
  features: string[];
  /** Machine count and payment system, only when the AI found them (often unknown). */
  machines: string | null;
  payment: string | null;
  /** Why it is not scored (FAILED only). */
  error: string | null;
}

export interface QualifyOverview {
  generatedAt: string;
  batches: number;
  /** Lead results stored, re-runs included (what the old home page counted). */
  attempts: number;
  /** The current ICPs (shown even with no venue yet). */
  icps: string[];
  venues: OverviewVenue[];
  cost: { total: UsageSummary; months: MonthUsage[] };
}

const COUNTRY_ALIASES: Record<string, string> = {
  uk: "United Kingdom",
  gb: "United Kingdom",
  "great britain": "United Kingdom",
  england: "United Kingdom",
  scotland: "United Kingdom",
  wales: "United Kingdom",
  london: "United Kingdom",
  us: "United States",
  usa: "United States",
  "united states of america": "United States",
  fr: "France",
  paris: "France",
  il: "Israel",
  jerusalem: "Israel",
  "tel aviv": "Israel",
  "ישראל": "Israel",
  de: "Germany",
  deutschland: "Germany",
  allemagne: "Germany",
  es: "Spain",
  españa: "Spain",
  it: "Italy",
  italia: "Italy",
  au: "Australia",
  ca: "Canada",
  jp: "Japan",
  dk: "Denmark",
};

const KNOWN_COUNTRIES = new Set([
  "United Kingdom", "United States", "France", "Israel", "Germany", "Spain", "Italy", "Australia",
  "Canada", "Japan", "Denmark", "Netherlands", "Belgium", "Switzerland", "Austria", "Portugal",
  "Ireland", "Sweden", "Norway", "Finland", "Poland", "Mexico", "Brazil", "United Arab Emirates",
]);

function normalizeCountry(value: string | undefined | null): string | null {
  if (!value) return null;
  const v = value.trim().replace(/^\d[\d\s-]*/, "").trim();
  if (!v) return null;
  const alias = COUNTRY_ALIASES[v.toLowerCase()];
  if (alias) return alias;
  const titled = v.replace(/\b\p{L}/gu, (c) => c.toUpperCase());
  return KNOWN_COUNTRIES.has(titled) ? titled : null;
}

/** The lead's country, else the last part of its address ("…, Santa Rosa, CA 95401, United States"). */
export function countryOf(input: { country?: string; city?: string }): string {
  const fromField = normalizeCountry(input.country);
  if (fromField) return fromField;
  const address = input.city ?? "";
  const tail = address.split(",").pop() ?? "";
  const fromTail = normalizeCountry(tail);
  if (fromTail) return fromTail;
  // A local address has no country: "28 Rue Jean Jaurès, 92800 Puteaux", "Hauptstraße 5, 10115 Berlin".
  if (/[֐-׿]/.test(address) || /\bjerusalem\b/i.test(tail) || /\b\d{7}\s*$/.test(tail)) return "Israel";
  if (/\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\s*$/.test(tail)) return "United Kingdom";
  if (/^\s*\d{5}\s+\p{L}/u.test(tail)) {
    if (/(stra(ss|ß)e|str\.|platz|weg|allee)\b/i.test(address)) return "Germany";
    if (/\b(rue|bd|boulevard|av|avenue|allée|all|chemin|quai|place|pl|parv|route|impasse|zone|zac|centre commercial)\b/i.test(address)) return "France";
  }
  return "Other";
}

function normalizeText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** The same place in two batches (Maps gives the same name and address each time). */
export function venueKey(name: string, address: string | undefined | null, url: string): string {
  return `${normalizeText(name)}|${address ? normalizeText(address) : normalizeText(url)}`;
}

/** The ICP's name: the snapshot's first line. */
function icpName(batch: QualifyBatch): string {
  const first = (batch.icpSnapshot ?? "").split("\n")[0]?.trim() ?? "";
  return first.replace(/^(Nayax \/ )?Tigapo — /, "") || "Unnamed ICP";
}

function phoneOf(notes: string | undefined): string | null {
  const m = notes?.match(/phone\s+(\+?[\d][\d\s().-]{5,})/i);
  return m ? m[1]!.trim() : null;
}

const ICP_PREFIX = /^(Example — )?(Nayax \/ )?(Tigapo — )?/;

function icpWords(name: string): Set<string> {
  return new Set(normalizeText(name.replace(ICP_PREFIX, "")).split(" ").filter((w) => w.length > 2).map((w) => w.replace(/s$/, "")));
}

/** A venue scored with a deleted ICP is shown under the current ICP whose name is closest. */
function currentIcpResolver(): (name: string) => string {
  const current = listIcps().map((i) => i.name.replace(ICP_PREFIX, ""));
  const memo = new Map<string, string>();
  return (name) => {
    if (current.length === 0 || current.includes(name)) return name;
    const hit = memo.get(name);
    if (hit) return hit;
    const words = icpWords(name);
    let best = current[0]!;
    let bestScore = -1;
    for (const c of current) {
      const cw = icpWords(c);
      const common = [...words].filter((w) => cw.has(w)).length;
      const score = common / (words.size + cw.size - common || 1);
      if (score > bestScore) { best = c; bestScore = score; }
    }
    memo.set(name, best);
    return best;
  };
}

/** An AI value worth showing: not "unknown"/"none", cut to a short line. */
function known(value: string | null | undefined, max: number): string | null {
  const v = value?.trim();
  if (!v || /^(unknown|none|n\/a|not (found|stated|shown|mentioned))\b/i.test(v)) return null;
  return v.length > max ? `${v.slice(0, max - 1)}…` : v;
}

function venueFacts(lead: LeadResult): Pick<OverviewVenue, "venueType" | "chain" | "features" | "machines" | "payment"> {
  const vi = lead.venueIntel;
  const type = known(vi?.venueType, 48) ?? known(lead.input.category?.split(",")[0], 48);
  return {
    venueType: type ? type[0]!.toUpperCase() + type.slice(1) : null,
    chain: vi?.isChain ? known(vi.chainName, 32) : null,
    features: vi ? [vi.hasPartyRooms && "Party rooms", vi.hasFoodBeverage && "Food & drink", vi.hasRedemption && "Redemption"].filter((f): f is string => !!f) : [],
    machines: known(vi?.estimatedMachineCount, 32),
    payment: known(vi?.paymentSystem, 40),
  };
}

interface Attempt {
  lead: LeadResult;
  batch: QualifyBatch;
  icp: string;
  at: string;
}

function buildVenues(): { venues: OverviewVenue[]; attempts: number } {
  const byKey = new Map<string, Attempt[]>();
  const toCurrentIcp = currentIcpResolver();
  let attempts = 0;
  for (const batch of listBatches()) {
    const batchIcp = icpName(batch) === ALL_PROFILES ? ALL_PROFILES : toCurrentIcp(icpName(batch));
    for (const lead of batch.leads) {
      attempts++;
      const key = venueKey(lead.input.name, lead.input.city, lead.input.url);
      const list = byKey.get(key) ?? [];
      // "All profiles" batches: each lead has its own profile.
      const icp = lead.profile ? toCurrentIcp(lead.profile.replace(ICP_PREFIX, "")) : batchIcp;
      list.push({ lead, batch, icp, at: lead.completedAt ?? lead.startedAt ?? batch.createdAt });
      byKey.set(key, list);
    }
  }

  const venues: OverviewVenue[] = [];
  // GPS for the Tigapo check, kept aside (not sent).
  const gps: { lat?: number; lng?: number }[] = [];
  for (const list of byKey.values()) {
    list.sort((a, b) => a.at.localeCompare(b.at));
    const scored = list.filter((a) => a.lead.status === "done" && a.lead.verdict);
    const latestScored = scored[scored.length - 1];
    // A failed or running re-run does not hide an earlier result.
    const shown = latestScored ?? list[list.length - 1]!;
    const lead = shown.lead;
    const inProgress = !latestScored && list.some((a) => ["pending", "crawling", "scoring"].includes(a.lead.status)
      && ["pending", "running"].includes(a.batch.status));
    const status: VenueStatus = latestScored ? lead.verdict! : inProgress ? "PENDING" : "FAILED";
    venues.push({
      name: lead.input.name,
      url: lead.input.url,
      address: lead.input.city ?? null,
      country: countryOf(lead.input),
      icp: shown.icp,
      status,
      verdict: latestScored ? lead.verdict : null,
      score: latestScored ? lead.score : null,
      phone: phoneOf(lead.input.notes),
      recommendedAction: latestScored && lead.verdict !== "DISQUALIFY" ? lead.recommendedAction : null,
      batchId: shown.batch.batchId,
      leadId: lead.leadId,
      firstAt: scored[0]?.at ?? null,
      lastAt: latestScored?.at ?? null,
      runs: scored.length,
      verdictChanged: new Set(scored.map((a) => a.lead.verdict)).size > 1,
      tigapoOperator: null,
      toCheck: latestScored ? needsCheck(lead) : false,
      ...venueFacts(lead),
      error: status === "FAILED" ? lead.error : null,
    });
    gps.push({ lat: lead.input.lat, lng: lead.input.lng });
  }

  const tigapo = findTigapoLocations(
    venues.map((v, i) => ({ name: v.name, lat: gps[i]!.lat, lng: gps[i]!.lng, city: v.address ?? undefined })),
  );
  venues.forEach((v, i) => {
    const match = tigapo[i];
    if (match?.active && match.how === "name") {
      v.status = "CLIENT";
      v.tigapoOperator = match.operator ?? match.name;
    }
  });
  return { venues, attempts };
}

// Recomputed when a batch changed, and at most every 15 s while one is running.
let cached: { signature: string; at: number; value: QualifyOverview } | null = null;
const MIN_AGE_MS = 15_000;

function signature(): string {
  const batches = listBatches();
  return `${listIcps().map((i) => i.name).join(",")}|${batches.length}|${batches.reduce((max, b) => (b.updatedAt > max ? b.updatedAt : max), "")}`;
}

export function getQualifyOverview(): QualifyOverview {
  const sig = signature();
  if (cached && (cached.signature === sig || Date.now() - cached.at < MIN_AGE_MS)) return cached.value;

  const { venues, attempts } = buildVenues();
  const batches = listBatches();
  const allLeads = batches.flatMap((b) =>
    b.leads.map((l) => ({ aiUsage: l.aiUsage, completedAt: l.completedAt ?? b.createdAt })),
  );
  const value: QualifyOverview = {
    generatedAt: new Date().toISOString(),
    batches: batches.length,
    attempts,
    icps: listIcps().map((i) => i.name.replace(ICP_PREFIX, "")),
    venues,
    cost: { total: summarizeUsage(allLeads), months: summarizeByMonth(allLeads).slice(0, 6) },
  };
  cached = { signature: sig, at: Date.now(), value };
  return value;
}
