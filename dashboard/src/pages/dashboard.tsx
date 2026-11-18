import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  LayoutDashboard, Download, CheckCircle2, AlertTriangle, XCircle, Handshake, CircleSlash, Loader2,
  ExternalLink, Search, Sparkles, ArrowRight, RefreshCw, Coins, Phone, Globe,
} from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { overviewApi, type OverviewVenue, type QualifyOverview, type VenueStatus } from "@/lib/qualifyApi";
import { exportVenuesXlsx, STATUS_LABEL } from "@/lib/exportVenues";
import { useToast } from "@/hooks/use-toast";

// ── Verdicts: colour + icon + label, always together ────────────────────────
type Scored = "CLIENT" | "QUALIFY" | "BORDERLINE" | "DISQUALIFY";
const SCORED: Scored[] = ["CLIENT", "QUALIFY", "BORDERLINE", "DISQUALIFY"];
const STATUS_META: Record<VenueStatus, { color: string; icon: typeof CheckCircle2; label: string }> = {
  CLIENT: { color: "var(--viz-client)", icon: Handshake, label: "Already client" },
  QUALIFY: { color: "var(--viz-qualify)", icon: CheckCircle2, label: "Qualify" },
  BORDERLINE: { color: "var(--viz-borderline)", icon: AlertTriangle, label: "Borderline" },
  DISQUALIFY: { color: "var(--viz-disqualify)", icon: XCircle, label: "Disqualify" },
  FAILED: { color: "var(--viz-unscored)", icon: CircleSlash, label: "Not scored" },
  PENDING: { color: "var(--viz-unscored)", icon: Loader2, label: "In progress" },
};

const fmt = (n: number) => n.toLocaleString("en-US");
const pct = (n: number, total: number) => (total ? Math.round((n / total) * 100) : 0);
const usd = (n: number) => (n < 1 ? `$${n.toFixed(2)}` : `$${n.toLocaleString("en-US", { maximumFractionDigits: 0 })}`);

function countByStatus(venues: OverviewVenue[]): Record<VenueStatus, number> {
  const c: Record<VenueStatus, number> = { CLIENT: 0, QUALIFY: 0, BORDERLINE: 0, DISQUALIFY: 0, FAILED: 0, PENDING: 0 };
  for (const v of venues) c[v.status]++;
  return c;
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

/** A column with only its data end rounded (4px), square on the baseline. */
function columnPath(x: number, y: number, w: number, h: number, round: boolean): string {
  if (h <= 0) return "";
  const r = round ? Math.min(4, w / 2, h) : 0;
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

interface Tip { x: number; y: number; content: React.ReactNode }

function Tooltip({ tip }: { tip: Tip | null }) {
  if (!tip) return null;
  return (
    <div
      className="pointer-events-none absolute z-20 rounded-lg border bg-popover px-3 py-2 text-xs shadow-lg"
      style={{ left: tip.x, top: tip.y, transform: "translate(-50%, calc(-100% - 10px))" }}
    >
      {tip.content}
    </div>
  );
}

function Swatch({ status }: { status: VenueStatus }) {
  return <span className="inline-block h-2.5 w-2.5 rounded-sm shrink-0" style={{ background: STATUS_META[status].color }} />;
}

function TipRows({ rows, title }: { title: string; rows: { status: VenueStatus; n: number }[] }) {
  const total = rows.reduce((s, r) => s + r.n, 0);
  return (
    <div className="space-y-1 min-w-36">
      <p className="font-semibold">{title}</p>
      {rows.map((r) => (
        <div key={r.status} className="flex items-center gap-2">
          <Swatch status={r.status} />
          <span className="text-muted-foreground flex-1">{STATUS_META[r.status].label}</span>
          <span className="tabular-nums font-medium">{fmt(r.n)}</span>
        </div>
      ))}
      <div className="flex justify-between border-t pt-1 text-muted-foreground"><span>Total</span><span className="tabular-nums">{fmt(total)}</span></div>
    </div>
  );
}

function Legend({ statuses }: { statuses: VenueStatus[] }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {statuses.map((s) => {
        const Icon = STATUS_META[s].icon;
        return (
          <span key={s} className="inline-flex items-center gap-1.5">
            <Swatch status={s} />
            <Icon className="h-3 w-3" />
            {STATUS_META[s].label}
          </span>
        );
      })}
    </div>
  );
}

// ── Split of the scored venues: one tall segmented bar ──────────────────────
function SplitBar({ counts }: { counts: Record<VenueStatus, number> }) {
  const total = SCORED.reduce((s, k) => s + counts[k], 0);
  const [tip, setTip] = useState<Tip | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  if (!total) return null;
  return (
    <div ref={boxRef} className="relative space-y-2.5">
      <div
        className="flex h-7 w-full gap-[2px]"
        role="img"
        aria-label={SCORED.map((s) => `${STATUS_META[s].label}: ${counts[s]} (${pct(counts[s], total)}%)`).join(", ")}
      >
        {SCORED.filter((s) => counts[s] > 0).map((s) => {
          const share = counts[s] / total;
          return (
            <div
              key={s}
              tabIndex={0}
              className="h-full rounded-[4px] flex items-center px-2 outline-none focus-visible:ring-2 ring-ring"
              style={{ width: `${share * 100}%`, background: STATUS_META[s].color, minWidth: 3 }}
              onMouseMove={(e) => {
                const box = boxRef.current!.getBoundingClientRect();
                setTip({ x: e.clientX - box.left, y: e.clientY - box.top, content: (
                  <div><p className="font-semibold">{STATUS_META[s].label}</p><p className="tabular-nums">{fmt(counts[s])} venues · {pct(counts[s], total)}%</p></div>
                ) });
              }}
              onMouseLeave={() => setTip(null)}
            >
              {share >= 0.08 && (
                <span className={`text-[11px] font-semibold tabular-nums ${s === "BORDERLINE" ? "text-neutral-900" : "text-white"}`}>
                  {pct(counts[s], total)}%
                </span>
              )}
            </div>
          );
        })}
      </div>
      <Legend statuses={SCORED.filter((s) => counts[s] > 0)} />
      <Tooltip tip={tip} />
    </div>
  );
}

// ── Stat tile ────────────────────────────────────────────────────────────────
function StatTile({
  status, value, total, active, onClick, hint,
}: { status: VenueStatus; value: number; total: number; active: boolean; onClick: () => void; hint?: string }) {
  const meta = STATUS_META[status];
  const Icon = meta.icon;
  return (
    <button
      onClick={onClick}
      className={`text-left rounded-xl border bg-card p-4 transition-all hover:-translate-y-0.5 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 ring-ring ${active ? "ring-2" : ""}`}
    >
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="flex h-6 w-6 items-center justify-center rounded-md" style={{ background: `color-mix(in srgb, ${meta.color} 16%, transparent)` }}>
          <Icon className="h-3.5 w-3.5" style={{ color: meta.color }} />
        </span>
        {meta.label}
      </div>
      <p className="mt-2 text-2xl font-semibold leading-none">{fmt(value)}</p>
      <p className="mt-1.5 text-xs text-muted-foreground">{hint ?? (total ? `${pct(value, total)}% of scored venues` : " ")}</p>
    </button>
  );
}

// ── New venues qualified per week: stacked columns ──────────────────────────
function mondayOf(date: Date): Date {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d;
}

function WeeklyChart({ venues }: { venues: OverviewVenue[] }) {
  const WEEKS = 12;
  const weeks = useMemo(() => {
    const start = mondayOf(new Date());
    start.setUTCDate(start.getUTCDate() - 7 * (WEEKS - 1));
    const list = Array.from({ length: WEEKS }, (_, i) => {
      const d = new Date(start);
      d.setUTCDate(d.getUTCDate() + 7 * i);
      return { key: d.toISOString().slice(0, 10), date: d, counts: { CLIENT: 0, QUALIFY: 0, BORDERLINE: 0, DISQUALIFY: 0 } as Record<Scored, number> };
    });
    const index = new Map(list.map((w, i) => [w.key, i]));
    for (const v of venues) {
      if (!v.firstAt || !SCORED.includes(v.status as Scored)) continue;
      const i = index.get(mondayOf(new Date(v.firstAt)).toISOString().slice(0, 10));
      if (i !== undefined) list[i]!.counts[v.status as Scored]++;
    }
    return list;
  }, [venues]);

  const [ref, width] = useWidth<HTMLDivElement>();
  const [tip, setTip] = useState<Tip | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const H = 200, top = 12, bottom = 22, left = 36;
  const totals = weeks.map((w) => SCORED.reduce((s, k) => s + w.counts[k], 0));
  const max = Math.max(1, ...totals);
  const step = niceStep(max);
  const yMax = Math.ceil(max / step) * step;
  const plotW = Math.max(0, width - left);
  const band = plotW / WEEKS;
  const barW = Math.min(24, band * 0.6);
  const y = (n: number) => top + (H - top - bottom) * (1 - n / yMax);
  const thisWeek = totals[WEEKS - 1] ?? 0;
  const lastWeek = totals[WEEKS - 2] ?? 0;

  return (
    <Card className="p-5">
      <div className="flex items-start justify-between gap-3 mb-3">
        <div>
          <h2 className="font-semibold">New venues qualified per week</h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            First qualification of each venue · this week <span className="text-foreground font-medium tabular-nums">{fmt(thisWeek)}</span>
            {" "}vs <span className="tabular-nums">{fmt(lastWeek)}</span> last week
          </p>
        </div>
      </div>
      <div ref={ref} className="relative" style={{ height: H }}>
        {width > 0 && (
          <svg width={width} height={H} role="img" aria-label="Venues qualified per week">
            {Array.from({ length: Math.round(yMax / step) + 1 }, (_, i) => i * step).map((t) => (
              <g key={t}>
                <line x1={left} x2={width} y1={y(t)} y2={y(t)} stroke="var(--viz-grid)" strokeWidth={1} />
                <text x={left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-[10px] tabular-nums">{compact(t)}</text>
              </g>
            ))}
            {weeks.map((w, i) => {
              const x = left + band * i + (band - barW) / 2;
              let acc = 0;
              const parts = SCORED.filter((k) => w.counts[k] > 0);
              return (
                <g key={w.key} opacity={hover === null || hover === i ? 1 : 0.45}>
                  {parts.map((k, j) => {
                    const y0 = y(acc), y1 = y(acc + w.counts[k]);
                    acc += w.counts[k];
                    const gap = j < parts.length - 1 ? 2 : 0;
                    return <path key={k} d={columnPath(x, y1 + gap, barW, y0 - y1 - gap, j === parts.length - 1)} fill={STATUS_META[k].color} />;
                  })}
                  {(i % 2 === WEEKS % 2 || band > 46) && (
                    <text x={left + band * i + band / 2} y={H - 6} textAnchor="middle" className="fill-muted-foreground text-[10px]">
                      {w.date.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}
                    </text>
                  )}
                  <rect
                    x={left + band * i} y={top} width={band} height={H - top - bottom} fill="transparent"
                    onMouseMove={(e) => {
                      const box = ref.current!.getBoundingClientRect();
                      setHover(i);
                      setTip({ x: e.clientX - box.left, y: e.clientY - box.top, content: (
                        <TipRows
                          title={`Week of ${w.date.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}`}
                          rows={SCORED.map((k) => ({ status: k, n: w.counts[k] }))}
                        />
                      ) });
                    }}
                    onMouseLeave={() => { setHover(null); setTip(null); }}
                  />
                </g>
              );
            })}
          </svg>
        )}
        <Tooltip tip={tip} />
      </div>
      <div className="mt-3"><Legend statuses={SCORED} /></div>
    </Card>
  );
}

function niceStep(max: number): number {
  const raw = max / 4;
  const pow = 10 ** Math.floor(Math.log10(raw || 1));
  const n = raw / pow;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * pow;
}

function compact(n: number): string {
  return n >= 10_000 ? `${Math.round(n / 1000)}K` : fmt(n);
}

// ── Score distribution: one series, one hue ─────────────────────────────────
function ScoreChart({ venues }: { venues: OverviewVenue[] }) {
  const buckets = useMemo(() => {
    const b = Array.from({ length: 10 }, (_, i) => ({ from: i * 10, n: 0 }));
    for (const v of venues) if (v.score !== null && v.status !== "FAILED") b[Math.min(9, Math.floor(v.score / 10))]!.n++;
    return b;
  }, [venues]);
  const [ref, width] = useWidth<HTMLDivElement>();
  const [tip, setTip] = useState<Tip | null>(null);
  const H = 200, top = 18, bottom = 22, left = 8;
  const max = Math.max(1, ...buckets.map((b) => b.n));
  const band = Math.max(0, width - left) / 10;
  const barW = Math.min(24, band * 0.62);
  const y = (n: number) => top + (H - top - bottom) * (1 - n / max);
  const scored = buckets.reduce((s, b) => s + b.n, 0);
  const strong = buckets.filter((b) => b.from >= 70).reduce((s, b) => s + b.n, 0);

  return (
    <Card className="p-5">
      <h2 className="font-semibold">Score distribution</h2>
      <p className="text-xs text-muted-foreground mt-0.5 mb-3">
        <span className="text-foreground font-medium tabular-nums">{fmt(strong)}</span> venues score 70 or more ({pct(strong, scored)}%)
      </p>
      <div ref={ref} className="relative" style={{ height: H }}>
        {width > 0 && (
          <svg width={width} height={H} role="img" aria-label="Number of venues per score band">
            <line x1={left} x2={width} y1={y(0)} y2={y(0)} stroke="var(--viz-grid)" strokeWidth={1} />
            {buckets.map((b, i) => {
              const x = left + band * i + (band - barW) / 2;
              return (
                <g key={b.from}>
                  <path d={columnPath(x, y(b.n), barW, y(0) - y(b.n), true)} fill="var(--viz-seq)" opacity={b.from >= 70 ? 1 : b.from >= 40 ? 0.7 : 0.45} />
                  {b.n > 0 && band > 26 && (
                    <text x={x + barW / 2} y={y(b.n) - 5} textAnchor="middle" className="fill-muted-foreground text-[10px] tabular-nums">{compact(b.n)}</text>
                  )}
                  <text x={left + band * i + band / 2} y={H - 6} textAnchor="middle" className="fill-muted-foreground text-[10px] tabular-nums">{b.from}</text>
                  <rect
                    x={left + band * i} y={top} width={band} height={H - top - bottom} fill="transparent"
                    onMouseMove={(e) => {
                      const box = ref.current!.getBoundingClientRect();
                      setTip({ x: e.clientX - box.left, y: e.clientY - box.top, content: (
                        <div><p className="font-semibold">Score {b.from}–{b.from === 90 ? 100 : b.from + 9}</p><p className="tabular-nums">{fmt(b.n)} venues · {pct(b.n, scored)}%</p></div>
                      ) });
                    }}
                    onMouseLeave={() => setTip(null)}
                  />
                </g>
              );
            })}
          </svg>
        )}
        <Tooltip tip={tip} />
      </div>
    </Card>
  );
}

// ── Breakdown rows (country, ICP): name, thin segmented bar, figures ────────
function Breakdown({
  title, subtitle, venues, groupBy, selected, onSelect, limit = 4, always = [],
}: {
  title: string; subtitle: string; venues: OverviewVenue[]; groupBy: (v: OverviewVenue) => string;
  selected: string; onSelect: (value: string) => void; limit?: number;
  /** Rows shown even with no venue (the current ICPs). */
  always?: string[];
}) {
  const rows = useMemo(() => {
    const m = new Map<string, Record<VenueStatus, number>>();
    for (const v of venues) {
      const k = groupBy(v);
      const c = m.get(k) ?? { CLIENT: 0, QUALIFY: 0, BORDERLINE: 0, DISQUALIFY: 0, FAILED: 0, PENDING: 0 };
      c[v.status]++;
      m.set(k, c);
    }
    for (const k of always) if (!m.has(k)) m.set(k, { CLIENT: 0, QUALIFY: 0, BORDERLINE: 0, DISQUALIFY: 0, FAILED: 0, PENDING: 0 });
    return [...m.entries()]
      .map(([name, c]) => ({ name, c, scored: SCORED.reduce((s, k) => s + c[k], 0) }))
      .filter((r) => r.scored > 0 || always.includes(r.name))
      .sort((a, b) => b.scored - a.scored);
  }, [venues, groupBy, always]);
  const [showAll, setShowAll] = useState(false);
  const [tip, setTip] = useState<Tip | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const shown = showAll ? rows : rows.slice(0, limit);

  return (
    <Card className="p-5">
      <h2 className="font-semibold">{title}</h2>
      <p className="text-xs text-muted-foreground mt-0.5 mb-4">{subtitle}</p>
      <div ref={boxRef} className="relative space-y-3">
        {shown.map((r) => (
          <button
            key={r.name}
            onClick={() => onSelect(selected === r.name ? "all" : r.name)}
            className={`group w-full text-left rounded-lg -mx-2 px-2 py-1.5 transition-colors hover:bg-muted ${selected === r.name ? "bg-muted" : ""}`}
            onMouseMove={(e) => {
              const box = boxRef.current!.getBoundingClientRect();
              setTip({ x: e.clientX - box.left, y: e.clientY - box.top, content: <TipRows title={r.name} rows={SCORED.map((k) => ({ status: k, n: r.c[k] }))} /> });
            }}
            onMouseLeave={() => setTip(null)}
          >
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="truncate font-medium">{r.name}</span>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                <span className="text-foreground font-medium">{fmt(r.c.QUALIFY + r.c.CLIENT)}</span> fits · {fmt(r.scored)}
              </span>
            </div>
            <div className="mt-1.5 flex h-2 w-full gap-[2px] rounded-full" style={r.scored ? undefined : { background: "var(--viz-unscored)", opacity: 0.4 }}>
              {SCORED.filter((k) => r.c[k] > 0).map((k) => (
                <div key={k} className="h-full rounded-full" style={{ width: `${(r.c[k] / r.scored) * 100}%`, background: STATUS_META[k].color, minWidth: 2 }} />
              ))}
            </div>
          </button>
        ))}
        <Tooltip tip={tip} />
      </div>
      {rows.length > limit && (
        <button onClick={() => setShowAll(!showAll)} className="mt-3 text-xs text-primary hover:underline">
          {showAll ? "Show fewer" : `Show all ${rows.length}`}
        </button>
      )}
    </Card>
  );
}

// ── AI cost ───────────────────────────────────────────
function AiCard({ overview, venues }: { overview: QualifyOverview; venues: OverviewVenue[] }) {
  const month = new Date().toISOString().slice(0, 7);
  const thisMonth = overview.cost.months.find((m) => m.month === month);
  const scoredAll = overview.venues.filter((v) => v.lastAt).length;
  const perVenue = scoredAll ? overview.cost.total.estimatedCostUsd / scoredAll : 0;
  return (
    <Card className="p-5">
      <h2 className="font-semibold flex items-center gap-2"><Coins className="h-4 w-4 text-primary" /> AI usage</h2>
      <p className="text-xs text-muted-foreground mt-0.5">Estimates; the Claude Console has the bill</p>
      <div className="mt-4 grid grid-cols-2 gap-4">
        <div>
          <p className="text-xs text-muted-foreground">This month</p>
          <p className="text-xl font-semibold">{usd(thisMonth?.estimatedCostUsd ?? 0)}</p>
          <p className="text-[11px] text-muted-foreground">{fmt(thisMonth?.leadsWithAi ?? 0)} leads scored</p>
        </div>
        <div>
          <p className="text-xs text-muted-foreground">Per venue</p>
          <p className="text-xl font-semibold">{perVenue ? `$${perVenue.toFixed(3)}` : "—"}</p>
          <p className="text-[11px] text-muted-foreground">{usd(overview.cost.total.estimatedCostUsd)} in total</p>
        </div>
      </div>
    </Card>
  );
}

// ── Venue list ───────────────────────────────────────────────────────────────
type Tab = "fits" | VenueStatus | "all";
const TABS: { key: Tab; label: string }[] = [
  { key: "fits", label: "Good fits" },
  { key: "BORDERLINE", label: "Borderline" },
  { key: "CLIENT", label: "Already client" },
  { key: "DISQUALIFY", label: "Disqualify" },
  { key: "FAILED", label: "Not scored" },
  { key: "all", label: "All" },
];

function inTab(v: OverviewVenue, tab: Tab): boolean {
  if (tab === "all") return true;
  if (tab === "fits") return v.status === "QUALIFY";
  return v.status === tab;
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

function VenueTable({ venues, tab, setTab }: { venues: OverviewVenue[]; tab: Tab; setTab: (t: Tab) => void }) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(25);
  const { toast } = useToast();
  useEffect(() => setLimit(25), [tab, query, venues]);
  const counts = useMemo(() => {
    const c = new Map<Tab, number>();
    for (const t of TABS) c.set(t.key, venues.filter((v) => inTab(v, t.key)).length);
    return c;
  }, [venues]);
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return venues
      .filter((v) => inTab(v, tab))
      .filter((v) => !q || `${v.name} ${v.address ?? ""} ${v.url}`.toLowerCase().includes(q))
      .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || (b.lastAt ?? "").localeCompare(a.lastAt ?? ""));
  }, [venues, tab, query]);
  const [exporting, setExporting] = useState(false);
  const download = async () => {
    setExporting(true);
    try {
      await exportVenuesXlsx(rows, TABS.find((t) => t.key === tab)!.label);
    } catch (err) {
      toast({ title: "Download failed", description: err instanceof Error ? err.message : String(err), variant: "destructive" });
    } finally {
      setExporting(false);
    }
  };

  return (
    <Card className="p-5" id="venues">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-semibold">Venues</h2>
          <p className="text-xs text-muted-foreground mt-0.5">One row per venue, best score first. The download keeps the tab, filters and search.</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search a venue" className="h-8 w-48 pl-8 text-sm" />
          </div>
          <Button size="sm" onClick={download} disabled={exporting || rows.length === 0}>
            {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            Excel ({fmt(rows.length)})
          </Button>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap gap-1 border-b">
        {TABS.filter((t) => t.key === "fits" || t.key === "all" || (counts.get(t.key) ?? 0) > 0).map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm transition-colors ${tab === t.key ? "border-primary text-foreground font-medium" : "border-transparent text-muted-foreground hover:text-foreground"}`}
          >
            {t.label} <span className="text-xs text-muted-foreground tabular-nums">{fmt(counts.get(t.key) ?? 0)}</span>
          </button>
        ))}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-muted-foreground">
              <th className="py-2.5 pr-3 font-medium">Venue</th>
              <th className="py-2.5 pr-3 font-medium text-right">Score</th>
              <th className="py-2.5 pr-3 font-medium">Status</th>
              <th className="py-2.5 pr-3 font-medium">{tab === "FAILED" ? "Why" : "Next step"}</th>
              <th className="py-2.5 pr-3 font-medium">Contact</th>
              <th className="py-2.5 font-medium text-right">Qualified</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, limit).map((v) => (
              <tr key={`${v.batchId}-${v.leadId}`} className="border-t align-top hover:bg-muted/50">
                <td className="py-2.5 pr-3 max-w-[260px]">
                  <Link href={`/qualify?batch=${v.batchId}`} className="font-medium hover:text-primary hover:underline">{v.name}</Link>
                  <p className="text-xs text-muted-foreground truncate" title={v.address ?? ""}>{v.country}{v.address ? ` · ${v.address}` : ""}</p>
                  {v.tigapoOperator && <p className="text-[11px] text-muted-foreground">Tigapo: {v.tigapoOperator}</p>}
                </td>
                <td className="py-2.5 pr-3 text-right tabular-nums font-semibold">{v.score ?? "—"}</td>
                <td className="py-2.5 pr-3">
                  <StatusBadge status={v.status} />
                </td>
                <td className="py-2.5 pr-3 max-w-[380px] text-xs text-muted-foreground">
                  <p className="line-clamp-2" title={v.recommendedAction ?? v.error ?? ""}>{v.status === "FAILED" ? v.error : v.recommendedAction ?? "—"}</p>
                </td>
                <td className="py-2.5 pr-3 text-xs whitespace-nowrap">
                  {v.phone && <a href={`tel:${v.phone.replace(/\s/g, "")}`} className="flex items-center gap-1 hover:text-primary"><Phone className="h-3 w-3" />{v.phone}</a>}
                  {v.url && (
                    <a href={v.url} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-muted-foreground hover:text-primary max-w-[180px]">
                      <Globe className="h-3 w-3 shrink-0" /><span className="truncate">{v.url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}</span>
                    </a>
                  )}
                </td>
                <td className="py-2.5 text-right text-xs text-muted-foreground whitespace-nowrap">
                  {v.lastAt ? new Date(v.lastAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "—"}
                  <Link href={`/qualify?batch=${v.batchId}`} className="ml-2 inline-flex text-muted-foreground hover:text-primary" aria-label="Open the qualification">
                    <ExternalLink className="h-3.5 w-3.5" />
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">No venue here.</p>}
      </div>
      {rows.length > limit && (
        <div className="mt-3 text-center">
          <Button variant="outline" size="sm" onClick={() => setLimit(limit + 50)}>Show 50 more ({fmt(rows.length - limit)} left)</Button>
        </div>
      )}
    </Card>
  );
}

// ── Filters ──────────────────────────────────────────────────────────────────
function FilterSelect({ label, value, options, onChange }: { label: string; value: string; options: { value: string; n: number }[]; onChange: (v: string) => void }) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-8 rounded-md border bg-card px-2 text-sm focus:outline-none focus:ring-2 ring-ring"
      >
        <option value="all">All</option>
        {options.map((o) => <option key={o.value} value={o.value}>{o.value} ({fmt(o.n)})</option>)}
      </select>
    </label>
  );
}

function optionsOf(venues: OverviewVenue[], key: (v: OverviewVenue) => string) {
  const m = new Map<string, number>();
  for (const v of venues) m.set(key(v), (m.get(key(v)) ?? 0) + 1);
  return [...m.entries()].map(([value, n]) => ({ value, n })).sort((a, b) => b.n - a.n);
}

const byCountry = (v: OverviewVenue) => v.country;
const byIcp = (v: OverviewVenue) => v.icp;

// ── Page ─────────────────────────────────────────────────────────────────────
export default function Dashboard() {
  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ["qualify-overview"],
    queryFn: overviewApi.get,
    refetchInterval: 30_000,
  });
  const [country, setCountry] = useState("all");
  const [icp, setIcp] = useState("all");
  const [tab, setTab] = useState<Tab>("fits");

  const all = data?.venues ?? [];
  const venues = useMemo(
    () => all.filter((v) => (country === "all" || v.country === country) && (icp === "all" || v.icp === icp)),
    [all, country, icp],
  );
  const counts = useMemo(() => countByStatus(venues), [venues]);
  const scored = SCORED.reduce((s, k) => s + counts[k], 0);
  const pickTab = (t: Tab) => {
    setTab(t);
    document.getElementById("venues")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      <PageHeader
        icon={LayoutDashboard}
        title="Dashboard"
        description="Every venue qualified so far, counted once: a venue qualified again shows its latest result."
        actions={
          <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching}>
            <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} /> Refresh
          </Button>
        }
      />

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
          <p className="text-sm text-muted-foreground mt-1">Qualify the places of a search: the numbers show up here.</p>
          <Link href="/qualify"><Button size="sm" className="mt-4">Lead Qualifier <ArrowRight className="h-3.5 w-3.5" /></Button></Link>
        </Card>
      )}

      {data && all.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-4">
            <FilterSelect label="Country" value={country} options={optionsOf(all, byCountry)} onChange={setCountry} />
            <FilterSelect label="ICP" value={icp} options={optionsOf(all, byIcp)} onChange={setIcp} />
            {(country !== "all" || icp !== "all") && (
              <button className="text-xs text-primary hover:underline" onClick={() => { setCountry("all"); setIcp("all"); }}>Clear filters</button>
            )}
            <span className="ml-auto text-xs text-muted-foreground">
              Updated {new Date(data.generatedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}
            </span>
          </div>

          <Card className="p-6">
            <div className="grid gap-8 lg:grid-cols-[auto_1fr] lg:items-center">
              <div>
                <p className="text-sm text-muted-foreground flex items-center gap-1.5">
                  <CheckCircle2 className="h-4 w-4" style={{ color: "var(--viz-qualify)" }} /> Good fits to contact
                </p>
                <p className="text-6xl font-semibold tracking-tight mt-1">{fmt(counts.QUALIFY)}</p>
                <p className="text-sm text-muted-foreground mt-1">
                  out of <span className="text-foreground font-medium">{fmt(scored)}</span> venues scored
                  {counts.CLIENT > 0 && <> · {fmt(counts.CLIENT)} already client</>}
                </p>
              </div>
              <div className="min-w-0">
                <SplitBar counts={counts} />
              </div>
            </div>
          </Card>

          <div className="grid gap-3 grid-cols-2 lg:grid-cols-4">
            <StatTile status="QUALIFY" value={counts.QUALIFY} total={scored} active={tab === "fits"} onClick={() => pickTab("fits")} />
            <StatTile status="BORDERLINE" value={counts.BORDERLINE} total={scored} active={tab === "BORDERLINE"} onClick={() => pickTab("BORDERLINE")} />
            <StatTile status="DISQUALIFY" value={counts.DISQUALIFY} total={scored} active={tab === "DISQUALIFY"} onClick={() => pickTab("DISQUALIFY")} />
            <StatTile status="CLIENT" value={counts.CLIENT} total={scored} active={tab === "CLIENT"} onClick={() => pickTab("CLIENT")} hint="Active Tigapo locations" />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <WeeklyChart venues={venues} />
            <ScoreChart venues={venues} />
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <Breakdown title="By country" subtitle="Click a country to filter the page" venues={venues} groupBy={byCountry} selected={country} onSelect={setCountry} />
            <Breakdown title="By ICP" subtitle="The profile each venue was scored against" venues={venues} groupBy={byIcp} selected={icp} onSelect={setIcp} always={data.icps} />
            <div className="space-y-4">
              <AiCard overview={data} venues={venues} />
            </div>
          </div>

          <VenueTable venues={venues} tab={tab} setTab={setTab} />

          <p className="text-xs text-muted-foreground">
            {fmt(data.attempts)} results in {fmt(data.batches)} qualifications, {fmt(all.length)} different venues.
            {" "}{STATUS_LABEL.CLIENT}: an active Tigapo location with the same name, whatever the AI verdict.
          </p>
        </>
      )}
    </div>
  );
}
