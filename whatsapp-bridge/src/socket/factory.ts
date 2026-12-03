import makeWASocket, {
  Browsers,
  makeCacheableSignalKeyStore,
  type AuthenticationState,
} from "@whiskeysockets/baileys";
import type { Logger } from "pino";
import type { RawSocketLike } from "./readOnly.ts";
import { cachedWaWebVersion } from "./waVersion.ts";

/**
 * Builds the raw Baileys socket. This is the ONLY module that touches
 * `makeWASocket`; everything else receives the read-only wrapper.
 *
 * Settings that matter for a passive listener:
 * - `markOnlineOnConnect: false`: never announce presence;
 * - `syncFullHistory: false`: ask only for the recent-history window WhatsApp
 *   offers at link time, not the whole archive;
 * - `generateHighQualityLinkPreview: false`: no outbound link fetching;
 * - `getMessage` returns undefined: the bridge never sends, so there is no
 *   outbound message to re-encrypt for a retry.
 */
export function createBaileysSocket(
  state: AuthenticationState,
  logger: Logger,
): RawSocketLike {
  const version = cachedWaWebVersion();
  const sock = makeWASocket({
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, logger),
    },
    logger,
    /* The live WA Web version is resolved by the runner just before this
       call. Passing it is what keeps the handshake off WhatsApp's stale
       version block; the cached tuple is only ever a version WhatsApp itself
       confirmed. With no confirmed version yet, let Baileys use its bundled
       default. */
    ...(version === null ? {} : { version }),
    /* A standard, current web-client identity. WhatsApp rejects pairing for
       unknown browser tuples, so this must stay one of Baileys' Browsers
       presets and must not be a custom app name. */
    browser: Browsers.ubuntu("Chrome"),
    markOnlineOnConnect: false,
    syncFullHistory: false,
    generateHighQualityLinkPreview: false,
    getMessage: async () => undefined,
  });
  return sock as unknown as RawSocketLike;
}
