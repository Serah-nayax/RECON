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
