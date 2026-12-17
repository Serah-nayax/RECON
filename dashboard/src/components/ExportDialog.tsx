import { useEffect, useMemo, useState } from "react";
import { Download, FileSpreadsheet, Loader2, Phone } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { overviewApi, type OverviewVenue, type VenueStatus } from "@/lib/qualifyApi";
import { exportVenuesXlsx } from "@/lib/exportVenues";
import { exportReportXlsx } from "@/lib/exportXlsx";
import { useToast } from "@/hooks/use-toast";

/** What a venue is for the export: its verdict, with the venues to check by hand apart. */
export type ExportGroup = "qualify" | "toCheck" | "borderline" | "disqualify" | "client" | "failed";

const GROUPS: { id: ExportGroup; label: string; hint: string; color: string }[] = [
  { id: "qualify", label: "Qualify", hint: "to contact", color: "var(--viz-qualify)" },
  { id: "toCheck", label: "To check", hint: "no website, check by hand", color: "rgb(139 92 246)" },
  { id: "borderline", label: "Borderline", hint: "to look at", color: "var(--viz-borderline)" },
  { id: "disqualify", label: "Disqualify", hint: "left out", color: "var(--viz-disqualify)" },
  { id: "client", label: "Tigapo clients", hint: "already with Tigapo", color: "var(--viz-client)" },
  { id: "failed", label: "Not scored", hint: "the AI could not score them", color: "var(--viz-unscored)" },
];

export function groupOf(v: OverviewVenue): ExportGroup | null {
  if (v.status === "PENDING") return null;
  if (v.status === "CLIENT") return "client";
  if (v.status === "FAILED") return "failed";
  if (v.toCheck) return "toCheck";
  return v.status === "QUALIFY" ? "qualify" : v.status === "BORDERLINE" ? "borderline" : "disqualify";
}

const PROSPECTS: ExportGroup[] = ["qualify", "toCheck"];
const SCORED: ExportGroup[] = ["qualify", "toCheck", "borderline", "disqualify"];

/** What the dashboard lists: a verdict, the venues to check by hand, or all. */
export type DashboardView = VenueStatus | "TO_CHECK" | "all";

/** The view a venue belongs to: the same split as the export groups, so the counts match. */
export function viewOf(v: OverviewVenue): Exclude<DashboardView, "all"> {
  if (v.status === "CLIENT" || v.status === "FAILED" || v.status === "PENDING") return v.status;
  return v.toCheck ? "TO_CHECK" : v.status;
}

/** What the tile the user is on suggests exporting: exactly what it shows. */
export function defaultGroups(view: DashboardView): ExportGroup[] {
  switch (view) {
    case "QUALIFY": return ["qualify"];
    case "TO_CHECK": return ["toCheck"];
    case "BORDERLINE": return ["borderline"];
    case "DISQUALIFY": return ["disqualify"];
    case "CLIENT": return ["client"];
    case "FAILED": return ["failed"];
    default: return SCORED;
  }
}

function groupsLabel(groups: ExportGroup[]): string {
  const set = new Set(groups);
  if (set.size === GROUPS.length) return "All";
  if (set.size === PROSPECTS.length && PROSPECTS.every((g) => set.has(g))) return "Prospects";
  if (set.size === SCORED.length && SCORED.every((g) => set.has(g))) return "All verdicts";
  return GROUPS.filter((g) => set.has(g.id)).map((g) => g.label).join(" + ");
}

type Format = "full" | "contacts";
const fmt = (n: number) => n.toLocaleString("en-US");

/**
 * One place to export from the dashboard: which verdicts, in which Excel. The filters of the page
 * (country, city, profile) set the venues; the tile the user is on preselects the verdicts.
 */
export function ExportDialog({ open, onOpenChange, venues, selection, view, query, matchesQuery }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The venues of the page's filters, every verdict. */
  venues: OverviewVenue[];
  /** What the filters select ("Lyon, France"). */
  selection: string;
  view: DashboardView;
  query: string;
  matchesQuery: (v: OverviewVenue) => boolean;
}) {
  const { toast } = useToast();
  const [groups, setGroups] = useState<ExportGroup[]>(defaultGroups(view));
  const [format, setFormat] = useState<Format>("full");
  const [onlySearch, setOnlySearch] = useState(true);
  const [busy, setBusy] = useState(false);
  // Each opening starts from what the page shows.
  useEffect(() => {
    if (open) { setGroups(defaultGroups(view)); setOnlySearch(true); }
  }, [open, view]);

  const searching = query.trim() !== "";
  const pool = useMemo(
    () => venues.filter((v) => !(searching && onlySearch) || matchesQuery(v)),
    [venues, searching, onlySearch, matchesQuery],
  );
  const counts = useMemo(() => {
    const c = new Map<ExportGroup, number>();
    for (const v of pool) {
      const g = groupOf(v);
      if (g) c.set(g, (c.get(g) ?? 0) + 1);
    }
    return c;
  }, [pool]);
  const chosen = useMemo(() => pool.filter((v) => {
    const g = groupOf(v);
    return g !== null && groups.includes(g);
  }), [pool, groups]);

  const toggle = (g: ExportGroup) =>
    setGroups((cur) => (cur.includes(g) ? cur.filter((x) => x !== g) : GROUPS.map((x) => x.id).filter((x) => x === g || cur.includes(x))));

  const title = `${selection} · ${groupsLabel(groups)}`;
  const download = async () => {
    setBusy(true);
    try {
      if (format === "contacts") {
        await exportVenuesXlsx(chosen, title);
      } else {
        const { leads } = await overviewApi.leads(chosen.map((v) => ({ batchId: v.batchId, leadId: v.leadId })));
        const countries = new Map(chosen.map((v) => [`${v.batchId}|${v.leadId}`, v.country]));
        await exportReportXlsx(leads, countries, title);
      }
      onOpenChange(false);
    } catch (err) {
      toast({ title: "Download failed", description: err instanceof Error ? err.message : String(err), variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const preset = (label: string, of: ExportGroup[]) => {
    const active = of.length === groups.length && of.every((g) => groups.includes(g));
    return (
      <button
        type="button"
        onClick={() => setGroups(of)}
        className={`rounded-full border px-2.5 py-1 text-xs transition-colors ${active ? "border-primary bg-primary/10 text-foreground font-medium" : "text-muted-foreground hover:text-foreground"}`}
      >
        {label}
      </button>
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Export to Excel</DialogTitle>
          <DialogDescription>
            <span className="font-medium text-foreground">{selection}</span>
            {" "}· change country, city or profile with the filters of the page.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          <section>
            <p className="text-sm font-medium">Which venues</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {preset("Prospects", PROSPECTS)}
              {preset("All verdicts", SCORED)}
              {preset("Everything", GROUPS.map((g) => g.id))}
            </div>
            <div className="mt-2 grid gap-1">
              {GROUPS.map((g) => {
                const n = counts.get(g.id) ?? 0;
                return (
                  <label key={g.id} className={`flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm cursor-pointer hover:bg-muted/50 ${n === 0 ? "opacity-50" : ""}`}>
                    <input type="checkbox" checked={groups.includes(g.id)} onChange={() => toggle(g.id)} className="h-4 w-4 accent-primary" />
                    <span className="h-2.5 w-2.5 rounded-full" style={{ background: g.color }} />
                    <span className="font-medium">{g.label}</span>
                    <span className="text-xs text-muted-foreground">{g.hint}</span>
                    <span className="ml-auto tabular-nums text-muted-foreground">{fmt(n)}</span>
                  </label>
                );
              })}
            </div>
            {searching && (
              <label className="mt-2 flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
                <input type="checkbox" checked={onlySearch} onChange={(e) => setOnlySearch(e.target.checked)} className="h-3.5 w-3.5 accent-primary" />
                Only the venues matching the search “{query.trim()}”
              </label>
            )}
          </section>

          <section>
            <p className="text-sm font-medium">Which Excel</p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {([
                { id: "full", icon: FileSpreadsheet, label: "Full qualification", text: "Same Excel as the Lead Qualifier: score, signals, pitch, decision makers, summary tab." },
                { id: "contacts", icon: Phone, label: "Contact list", text: "Short: name, status, phone, address, next step. To call or share." },
              ] as const).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFormat(f.id)}
                  aria-pressed={format === f.id}
                  className={`rounded-lg border p-3 text-left transition-colors ${format === f.id ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:bg-muted/40"}`}
                >
                  <span className="flex items-center gap-1.5 text-sm font-medium"><f.icon className="h-4 w-4" /> {f.label}</span>
                  <span className="mt-1 block text-xs text-muted-foreground leading-snug">{f.text}</span>
                </button>
              ))}
            </div>
          </section>

          <p className="text-xs text-muted-foreground">
            Sorted Qualify first, then to check, Borderline, Disqualify; best score first in each.
          </p>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={download} disabled={busy || chosen.length === 0}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            Download {fmt(chosen.length)} venue{chosen.length === 1 ? "" : "s"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
