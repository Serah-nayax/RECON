export function canonicalizeLeadUrl(value: string): string {
  const raw = value.trim();
  try {
    const url = new URL(raw.startsWith("http") ? raw : `https://${raw}`);
    url.protocol = "https:";
    url.hostname = url.hostname.toLowerCase().replace(/^www\./, "");
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (
        key.toLowerCase().startsWith("utm_") ||
        ["gclid", "fbclid", "msclkid", "mc_cid", "mc_eid"].includes(key.toLowerCase())
      ) {
        url.searchParams.delete(key);
      }
    }
    url.searchParams.sort();
    url.pathname = url.pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "") || "/";
    return url.toString();
  } catch {
    return raw.toLowerCase().replace(/\/+$/, "");
  }
}
/**
 * The notes of a lead as the scoring sees them: without the parts about Tigapo ("Chain on
 * Tigapo: Sky Zone", "Tigapo customer 6 km"). Those say who our customers are, not what the
 * venue is, and the AI read them as a reason to disqualify (Sky Zone Las Vegas at 25, Nov 18,
 * 2026). The team still sees them: the Tigapo badge and the Already client tab come from elsewhere.
 */
export function notesForScoring(notes: string | undefined): string {
  return (notes ?? "")
    .split(/\s*[·|;]\s*/)
    .filter((part) => part && !/tigapo/i.test(part))
    .join(" · ");
}

/**
 * Same venue seen twice (e.g. sent by FEC from open data, then found again by a Google Maps search):
 * less than 150 m apart AND the same website or the same name (case, accents and punctuation ignored).
 * Distance is always required: sites of one chain share a website, and a name alone repeats across a city.
 * Without GPS on either side this says false: the venue is qualified again rather than lost.
 */
export const NEAR_SAME_VENUE_M = 150;
export function normLeadName(value: string | undefined): string {
  return String(value ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}
const hasGps = (p: { lat?: number; lng?: number }) =>
  typeof p.lat === "number" && typeof p.lng === "number" && Number.isFinite(p.lat) && Number.isFinite(p.lng) && !(p.lat === 0 && p.lng === 0);
export function metresApart(a: { lat?: number; lng?: number }, b: { lat?: number; lng?: number }): number {
  if (!hasGps(a) || !hasGps(b)) return Infinity;
  const r = Math.PI / 180, dLat = (b.lat! - a.lat!) * r, dLng = (b.lng! - a.lng!) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat! * r) * Math.cos(b.lat! * r) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}
export function sameVenueNearby(
  a: { name: string; url?: string; lat?: number; lng?: number },
  b: { name: string; url?: string; lat?: number; lng?: number },
): number | null {
  const d = metresApart(a, b);
  if (!(d < NEAR_SAME_VENUE_M)) return null;
  const sameSite = !!(a.url?.trim() && b.url?.trim() && canonicalizeLeadUrl(a.url) === canonicalizeLeadUrl(b.url));
  const na = normLeadName(a.name), nb = normLeadName(b.name);
  return sameSite || (na !== "" && na === nb) ? Math.round(d) : null;
}
