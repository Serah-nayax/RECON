/** Shown while the server cannot be reached (restart, deploy, cluster node change): it comes back by itself. */
export const RESTARTING = "RECON is restarting, it will be back in a minute. Try again shortly.";

export function isRestarting(err: unknown): boolean {
  return err instanceof Error && err.message === RESTARTING;
}

/** fetch, with "server unreachable" (network error, or a 502/503/504 not sent by RECON) turned into the RESTARTING error. */
export async function serverFetch(url: string, init?: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new Error(RESTARTING);
  }
  // RECON's own 502/503 errors are JSON with a message (e.g. database unreachable): those are kept.
  // The cluster's are a plain page, sent while RECON itself is not running.
  const fromRecon = (res.headers.get("content-type") ?? "").includes("application/json");
  if ((res.status === 502 || res.status === 503 || res.status === 504) && !fromRecon) throw new Error(RESTARTING);
  return res;
}
