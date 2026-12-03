import {
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
} from "@whiskeysockets/baileys";
import type { Logger } from "pino";

import { safeError } from "../log.ts";

/** The three-part WhatsApp Web client version Baileys passes in the handshake. */
export type WaVersion = [number, number, number];

export type ResolvedWaVersion = {
  version: WaVersion | null;
  isLatest: boolean;
  source: "wa_web" | "baileys" | "cache" | "none";
};

/**
 * The last version that WhatsApp itself confirmed. Only a result with
 * `isLatest === true` is cached: both Baileys helpers catch network errors and
 * return the package's stale bundled version with `isLatest: false`, which must
 * never replace the live one.
 */
let cached: WaVersion | null = null;

export function cachedWaWebVersion(): WaVersion | null {
  return cached;
}

/**
 * Resolve the live WA Web version before a socket is created.
 *
 * `fetchLatestWaWebVersion` reads WhatsApp Web's `sw.js` client revision, which
 * is the version the server expects. If that request fails or does not prove
 * freshness, fall back to `fetchLatestBaileysVersion`; if neither is proven
 * latest, reuse the last known good in-memory tuple (or the bundled default by
 * returning null).
 */
export async function resolveWaWebVersion(
  logger: Logger,
): Promise<ResolvedWaVersion> {
  try {
    const live = await fetchLatestWaWebVersion();
    if (live.isLatest === true) {
      cached = live.version;
      return { version: live.version, isLatest: true, source: "wa_web" };
    }
    logger.warn(
      {
        version: live.version.join("."),
        isLatest: false,
        error: live.error === undefined ? undefined : safeError(live.error),
      },
      "latest WhatsApp Web version unavailable",
    );
  } catch (error) {
    logger.warn(safeError(error), "latest WhatsApp Web version request failed");
  }

  try {
    const fallback = await fetchLatestBaileysVersion();
    if (fallback.isLatest === true) {
      cached = fallback.version;
      return { version: fallback.version, isLatest: true, source: "baileys" };
    }
    logger.warn(
      {
        version: fallback.version.join("."),
        isLatest: false,
        error:
          fallback.error === undefined ? undefined : safeError(fallback.error),
      },
      "Baileys version fallback unavailable",
    );
  } catch (error) {
    logger.warn(safeError(error), "Baileys version fallback request failed");
  }

  return {
    version: cached,
    isLatest: false,
    source: cached === null ? "none" : "cache",
  };
}
