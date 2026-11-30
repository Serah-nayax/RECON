import type { ReactNode } from "react";

export interface Tip { x: number; y: number; content: ReactNode }

/** Hover box for the charts: follows the pointer position given in Tip (relative to the chart). */
export function Tooltip({ tip }: { tip: Tip | null }) {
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
