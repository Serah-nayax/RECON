import { useCallback, useEffect, useState } from "react";

/**
 * A detail view opened from a list (?batch=<id>, ?job=<id>) as a real browser history step.
 * The browser back arrow, or the page's own Back button, returns to the list as it was:
 * same filters (the list stays mounted) and same scroll position (kept in the list's history entry).
 */
export function useUrlView(param: string) {
  const read = () => new URLSearchParams(window.location.search).get(param);
  const [id, setId] = useState<string | null>(read);

  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      const next = new URLSearchParams(window.location.search).get(param);
      setId(next);
      // Wait for the list to render again before scrolling back to where it was.
      const y = typeof e.state?.scrollY === "number" ? e.state.scrollY : 0;
      requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo(0, next ? 0 : y)));
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [param]);

  /** Opens a detail view as a new history step, remembering where the list was scrolled. */
  const open = useCallback((next: string) => {
    window.history.replaceState({ ...(window.history.state ?? {}), scrollY: window.scrollY }, "");
    window.history.pushState({ urlView: param }, "", `${window.location.pathname}?${param}=${encodeURIComponent(next)}`);
    setId(next);
    window.scrollTo({ top: 0 });
  }, [param]);

  /** Back to the list: one history step back when the view was opened here, else just clear it. */
  const close = useCallback(() => {
    if (window.history.state?.urlView === param) { window.history.back(); return; }
    window.history.replaceState(null, "", window.location.pathname);
    setId(null);
  }, [param]);

  /** Shows another id in the same view without a new history step (a retry, a restarted run). */
  const replace = useCallback((next: string | null) => {
    window.history.replaceState(window.history.state, "", next ? `${window.location.pathname}?${param}=${encodeURIComponent(next)}` : window.location.pathname);
    setId(next);
  }, [param]);

  return { id, open, close, replace };
}
