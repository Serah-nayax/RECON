import { useEffect, useState, useCallback } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/page-header";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { useToast } from "@/hooks/use-toast";
import { Settings as SettingsIcon, Sparkles, Trash2, Eye, EyeOff, CheckCircle2, Save, KeyRound, Building2, Database, Upload, Globe, Square } from "lucide-react";
import { getCrawlerApiKey, isCrawlerApiKeyAccepted } from "@/lib/crawlerAuth";
import { useServerInfo } from "@/lib/serverInfo";

interface ConfigEntry {
  key: string;
  label: string;
  category: string;
  updatedAt: string;
}

interface KeyDef {
  key: string;
  label: string;
  placeholder: string;
}

const CRM_KEYS: KeyDef[] = [
  { key: "HUBSPOT_ACCESS_TOKEN", label: "HubSpot Access Token", placeholder: "pat-na1-..." },
  { key: "SALESFORCE_CLIENT_ID", label: "Salesforce Client ID", placeholder: "3MVG9..." },
  { key: "SALESFORCE_CLIENT_SECRET", label: "Salesforce Client Secret", placeholder: "..." },
  { key: "SALESFORCE_USERNAME", label: "Salesforce Username", placeholder: "user@example.com" },
  { key: "SALESFORCE_PASSWORD", label: "Salesforce Password", placeholder: "••••••••" },
  { key: "SALESFORCE_SECURITY_TOKEN", label: "Salesforce Security Token (optional)", placeholder: "..." },
];

const ACCESS_KEY: KeyDef = { key: "crawler_api_key", label: "Access key", placeholder: "Key given by the RECON admin" };

async function apiFetch(path: string, options: RequestInit = {}): Promise<Response> {
  const headers = new Headers(options.headers);
  headers.set("x-api-key", getCrawlerApiKey());
  if (options.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const base = import.meta.env.BASE_URL?.replace(/\/$/, "") ?? "";
  const res = await fetch(`${base}/api${path}`, { ...options, headers });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? res.statusText);
  }
  return res;
}

// ── One secret: saved state, replace, remove ──────────────────────────────────

function SecretRow({
  def,
  savedAt,
  onSave,
  onRemove,
}: {
  def: KeyDef;
  /** When it was saved, or "" when saved without a date; undefined when not set. */
  savedAt?: string;
  onSave: (value: string) => Promise<void>;
  onRemove: () => Promise<void>;
}) {
  const { toast } = useToast();
  const [value, setValue] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const isSaved = savedAt !== undefined;

  const save = async () => {
    if (!value.trim()) return;
    setBusy(true);
    try {
      await onSave(value.trim());
      setValue("");
      setEditing(false);
      toast({ title: "Saved", description: `${def.label} saved.` });
    } catch (err) {
      toast({ title: `${def.label} not saved`, description: (err as Error).message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!window.confirm(`Remove the ${def.label}?`)) return;
    setBusy(true);
    try {
      await onRemove();
      toast({ title: "Removed", description: `${def.label} removed.` });
    } catch (err) {
      toast({ title: `${def.label} not removed`, description: (err as Error).message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <label className="text-sm font-medium">{def.label}</label>
        {isSaved && !editing && (
          <div className="flex items-center gap-3">
            <span className="flex items-center gap-1.5 font-mono text-xs text-green-600">
              <CheckCircle2 className="w-3 h-3 text-green-500" />
              Set{savedAt ? ` · ${new Date(savedAt).toLocaleDateString()}` : ""}
            </span>
            <button onClick={() => setEditing(true)} className="font-mono text-xs text-muted-foreground hover:text-foreground">
              Replace
            </button>
            <button onClick={remove} disabled={busy} className="text-muted-foreground hover:text-destructive" title="Remove">
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
      {(!isSaved || editing) && (
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Input
              type={show ? "text" : "password"}
              placeholder={def.placeholder}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && save()}
              className="font-mono pr-10"
              autoComplete="off"
            />
            <button
              type="button"
              onClick={() => setShow((s) => !s)}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              {show ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
          <Button size="sm" onClick={save} disabled={!value.trim() || busy} className="font-mono gap-1.5">
            <Save className="w-3.5 h-3.5" /> Save
          </Button>
          {editing && (
            <Button size="sm" variant="ghost" onClick={() => { setEditing(false); setValue(""); }}>
              Cancel
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

// ── Tigapo exports: the customers flagged "Already client" ────────────────────

interface TigapoStatus {
  source: "upload" | "folder" | null;
  files: { kind: string; name: string; at: string }[];
  locations: number;
  active: number;
}

/** After this many days the exports are shown as old: new customers would not be flagged. */
const STALE_DAYS = 30;

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error ?? new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function TigapoCard() {
  const { toast } = useToast();
  const [status, setStatus] = useState<TigapoStatus | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setStatus((await (await apiFetch("/tigapo/files")).json()) as TigapoStatus);
    } catch {
      setStatus(null);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const upload = async (list: FileList | null) => {
    if (!list || list.length === 0) return;
    setBusy(true);
    try {
      const files = await Promise.all([...list].map(async (f) => ({ name: f.name, base64: await readBase64(f) })));
      const res = await apiFetch("/tigapo/files", { method: "POST", body: JSON.stringify({ files }) });
      const next = (await res.json()) as TigapoStatus;
      setStatus(next);
      toast({ title: "Tigapo files uploaded", description: `${next.locations} locations (${next.active} active).` });
    } catch (err) {
      toast({ title: "Files not uploaded", description: (err as Error).message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!window.confirm("Remove the uploaded Tigapo files?")) return;
    setBusy(true);
    try {
      setStatus((await (await apiFetch("/tigapo/files", { method: "DELETE" })).json()) as TigapoStatus);
    } catch (err) {
      toast({ title: "Not removed", description: (err as Error).message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="border-border">
      <CardHeader>
        <div className="flex items-center justify-between">
          <CardTitle className="font-mono flex items-center gap-2">
            <Database className="w-4 h-4" /> Tigapo customers
          </CardTitle>
          {status && (
            <Badge variant={status.locations > 0 ? "default" : "secondary"} className="font-mono text-xs">
              {status.locations > 0 ? `${status.locations} locations` : "No file"}
            </Badge>
          )}
        </div>
        <CardDescription>
          Flags places that are already customers. New exports: ask QA or R&D.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 pt-0">
        {status && status.locations > 0 && (() => {
          const last = Math.max(...status.files.map((f) => new Date(f.at).getTime()));
          const days = Math.floor((Date.now() - last) / 86_400_000);
          const old = days >= STALE_DAYS;
          return (
            <div className="space-y-1">
              <p className={`text-sm font-medium ${old ? "text-amber-600" : ""}`}>
                {status.source === "upload" ? "Uploaded" : "Updated"} {new Date(last).toLocaleDateString()} (
                {days === 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`})
                {old && " · time to ask for a new export"}
              </p>
              <div className="text-xs font-mono text-muted-foreground space-y-1">
                <p>
                  {status.active} active · from {status.source === "upload" ? "the uploaded files" : "the SharePoint folder (this PC)"}
                </p>
                {status.files.map((f) => (
                  <p key={f.kind}>
                    {f.name} · {new Date(f.at).toLocaleString()}
                  </p>
                ))}
              </div>
            </div>
          );
        })()}
        <div className="flex items-center gap-3">
          <Button size="sm" asChild disabled={busy} className="font-mono gap-1.5">
            <label className={busy ? "pointer-events-none opacity-50" : "cursor-pointer"}>
              <Upload className="w-3.5 h-3.5" /> {busy ? "Uploading…" : "Upload files"}
              <input
                type="file"
                multiple
                accept=".xlsx,.csv"
                className="hidden"
                onChange={(e) => {
                  void upload(e.target.files);
                  e.target.value = "";
                }}
              />
            </label>
          </Button>
          {status?.source === "upload" && (
            <button onClick={remove} disabled={busy} className="font-mono text-xs text-muted-foreground hover:text-destructive">
              Remove uploaded files
            </button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

// ── Website scan: read every place's site, write back payment / cashless supplier ────

interface SiteScanStatus {
  state: "idle" | "running";
  total: number;
  done: number;
  startedAt: string | null;
  finishedAt: string | null;
  /** Count per result kind, e.g. "alive + supplier", "dead", "parked". */
  tally: Record<string, number>;
  error: string | null;
}

/** Nicer wording for the tally keys the server returns. */
function tallyLabel(key: string): string {
  return key
    .replace(/^alive/, "live site")
    .replace(/^dead/, "dead / unreachable")
    .replace(/^parked/, "parked (for sale)")
    .replace(/^blocked/, "blocked us")
    .replace(/^error/, "could not read")
    .replace(/ \+ supplier$/, " · cashless supplier named")
    .replace(/ \+ payment$/, " · payment found");
}

function SiteScanCard() {
  const { toast } = useToast();
  const [status, setStatus] = useState<SiteScanStatus | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setStatus((await (await apiFetch("/sites/scan")).json()) as SiteScanStatus);
    } catch {
      setStatus(null);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  // While a scan runs, follow its progress every 2 s.
  useEffect(() => {
    if (status?.state !== "running") return;
    const t = setInterval(() => void load(), 2000);
    return () => clearInterval(t);
  }, [status?.state, load]);

  const start = async (force: boolean) => {
    setBusy(true);
    try {
      const res = await apiFetch("/sites/scan", { method: "POST", body: JSON.stringify({ force }) });
      const data = (await res.json()) as { total: number; status: SiteScanStatus };
      setStatus(data.status);
      toast({
        title: "Site scan started",
        description: data.total > 0 ? `Reading ${data.total.toLocaleString()} websites…` : "No website left to read — all up to date.",
      });
    } catch (err) {
      toast({ title: "Scan not started", description: (err as Error).message, variant: "destructive" });
      void load();
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    setBusy(true);
    try {
      const res = await apiFetch("/sites/scan/stop", { method: "POST" });
      setStatus(((await res.json()) as { status: SiteScanStatus }).status);
      toast({ title: "Stopping", description: "What was read so far is kept." });
    } catch (err) {
      toast({ title: "Not stopped", description: (err as Error).message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const running = status?.state === "running";
  const pct = status && status.total > 0 ? Math.round((status.done / status.total) * 100) : 0;
  const tallyRows = status ? Object.entries(status.tally).sort((a, b) => b[1] - a[1]) : [];

  return (
    <Card className="border-border">
      <CardHeader>
        <div className="flex items-center justify-between">
          <CardTitle className="font-mono flex items-center gap-2">
            <Globe className="w-4 h-4" /> Website scan
          </CardTitle>
          <Badge variant={running ? "default" : "secondary"} className="font-mono text-xs">
            {running ? "Running" : "Idle"}
          </Badge>
        </div>
        <CardDescription>
          Reads every place's website on the server and writes back whether the site is live, which
          cashless supplier it uses, and how games are paid — so FEC can show it.
          Takes a while; you can leave this page, it keeps going.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 pt-0">
        {running && (
          <div className="space-y-1.5">
            <Progress value={pct} />
            <p className="font-mono text-xs text-muted-foreground">
              {status!.done.toLocaleString()} / {status!.total.toLocaleString()} sites · {pct}%
            </p>
          </div>
        )}

        {status?.error && (
          <p className="text-xs text-destructive font-mono">Last scan failed: {status.error}</p>
        )}

        {tallyRows.length > 0 && (
          <div className="space-y-1">
            <p className="text-xs font-medium text-muted-foreground">
              {running ? "So far" : status?.finishedAt ? `Last scan · ${new Date(status.finishedAt).toLocaleString()}` : "Last scan"}
            </p>
            <div className="text-xs font-mono text-muted-foreground grid grid-cols-1 gap-0.5">
              {tallyRows.map(([key, n]) => (
                <p key={key} className="flex justify-between gap-4">
                  <span>{tallyLabel(key)}</span>
                  <span className="tabular-nums">{n.toLocaleString()}</span>
                </p>
              ))}
            </div>
          </div>
        )}

        <div className="flex items-center gap-3">
          {running ? (
            <Button size="sm" variant="destructive" onClick={stop} disabled={busy} className="font-mono gap-1.5">
              <Square className="w-3.5 h-3.5" /> Stop
            </Button>
          ) : (
            <>
              <Button size="sm" onClick={() => start(false)} disabled={busy} className="font-mono gap-1.5">
                <Globe className="w-3.5 h-3.5" /> {busy ? "Starting…" : "Scan websites"}
              </Button>
              <button
                onClick={() => start(true)}
                disabled={busy}
                className="font-mono text-xs text-muted-foreground hover:text-foreground"
                title="Read every site again, even the ones read recently"
              >
                Re-read all
              </button>
            </>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────────

export default function Settings() {
  const server = useServerInfo();
  const [configs, setConfigs] = useState<Map<string, ConfigEntry>>(new Map());
  const [accessKey, setAccessKey] = useState(getCrawlerApiKey());
  const [loadError, setLoadError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await apiFetch("/config");
      const data = (await res.json()) as { configs?: ConfigEntry[] };
      setConfigs(new Map((data.configs ?? []).map((e) => [e.key, e])));
      setLoadError(null);
    } catch (err) {
      setLoadError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, accessKey]);

  const saveAccessKey = async (value: string) => {
    if (!(await isCrawlerApiKeyAccepted(value))) {
      throw new Error("This RECON server refuses this key. Ask the RECON admin for the right one.");
    }
    localStorage.setItem("crawler_api_key", value);
    window.dispatchEvent(new Event("api-key-updated"));
    setAccessKey(value);
  };
  const removeAccessKey = async () => {
    localStorage.removeItem("crawler_api_key");
    window.dispatchEvent(new Event("api-key-updated"));
    setAccessKey("");
  };

  const saveCrmKey = (def: KeyDef) => async (value: string) => {
    await apiFetch(`/config/${encodeURIComponent(def.key)}`, {
      method: "PUT",
      body: JSON.stringify({ value, label: def.label, category: "crm" }),
    });
    await refresh();
  };
  const removeCrmKey = (def: KeyDef) => async () => {
    await apiFetch(`/config/${encodeURIComponent(def.key)}`, { method: "DELETE" });
    await refresh();
  };

  const crmSet = CRM_KEYS.filter((k) => configs.has(k.key)).length;
  const ai = server.data?.ai;

  return (
    <div className="max-w-2xl mx-auto space-y-6 animate-in fade-in duration-500">
      <PageHeader icon={SettingsIcon} title="Settings" description="Access to this RECON server, Tigapo customers, AI scoring and CRM account." />

      {/* Access */}
      <Card className="border-border">
        <CardHeader>
          <CardTitle className="font-mono flex items-center gap-2">
            <KeyRound className="w-4 h-4" /> Access
          </CardTitle>
          <CardDescription>
            {server.data?.local
              ? "RECON runs on this PC: no access key is needed."
              : "The access key of this RECON server. It is kept in this browser."}
          </CardDescription>
        </CardHeader>
        {server.data && !server.data.local && (
          <CardContent className="pt-0">
            <SecretRow
              def={ACCESS_KEY}
              savedAt={accessKey ? "" : undefined}
              onSave={saveAccessKey}
              onRemove={removeAccessKey}
            />
          </CardContent>
        )}
      </Card>

      <TigapoCard key={accessKey} />

      <SiteScanCard key={`scan-${accessKey}`} />

      {/* AI */}
      <Card className="border-border">
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle className="font-mono flex items-center gap-2">
              <Sparkles className="w-4 h-4" /> AI scoring
            </CardTitle>
            {server.data && (
              <Badge variant={ai && !ai.keyRejected ? "default" : "secondary"} className="font-mono text-xs">
                {ai?.keyRejected ? "Key refused" : ai ? "On" : "Off"}
              </Badge>
            )}
          </div>
          <CardDescription>
            {ai?.keyRejected
              ? "The Claude key was refused (invalid or revoked): leads fail until a new key is set in .env as ANTHROPIC_API_KEY, then RECON is restarted."
              : ai
                ? `Leads are scored by Claude (${ai.model}).`
                : "Claude is off, so qualification does not work: no lead can be qualified. To turn Claude on, set RECON_ENABLE_CLAUDE=1 and ANTHROPIC_API_KEY in .env, then restart RECON."}
          </CardDescription>
        </CardHeader>
      </Card>

      {/* CRM */}
      <Card className="border-border">
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle className="font-mono flex items-center gap-2">
              <Building2 className="w-4 h-4" /> CRM
              <span className="text-xs font-sans font-medium text-destructive">(not ready yet)</span>
            </CardTitle>
            <Badge variant={crmSet > 0 ? "default" : "secondary"} className="font-mono text-xs">
              {crmSet}/{CRM_KEYS.length} set
            </Badge>
          </div>
          <CardDescription>
            HubSpot or Salesforce account that qualified leads are pushed to from the Lead Qualifier.
            <span className="block mt-1 text-destructive">
              Not tested yet with a real HubSpot or Salesforce account: please do not use it for now.
            </span>
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5 pt-0">
          {loadError && <p className="text-xs text-destructive font-mono">Could not load the CRM settings: {loadError}</p>}
          {CRM_KEYS.map((def) => (
            <SecretRow
              key={def.key}
              def={def}
              savedAt={configs.get(def.key)?.updatedAt}
              onSave={saveCrmKey(def)}
              onRemove={removeCrmKey(def)}
            />
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
