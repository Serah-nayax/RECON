import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, Target, CheckCircle2 } from "lucide-react";
import { icpApi } from "@/lib/qualifyApi";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

/** The "All profiles" choice: the AI picks each lead's profile. */
export const ALL_PROFILES_CHOICE = "all";

const shortName = (name: string) => name.replace(/^(Nayax \/ )?Tigapo — /, "");

/** Applies the dialog's choice for the whole team, as the ICP page does. */
export async function applyIcpChoice(choice: string): Promise<void> {
  if (choice === ALL_PROFILES_CHOICE) {
    await icpApi.setAllProfiles(true);
  } else {
    await icpApi.setAllProfiles(false);
    await icpApi.activate(choice);
  }
}

/**
 * Asked before qualifying: which profile scores these leads (one profile, or all of them).
 * The current setting is preselected; another pick changes it for the team, as on the ICP page.
 */
export function QualifyIcpDialog({
  open,
  onOpenChange,
  count,
  searchTerms,
  onConfirm,
  pending,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  count: number;
  searchTerms: string[];
  onConfirm: (choice: string, changed: boolean) => void;
  pending: boolean;
}) {
  const { data } = useQuery({ queryKey: ["icps"], queryFn: icpApi.list, enabled: open });
  const [picked, setPicked] = useState<string | null>(null);
  const current = data ? (data.allProfiles ? ALL_PROFILES_CHOICE : data.active.id) : null;

  useEffect(() => {
    if (open) setPicked(null);
  }, [open]);

  const selected = picked ?? current;
  const changed = selected !== null && selected !== current;
  const options = data
    ? [
        ...(data.icps.length > 1
          ? [{ id: ALL_PROFILES_CHOICE, label: `All ${data.icps.length} profiles`, hint: "The AI picks each lead's profile" }]
          : []),
        ...data.icps.map((icp) => ({ id: icp.id, label: shortName(icp.name), hint: "" })),
      ]
    : [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Score {count.toLocaleString()} leads with</DialogTitle>
          {searchTerms.length > 0 && (
            <DialogDescription>
              Searched: <span className="text-foreground">{searchTerms.join(", ")}</span>
            </DialogDescription>
          )}
        </DialogHeader>

        {!data ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground py-6 justify-center">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading…
          </div>
        ) : (
          <div className="space-y-1.5 max-h-[50vh] overflow-y-auto pr-1">
            {options.map((opt) => {
              const isSelected = opt.id === selected;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setPicked(opt.id)}
                  className={`w-full text-left rounded-lg border px-3.5 py-2.5 transition-colors ${
                    isSelected
                      ? "border-pink-400/50 bg-pink-500/10"
                      : "border-border hover:border-foreground/20 hover:bg-foreground/[0.03]"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={`h-3.5 w-3.5 rounded-full border shrink-0 ${
                        isSelected ? "border-pink-400 bg-pink-400 shadow-[0_0_0_3px_rgba(244,114,182,0.2)]" : "border-foreground/30"
                      }`}
                    />
                    <span className="text-sm font-medium">{opt.label}</span>
                    {opt.hint && <span className="text-xs text-muted-foreground">· {opt.hint}</span>}
                    {opt.id === current && (
                      <span className="ml-auto inline-flex items-center gap-1 text-[11px] text-emerald-400">
                        <CheckCircle2 className="h-3 w-3" /> Current
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {changed && <p className="text-xs text-amber-400">Changes the setting for the whole team.</p>}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
            Cancel
          </Button>
          <Button onClick={() => selected && onConfirm(selected, changed)} disabled={!selected || pending}>
            {pending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Target className="h-4 w-4 mr-2" />}
            Qualify {count.toLocaleString()} leads
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
