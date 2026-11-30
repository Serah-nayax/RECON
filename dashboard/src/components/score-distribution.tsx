import { useEffect, useMemo, useRef, useState } from "react";
import { Card } from "@/components/ui/card";
import type { OverviewVenue } from "@/lib/qualifyApi";
import { Tooltip, type Tip } from "@/components/chart-tooltip";

const fmt = (n: number) => n.toLocaleString("en-US");
const pct = (n: number, total: number) => (total ? Math.round((n / total) * 100) : 0);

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

function compact(n: number): string {
  return n >= 10_000 ? `${Math.round(n / 1000)}K` : fmt(n);
}

/** Number of venues per score band (0-9, 10-19 … 90-100). Used to tune a profile's scoring. */
export function ScoreChart({ venues, title = "Score distribution" }: { venues: OverviewVenue[]; title?: string }) {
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
      <h2 className="font-semibold">{title}</h2>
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
