import { getTrustedSiteOrigin } from "./origin";

/**
 * Same-origin guard for cookie-authenticated API routes that write secrets.
 * Browser fetches send `Origin` on POST/PATCH/DELETE and `Sec-Fetch-Site` on
 * every request; direct server-to-server calls send neither and are refused.
 */
export async function isSameOriginRequest(request: Request): Promise<boolean> {
  const origin = request.headers.get("origin");
  if (origin !== null) {
    try {
      return origin === (await getTrustedSiteOrigin());
    } catch {
      return false;
    }
  }
  const site = request.headers.get("sec-fetch-site");
  if (site === "same-origin" || site === "none") return true;

  const referer = request.headers.get("referer");
  if (referer !== null) {
    try {
      return new URL(referer).origin === (await getTrustedSiteOrigin());
    } catch {
      return false;
    }
  }
  return false;
}
