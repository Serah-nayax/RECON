export function getCrawlerApiKey(): string {
  if (typeof window === "undefined") return "";

  return (
    import.meta.env.VITE_CRAWLER_API_KEY ||
    window.localStorage.getItem("crawler_api_key") ||
    ""
  );
}

/**
 * Whether this RECON server accepts the key. A wrong key used to look "Set" while every list
 * stayed empty (each request was refused). false only on a refusal: a network error says nothing.
 */
export async function isCrawlerApiKeyAccepted(key: string): Promise<boolean> {
  const base = import.meta.env.BASE_URL?.replace(/\/$/, "") ?? "";
  try {
    const res = await fetch(`${base}/api/config`, { headers: { "x-api-key": key } });
    return res.status !== 401;
  } catch {
    return true;
  }
}
