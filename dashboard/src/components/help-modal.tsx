import { HelpCircle, Map, ListChecks, BookOpen, Layers } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

const steps = [
  { step: 1, label: "ICP", icon: BookOpen, color: "text-violet-400", bg: "bg-violet-400/10", text: "Pick one profile, or all of them" },
  { step: 2, label: "Maps Search", icon: Map, color: "text-sky-400", bg: "bg-sky-400/10", text: "Pick a term and an area" },
  { step: 3, label: "Lead Qualifier", icon: ListChecks, color: "text-emerald-400", bg: "bg-emerald-400/10", text: "Score the places, download the good ones" },
];

export function HelpModal() {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 text-muted-foreground hover:text-foreground"
          aria-label="Help"
        >
          <HelpCircle className="h-4 w-4" />
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Layers className="h-5 w-5" />
            How Recon works
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-2">
          {steps.map((s) => {
            const Icon = s.icon;
            return (
              <div key={s.step} className="flex items-center gap-3 rounded-lg border border-border/50 p-3">
                <div className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold font-mono shrink-0 ${s.bg} ${s.color}`}>
                  {s.step}
                </div>
                <div>
                  <p className="flex items-center gap-1.5 text-sm font-semibold">
                    <Icon className={`h-3.5 w-3.5 ${s.color}`} /> {s.label}
                  </p>
                  <p className="text-sm text-muted-foreground">{s.text}</p>
                </div>
              </div>
            );
          })}
          <p className="text-xs text-muted-foreground pt-1">Places without a website are scored too, from their Maps data.</p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
