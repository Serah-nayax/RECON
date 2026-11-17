/**
 * Turns an API path such as "/api/icp" into a URL under the app's base path.
 * The base comes from the build (vite BASE_PATH): "/" on a PC, "/recon/" on dev.tigapo.com.
 */
export function apiPath(path: string): string {
  const base = import.meta.env.BASE_URL.replace(/\/$/, "");
  return `${base}${path}`;
}
