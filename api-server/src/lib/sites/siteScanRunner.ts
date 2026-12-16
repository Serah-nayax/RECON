// Reads every place's website across all Maps searches and writes the verdict back onto the place
// (site alive? how are games paid? which cashless supplier?). Runs here, on the server, off the
// Nayax network — the same reason the Maps crawl runs here. The HTTP routes are in routes/sites.ts.
import { placesWithWebsite, applySiteResults } from "../maps/mapsStore.js";
import { checkSite, hostOfUrl, SOCIAL, type SiteResult } from "./siteScan.js";
import { logger } from "../logger.js";

const MAX_AGE_DAYS = 120;
const CONCURRENCY = Number(process.env.SITE_SCAN_CONCURRENCY) || 12; // gentle on a shared pod
const PER_HOST_GAP_MS = 1000; // one request per site at a time, ~1 s apart
const FLUSH_EVERY = 250; // save progress this often (per-job writes)

export type SiteScanState = "idle" | "running";

export interface SiteScanStatus {
  state: SiteScanState;
  total: number;
  done: number;
  startedAt: string | null;
  finishedAt: string | null;
  tally: Record<string, number>;
  error: string | null;
}

const status: SiteScanStatus = {
  state: "idle",
  total: 0,
  done: 0,
  startedAt: null,
  finishedAt: null,
  tally: {},
  error: null,
};
let abort: AbortController | null = null;

export function getSiteScanStatus(): SiteScanStatus {
  return { ...status, tally: { ...status.tally } };
}

export function stopSiteScan(): boolean {
  if (status.state !== "running" || !abort) return false;
  abort.abort();
  return true;
}

const daysSince = (d: string): number => (Date.now() - new Date(d).getTime()) / 864e5;

interface LeadRef {
  jobId: string;
  leadId: string;
}

/**
 * One row per place to scan: the websites to read, each mapped to every place that uses it (chains
 * share a site), skipping social links, off-topic places, and sites read recently with a clean
 * result. force re-reads every site.
 */
async function collectTargets(force: boolean): Promise<{ urlToLeads: Map<string, LeadRef[]>; urls: string[] }> {
  const urlToLeads = new Map<string, LeadRef[]>();
  const fresh = new Set<string>();
  // A few fields of each place with a website, from the database: not every search in memory.
  for (const lead of await placesWithWebsite()) {
    if (lead.relevance === "offTopic") continue; // banks/chemists etc. — FEC drops them anyway
    const host = hostOfUrl(lead.website);
    if (!host || SOCIAL.test(host)) continue;
    const url = lead.website;
    const refs = urlToLeads.get(url) ?? [];
    refs.push({ jobId: lead.jobId, leadId: lead.id });
    urlToLeads.set(url, refs);
    // A url is fresh (skip) only if some place carries a recent, non-error read of it.
    if (
      !force &&
      lead.siteCheckedAt &&
      daysSince(lead.siteCheckedAt) <= MAX_AGE_DAYS &&
      lead.siteStatus !== "error" &&
      lead.siteStatus !== "blocked"
    ) {
      fresh.add(url);
    }
  }
  const urls = [...urlToLeads.keys()].filter((u) => !fresh.has(u));
  // Spread each site's turns over the run so one host is not hit back to back.
  const perHost = new Map<string, string[]>();
  for (const u of urls) {
    const h = hostOfUrl(u);
    perHost.set(h, [...(perHost.get(h) ?? []), u]);
  }
  const spread: string[] = [];
  for (let k = 0; spread.length < urls.length; k++)
    for (const list of perHost.values()) if (list[k]) spread.push(list[k]);
  return { urlToLeads, urls: spread };
}

/**
 * Collected per job, flushed in one write per job (see mapsStore.applySiteResults), one job after
 * the other: each job is read from the database for its write, and only one at a time is held.
 */
let flushing: Promise<void> = Promise.resolve();
function flush(pending: Map<string, Map<string, SiteResult>>): Promise<void> {
  const batch = [...pending].filter(([, results]) => results.size);
  pending.clear();
  flushing = flushing.then(async () => {
    for (const [jobId, results] of batch) {
      try {
        await applySiteResults(jobId, results);
      } catch (err) {
        logger.warn({ jobId, err: err instanceof Error ? err.message : String(err) }, "Site scan results not saved for this search");
      }
    }
  });
  return flushing;
}

/**
 * Starts a scan of every place's website. Only one runs at a time. Returns at once with the number
 * of sites to read; the scan goes on in the background and its progress is in getSiteScanStatus().
 */
let collecting = false;
export async function startSiteScan(opts: { force?: boolean } = {}): Promise<{ started: boolean; total: number }> {
  if (status.state === "running" || collecting) return { started: false, total: status.total };

  collecting = true;
  let targets: Awaited<ReturnType<typeof collectTargets>>;
  try {
    targets = await collectTargets(!!opts.force);
  } finally {
    collecting = false;
  }
  const { urlToLeads, urls } = targets;
  abort = new AbortController();
  const signal = abort.signal;

  status.state = "running";
  status.total = urls.length;
  status.done = 0;
  status.startedAt = new Date().toISOString();
  status.finishedAt = null;
  status.tally = {};
  status.error = null;

  logger.info({ sites: urls.length, force: !!opts.force }, "Site scan started");

  void run(urls, urlToLeads, signal).catch((err) => {
    status.error = err instanceof Error ? err.message : String(err);
    logger.error({ err }, "Site scan failed");
  });

  return { started: true, total: urls.length };
}

async function run(
  urls: string[],
  urlToLeads: Map<string, LeadRef[]>,
  signal: AbortSignal,
): Promise<void> {
  const pending = new Map<string, Map<string, SiteResult>>();
  const addResult = (url: string, r: SiteResult): void => {
    for (const { jobId, leadId } of urlToLeads.get(url) ?? []) {
      let m = pending.get(jobId);
      if (!m) pending.set(jobId, (m = new Map()));
      m.set(leadId, r);
    }
    const key = r.status + (r.supplier ? " + supplier" : r.payment ? " + payment" : "");
    status.tally[key] = (status.tally[key] ?? 0) + 1;
    status.done++;
    if (status.done % FLUSH_EVERY === 0) void flush(pending);
  };

  const busy = new Set<string>();
  let i = 0;
  const t0 = Date.now();
  async function worker(): Promise<void> {
    while (i < urls.length && !signal.aborted) {
      const url = urls[i++];
      const h = hostOfUrl(url);
      while (busy.has(h) && !signal.aborted) await new Promise((s) => setTimeout(s, 300));
      if (signal.aborted) return;
      busy.add(h);
      let r = await checkSite(url);
      // Asked twice before calling a domain dead (a transient DNS failure).
      if (r.status === "dead" && /ENOTFOUND/.test(r.http)) {
        await new Promise((s) => setTimeout(s, 1500));
        r = await checkSite(url);
      }
      setTimeout(() => busy.delete(h), PER_HOST_GAP_MS);
      addResult(url, r);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, urls.length) }, worker),
  );
  await flush(pending);

  status.state = "idle";
  status.finishedAt = new Date().toISOString();
  abort = null;
  logger.info(
    { done: status.done, seconds: Math.round((Date.now() - t0) / 1000), aborted: signal.aborted, tally: status.tally },
    signal.aborted ? "Site scan stopped" : "Site scan done",
  );
}
