import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  LayoutDashboard, Download, CheckCircle2, AlertTriangle, XCircle, Handshake, CircleSlash, Loader2,
  ExternalLink, Search, SearchCheck, Sparkles, ArrowRight, RefreshCw, Phone, Globe, ChevronDown, X,
} from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { overviewApi, type OverviewVenue, type VenueStatus } from "@/lib/qualifyApi";
import { ExportDialog, viewOf, type DashboardView } from "@/components/ExportDialog";

// ── Verdicts: colour + icon + label, always together ────────────────────────
const STATUS_META: Record<VenueStatus, { color: string; icon: typeof CheckCircle2; label: string }> = {
  CLIENT: { color: "var(--viz-client)", icon: Handshake, label: "Tigapo client" },
  QUALIFY: { color: "var(--viz-qualify)", icon: CheckCircle2, label: "Qualify" },
  BORDERLINE: { color: "var(--viz-borderline)", icon: AlertTriangle, label: "Borderline" },
  DISQUALIFY: { color: "var(--viz-disqualify)", icon: XCircle, label: "Disqualify" },
  FAILED: { color: "var(--viz-unscored)", icon: CircleSlash, label: "Not scored" },
  PENDING: { color: "var(--viz-unscored)", icon: Loader2, label: "In progress" },
};

const fmt = (n: number) => n.toLocaleString("en-US");
const WEEK_MS = 7 * 86_400_000;

// ── Which venues the list shows ─────────────────────────────────────────────
type View = DashboardView;
type TileView = Exclude<View, "all">;
/** Verdicts plus the venues to check by hand (no website): kept apart, as in the export. */
const VIEW_META: Record<TileView, { color: string; icon: typeof CheckCircle2; label: string }> = {
  ...STATUS_META,
  TO_CHECK: { color: "rgb(139 92 246)", icon: SearchCheck, label: "To check" },
};
/** The tiles, in the order the team works them. */
const TILES: { view: TileView; hint: string }[] = [
  { view: "QUALIFY", hint: "To contact" },
  { view: "TO_CHECK", hint: "No website, check by hand" },
  { view: "BORDERLINE", hint: "To look at" },
  { view: "CLIENT", hint: "Already with Tigapo" },
  { view: "DISQUALIFY", hint: "Left out" },
];
const inView = (v: OverviewVenue, view: View) => view === "all" || viewOf(v) === view;
const viewLabel = (view: View) => (view === "all" ? "All venues" : VIEW_META[view].label);

function Tile({ status, hint, count, fresh, active, onClick }: {
  status: TileView; hint: string; count: number; fresh: number; active: boolean; onClick: () => void;
}) {
  const meta = VIEW_META[status];
  const Icon = meta.icon;
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={`relative overflow-hidden text-left rounded-xl border bg-card p-4 transition-all hover:-translate-y-0.5 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 ring-ring ${active ? "shadow-md" : ""}`}
      style={active ? { borderColor: meta.color, boxShadow: `0 0 0 1px ${meta.color}` } : undefined}
    >
      <span className="absolute inset-x-0 top-0 h-1" style={{ background: meta.color, opacity: active ? 1 : 0.5 }} />
      <div className="flex items-center gap-2 text-sm font-medium">
        <Icon className="h-4 w-4" style={{ color: meta.color }} />
        {meta.label}
      </div>
      <p className="mt-2 text-3xl font-semibold leading-none tabular-nums">{fmt(count)}</p>
      <p className="mt-2 text-xs text-muted-foreground">
        {hint}
        {fresh > 0 && <span className="ml-1.5 font-medium" style={{ color: meta.color }}>+{fmt(fresh)} this week</span>}
      </p>
    </button>
  );
}

function StatusBadge({ status }: { status: VenueStatus }) {
  const meta = STATUS_META[status];
  const Icon = meta.icon;
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap"
      style={{ borderColor: `color-mix(in srgb, ${meta.color} 40%, transparent)`, background: `color-mix(in srgb, ${meta.color} 12%, transparent)` }}
    >
      <Icon className={`h-3 w-3 ${status === "PENDING" ? "animate-spin" : ""}`} style={{ color: meta.color }} />
      {meta.label}
    </span>
  );
}

/** The score in a ring of the verdict's colour, filled to the score: readable at a glance down the list. */
function ScoreRing({ score, status }: { score: number | null; status: VenueStatus }) {
  const color = STATUS_META[status].color;
  const pct = score ?? 0;
  return (
    <div
      className="relative h-11 w-11 shrink-0 rounded-full grid place-items-center"
      style={{ background: `conic-gradient(${color} ${pct}%, color-mix(in srgb, ${color} 14%, transparent) 0)` }}
      aria-label={score === null ? "Not scored" : `Score ${score}`}
    >
      <span className="h-8 w-8 rounded-full bg-card grid place-items-center text-sm font-semibold tabular-nums">
        {score ?? "–"}
      </span>
    </div>
  );
}

function ago(iso: string | null): string {
  if (!iso) return "";
  const days = Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function Chip({ children, tone }: { children: ReactNode; tone?: "violet" | "blue" }) {
  const cls = tone === "violet"
    ? "border-violet-300 bg-violet-50 text-violet-800 dark:border-violet-800 dark:bg-violet-950 dark:text-violet-200"
    : tone === "blue"
      ? "border-sky-300 bg-sky-50 text-sky-800 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-200"
      : "border-border bg-muted/60 text-muted-foreground";
  return <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${cls}`}>{children}</span>;
}

/** One venue: what it is at a glance; the next step and the address on click. */
function VenueRow({ v, showStatus, open, onToggle }: { v: OverviewVenue; showStatus: boolean; open: boolean; onToggle: () => void }) {
  const toCheck = v.toCheck && v.status !== "CLIENT";
  const detail = v.status === "FAILED" ? v.error : v.recommendedAction;
  const site = v.url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
  return (
    <li className={`transition-colors ${open ? "bg-muted/40" : "hover:bg-muted/30"}`}>
      <div className="flex items-center gap-3 py-3 px-2 cursor-pointer" onClick={onToggle}>
        <ScoreRing score={v.score} status={v.status} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-medium truncate">{v.name}</span>
            {showStatus && <StatusBadge status={v.status} />}
          </div>
          <p className="text-xs text-muted-foreground truncate">
            {[v.venueType, v.country].filter(Boolean).join(" · ")}
          </p>
          {(toCheck || v.chain || v.tigapoOperator || (v.features?.length ?? 0) > 0) && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {toCheck && <Chip tone="violet">To check · no website</Chip>}
              {v.tigapoOperator && <Chip tone="blue">Tigapo · {v.tigapoOperator}</Chip>}
              {v.chain && <Chip>Chain · {v.chain}</Chip>}
              {v.features?.map((f) => <Chip key={f}>{f}</Chip>)}
            </div>
          )}
        </div>
        <div className="hidden sm:flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
          {v.phone && (
            <a href={`tel:${v.phone.replace(/\s/g, "")}`} title={v.phone} className="h-8 w-8 grid place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-primary">
              <Phone className="h-4 w-4" />
            </a>
          )}
          {v.url && (
            <a href={v.url} target="_blank" rel="noreferrer" title={site} className="h-8 w-8 grid place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-primary">
              <Globe className="h-4 w-4" />
            </a>
          )}
        </div>
        <span className="hidden md:block w-20 text-right text-xs text-muted-foreground">{ago(v.lastAt)}</span>
        <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} />
      </div>
      {open && (
        <div className="pl-[4.25rem] pr-4 pb-4 grid gap-3 sm:grid-cols-[1fr_auto] text-sm">
          <div className="space-y-2">
            {detail && (
              <div>
                <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{v.status === "FAILED" ? "Why not scored" : "Next step"}</p>
                <p className="mt-0.5 leading-relaxed">{detail}</p>
              </div>
            )}
            {toCheck && <p className="text-xs text-violet-700 dark:text-violet-300">No website: the AI could not confirm what it is. Check by phone or on Google Maps (photos, reviews).</p>}
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
              {v.address && <span>{v.address}</span>}
              {v.phone && <span>{v.phone}</span>}
              {v.url && <a href={v.url} target="_blank" rel="noreferrer" className="text-primary hover:underline">{site}</a>}
              {v.machines && <span>Machines: {v.machines}</span>}
              {v.payment && <span>Payment: {v.payment}</span>}
            </div>
          </div>
          <Link href={`/qualify?batch=${v.batchId}`} className="self-start inline-flex items-center gap-1 text-xs text-primary hover:underline whitespace-nowrap">
            Full qualification <ExternalLink className="h-3.5 w-3.5" />
          </Link>
        </div>
      )}
    </li>
  );
}

// ── Filters ──────────────────────────────────────────────────────────────────
function FilterSelect({ label, all, value, options, onChange }: { label: string; all: string; value: string; options: { value: string; n: number }[]; onChange: (v: string) => void }) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={`h-8 rounded-md border bg-card px-2 text-sm focus:outline-none focus:ring-2 ring-ring ${value !== "all" ? "border-primary text-foreground" : "text-muted-foreground"}`}
    >
      <option value="all">{all}</option>
      {options.map((o) => <option key={o.value} value={o.value}>{o.value} ({fmt(o.n)})</option>)}
    </select>
  );
}

function optionsOf(venues: OverviewVenue[], key: (v: OverviewVenue) => string) {
  const m = new Map<string, number>();
  for (const v of venues) m.set(key(v), (m.get(key(v)) ?? 0) + 1);
  return [...m.entries()].map(([value, n]) => ({ value, n })).sort((a, b) => b.n - a.n);
}

// ── Venue list ───────────────────────────────────────────────────────────────
const matches = (q: string) => (v: OverviewVenue) =>
  !q || `${v.name} ${v.address ?? ""} ${v.url}`.toLowerCase().includes(q);

function VenueTable({ venues, view, setView, selection }: {
  venues: OverviewVenue[]; view: View; setView: (v: View) => void;
  /** What the filters select ("Lyon, France"), to name the export. */
  selection: string;
}) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(25);
  const [exportOpen, setExportOpen] = useState(false);
  useEffect(() => setLimit(25), [view, query, venues]);
  const notScored = useMemo(() => venues.filter((v) => v.status === "FAILED").length, [venues]);
  const q = query.trim().toLowerCase();
  const matchesQuery = useMemo(() => matches(q), [q]);
  const rows = useMemo(() => venues
    .filter((v) => inView(v, view))
    .filter(matchesQuery)
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || (b.lastAt ?? "").localeCompare(a.lastAt ?? "")),
  [venues, view, matchesQuery]);
  // One verdict at a time: its badge would repeat on every row.
  const showStatus = view === "all";
  const [open, setOpen] = useState<string | null>(null);

  return (
    <Card className="p-5" id="venues">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-semibold mr-auto">
          {viewLabel(view)} <span className="text-muted-foreground font-normal tabular-nums">{fmt(rows.length)}</span>
        </h2>
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search a venue" className="h-8 w-44 pl-8 text-sm" />
        </div>
        <Button size="sm" onClick={() => setExportOpen(true)} disabled={venues.length === 0}>
          <Download className="h-3.5 w-3.5" /> Export Excel
        </Button>
        <ExportDialog
          open={exportOpen} onOpenChange={setExportOpen} venues={venues} selection={selection}
          view={view} query={query} matchesQuery={matchesQuery}
        />
      </div>
      <div className="mt-2 flex gap-3 text-xs text-muted-foreground">
        <button className={`hover:text-foreground ${view === "all" ? "text-foreground font-medium" : ""}`} onClick={() => setView("all")}>
          All {fmt(venues.length)}
        </button>
        {notScored > 0 && (
          <button className={`hover:text-foreground ${view === "FAILED" ? "text-foreground font-medium" : ""}`} onClick={() => setView("FAILED")}>
            Not scored {fmt(notScored)}
          </button>
        )}
      </div>

      <ul className="mt-3 divide-y">
        {rows.slice(0, limit).map((v) => {
          const id = `${v.batchId}-${v.leadId}`;
          return (
            <VenueRow key={id} v={v} showStatus={showStatus} open={open === id} onToggle={() => setOpen(open === id ? null : id)} />
          );
        })}
      </ul>
      {rows.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">No venue here.</p>}
      {rows.length > limit && (
        <div className="mt-3 text-center">
          <Button variant="outline" size="sm" onClick={() => setLimit(limit + 50)}>Show 50 more ({fmt(rows.length - limit)} left)</Button>
        </div>
      )}
    </Card>
  );
}

const byCountry = (v: OverviewVenue) => v.country;
const byCity = (v: OverviewVenue) => v.city ?? "Unknown";
const byIcp = (v: OverviewVenue) => v.icp;

// ── Page ─────────────────────────────────────────────────────────────────────
export default function Dashboard() {
  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ["qualify-overview"],
    queryFn: overviewApi.get,
    refetchInterval: 30_000,
  });
  // FEC's "Open in RECON" link says where to start: /dashboard?country=France&city=Paris&view=QUALIFY
  const [asked] = useState(() => new URLSearchParams(window.location.search));
  const [country, setCountry] = useState(asked.get("country") || "all");
  const [city, setCity] = useState(asked.get("city") || "all");
  const [icp, setIcp] = useState("all");
  const [view, setView] = useState<View>(() => {
    const v = (asked.get("view") || "").toUpperCase();
    return v === "ALL" ? "all" : TILES.some((t) => t.view === v) ? (v as TileView) : "QUALIFY";
  });

  const all = data?.venues ?? [];
  // A country or town written another way ("france") takes RECON's own spelling; one RECON has no venue of
  // is dropped, and the page says so, rather than showing an empty list.
  const [notFound, setNotFound] = useState("");
  useEffect(() => {
    if (!data) return;
    const fit = (want: string, have: string[]) => have.find((x) => x.toLowerCase() === want.toLowerCase());
    const miss: string[] = [];
    let c = country;
    if (c !== "all") { const f = fit(c, all.map(byCountry)); if (f) { if (f !== c) setCountry(f); c = f; } else { miss.push(c); setCountry("all"); setCity("all"); c = "all"; } }
    if (city !== "all" && c !== "all") { const f = fit(city, all.filter((v) => v.country === c).map(byCity)); if (f) { if (f !== city) setCity(f); } else { miss.push(city); setCity("all"); } }
    if (miss.length) setNotFound(miss.join(", "));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data ? 1 : 0]);
  const venues = useMemo(
    () => all.filter((v) => (country === "all" || v.country === country)
      && (city === "all" || byCity(v) === city) && (icp === "all" || v.icp === icp)),
    [all, country, city, icp],
  );
  // The towns of the country picked (a town name alone can exist in two countries).
  const cities = useMemo(() => optionsOf(all.filter((v) => country === "all" || v.country === country), byCity), [all, country]);
  const selection = [city !== "all" && city, country !== "all" && country, icp !== "all" && icp].filter(Boolean).join(", ") || "All venues";
  const tiles = useMemo(() => {
    const weekAgo = Date.now() - WEEK_MS;
    return TILES.map((t) => {
      const of = venues.filter((v) => viewOf(v) === t.view);
      const fresh = of.filter((v) => v.lastAt && Date.parse(v.lastAt) >= weekAgo).length;
      return { ...t, count: of.length, fresh };
    });
  }, [venues]);

  const filtered = country !== "all" || city !== "all" || icp !== "all";
  const filters = (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm text-muted-foreground mr-1">Show</span>
      <FilterSelect label="Country" all="All countries" value={country} options={optionsOf(all, byCountry)} onChange={(c) => { setCountry(c); setCity("all"); }} />
      <FilterSelect label="City" all="All cities" value={city} options={cities} onChange={setCity} />
      <FilterSelect label="Profile" all="All profiles" value={icp} options={optionsOf(all, byIcp)} onChange={setIcp} />
      {filtered && (
        <button className="inline-flex items-center gap-1 text-xs text-primary hover:underline" onClick={() => { setCountry("all"); setCity("all"); setIcp("all"); }}>
          <X className="h-3 w-3" /> Clear filters
        </button>
      )}
    </div>
  );

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      <PageHeader
        icon={LayoutDashboard}
        title="Dashboard"
        description="Every venue we qualified, best first."
        actions={
          <div className="flex items-center gap-3">
            {data && (
              <span className="text-xs text-muted-foreground">
                Updated {new Date(data.generatedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}
              </span>
            )}
            <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching}>
              <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} /> Refresh
            </Button>
          </div>
        }
      />

      {notFound && (
        <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
          <span>RECON has no qualified venue in {notFound} yet: every venue is shown.</span>
          <button className="ml-auto text-xs text-primary hover:underline" onClick={() => setNotFound("")}>OK</button>
        </div>
      )}

      {isLoading && (
        <Card className="p-10 flex items-center justify-center gap-2 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Counting every venue…</Card>
      )}
      {error && !data && (
        <Card className="p-6 text-sm">
          <p className="font-medium">The dashboard could not load.</p>
          <p className="text-muted-foreground mt-1">{error instanceof Error ? error.message : String(error)}</p>
          <Button size="sm" variant="outline" className="mt-3" onClick={() => refetch()}>Try again</Button>
        </Card>
      )}

      {data && all.length === 0 && (
        <Card className="p-10 text-center">
          <Sparkles className="h-6 w-6 mx-auto text-primary" />
          <p className="mt-2 font-medium">Nothing qualified yet</p>
          <p className="text-sm text-muted-foreground mt-1">Qualify the places of a search: they show up here.</p>
          <Link href="/qualify"><Button size="sm" className="mt-4">Lead Qualifier <ArrowRight className="h-3.5 w-3.5" /></Button></Link>
        </Card>
      )}

      {data && all.length > 0 && (
        <>
          {filters}
          <div className="grid gap-3 grid-cols-2 sm:grid-cols-3 lg:grid-cols-5">
            {tiles.map((t) => (
              <Tile key={t.view} status={t.view} hint={t.hint} count={t.count} fresh={t.fresh} active={view === t.view} onClick={() => setView(t.view)} />
            ))}
          </div>
          <VenueTable venues={venues} view={view} setView={setView} selection={selection} />
        </>
      )}
    </div>
  );
}
