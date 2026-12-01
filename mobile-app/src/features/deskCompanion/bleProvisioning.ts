/**
 * Desk Companion provisioning: validation, payload construction and the
 * parsing of everything the board says back.
 *
 * The board is the authority on its own UID; the app reads it from the info
 * characteristic before pairing. The owner-editable Desk API URL is validated
 * here so a bad address is caught before a token is minted, and cleartext HTTP
 * is limited to a genuinely local/LAN host.
 */
import {
  MAX_PROVISION_BYTES,
  utf8Encode,
} from "./protocol";
import type {
  BoardInfo,
  BoardPhase,
  BoardState,
  ProvisionPayload,
  ProvisioningDraft,
} from "./types";

/** The same UID alphabet the server accepts. */
export const BOARD_UID_PATTERN = /^[A-Za-z0-9:_-]{1,64}$/;
/** Firmware-generated ids are `UP-` plus six hex characters. */
export const FIRMWARE_UID_PATTERN = /^UP-[0-9A-F]{6}$/;

export const PROVISION_STATUS_STATES = ["receiving", "saved", "error"] as const;
export type ProvisionStatusState = (typeof PROVISION_STATUS_STATES)[number];

export type ProvisionStatus = {
  state: ProvisionStatusState;
  received: number | null;
  total: number | null;
  code: string | null;
};

/**
 * `receiving` is progress, not an outcome. The board emits it when the transfer
 * starts and after every chunk, so the provisioning flow must keep waiting for
 * the final `saved` or `error` status instead of settling on the first frame.
 */
export function isTerminalProvisionStatus(status: ProvisionStatus): boolean {
  return status.state === "saved" || status.state === "error";
}

export type ProvisioningErrors = {
  name?: string;
  wifiSsid?: string;
  wifiPassword?: string;
  apiBaseUrl?: string;
  focusMinutes?: string;
  breakMinutes?: string;
};

export type ProvisioningValidation =
  | { ok: true; value: ProvisioningDraft }
  | { ok: false; errors: ProvisioningErrors };

export function advertisedNameForUid(uid: string): string {
  return FIRMWARE_UID_PATTERN.test(uid)
    ? `UniPilot-${uid.slice(3)}`
    : "UniPilot Desk";
}

/** Recover the firmware UID from the advertised local name, when present. */
export function uidFromAdvertisedName(name: string | null | undefined): string | null {
  if (typeof name !== "string") return null;
  const match = /^UniPilot-([0-9A-Fa-f]{6})$/.exec(name.trim());
  return match === null ? null : `UP-${match[1].toUpperCase()}`;
}

export function isBoardUid(value: unknown): value is string {
  return typeof value === "string" && BOARD_UID_PATTERN.test(value.trim());
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function asInt(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function asBool(value: unknown): boolean {
  return value === true;
}

/** Parse the read-only info characteristic. */
export function parseBoardInfo(text: string): BoardInfo | null {
  const record = parseJsonObject(text);
  if (record === null) return null;
  const uid = typeof record.uid === "string" ? record.uid.trim().toUpperCase() : "";
  const firmwareVersion = typeof record.fw === "string" ? record.fw.trim() : "";
  if (!isBoardUid(uid) || firmwareVersion === "") return null;
  return {
    uid,
    name:
      typeof record.name === "string" && record.name.trim() !== ""
        ? record.name.trim().slice(0, 60)
        : "UniPilot Desk",
    firmwareVersion: firmwareVersion.slice(0, 32),
    provisioned: record.provisioned === true,
    wifi: record.wifi === true,
  };
}

/** Parse a provision-status notification. */
export function parseProvisionStatus(text: string): ProvisionStatus | null {
  const record = parseJsonObject(text);
  if (record === null) return null;
  const state = record.state;
  if (
    typeof state !== "string" ||
    !(PROVISION_STATUS_STATES as readonly string[]).includes(state)
  ) {
    return null;
  }
  return {
    state: state as ProvisionStatusState,
    received: asInt(record.received),
    total: asInt(record.total),
    code: typeof record.code === "string" ? record.code : null,
  };
}

const BOARD_PHASES: readonly BoardPhase[] = ["idle", "focus", "break", "paused"];

/** Parse a live-state notification. Unknown phases are rejected, not guessed. */
export function parseBoardState(text: string): BoardState | null {
  const record = parseJsonObject(text);
  if (record === null) return null;
  const state = record.state;
  if (typeof state !== "string" || !(BOARD_PHASES as readonly string[]).includes(state)) {
    return null;
  }
  const remainingSec = asInt(record.remaining);
  const todayMinutes = asInt(record.today);
  if (remainingSec === null || remainingSec < 0 || remainingSec > 86_400) return null;
  if (todayMinutes === null || todayMinutes < 0 || todayMinutes > 24 * 60) return null;
  const pendingCount = asInt(record.pending);
  const nextDueMinutes = asInt(record.nextDue);
  const sessionId = typeof record.sessionId === "string" && record.sessionId !== ""
    ? record.sessionId
    : null;
  return {
    state: state as BoardPhase,
    remainingSec,
    sessionId,
    todayMinutes,
    urgent: asBool(record.urgent),
    nextDueMinutes:
      nextDueMinutes !== null && nextDueMinutes >= 0 ? nextDueMinutes : null,
    pendingCount: pendingCount !== null && pendingCount >= 0 ? pendingCount : 0,
    wifi: asBool(record.wifi),
    server: asBool(record.server),
  };
}

export type ParsedBaseUrl = { ok: true; value: string } | { ok: false; error: string };

/**
 * A base URL is an origin plus an optional path, never credentials, query or
 * fragment. HTTP is allowed only on local/LAN hosts; everything else is HTTPS.
 */
export function parseDeskApiBaseUrl(raw: string): ParsedBaseUrl {
  const text = raw.trim();
  if (text === "") {
    return { ok: false, error: "Enter the UniPilot address the desk should call." };
  }
  if (text.length > 190) {
    return { ok: false, error: "That address is too long for the desk." };
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, error: "That address isn't a valid URL." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, error: "Use an http:// or https:// address." };
  }
  if (url.username !== "" || url.password !== "") {
    return { ok: false, error: "Don't put credentials in the desk address." };
  }
  if (url.search !== "" || url.hash !== "") {
    return { ok: false, error: "Remove the query string or fragment from the address." };
  }
  if (url.hostname === "") {
    return { ok: false, error: "That address has no host." };
  }
  if (url.protocol === "http:" && !isLocalHostname(url.hostname)) {
    return {
      ok: false,
      error: "Use HTTPS unless the desk is on your local network.",
    };
  }
  const path = url.pathname.replace(/\/+$/, "");
  return { ok: true, value: `${url.origin}${path === "/" ? "" : path}` };
}

/** localhost, private LAN ranges, and mDNS names (hotspot/LAN development). */
export function isLocalHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, "");
  if (host === "localhost" || host === "::1" || host === "[::1]") return true;
  if (host.endsWith(".local")) return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4 === null) return false;
  const octets = ipv4.slice(1).map((part) => Number(part));
  if (octets.some((part) => part > 255)) return false;
  const [a, b] = octets;
  return (
    a === 127 ||
    a === 10 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 169 && b === 254)
  );
}

export function validateProvisioningDraft(
  draft: ProvisioningDraft,
): ProvisioningValidation {
  const errors: ProvisioningErrors = {};

  const name = draft.name.trim();
  if (name.length < 1 || name.length > 60) {
    errors.name = "Give the desk a name between 1 and 60 characters.";
  }

  const ssid = draft.wifiSsid.trim();
  const ssidBytes = utf8Encode(ssid).length;
  if (ssid === "") {
    errors.wifiSsid = "Enter the Wi-Fi network name.";
  } else if (ssidBytes > 32) {
    errors.wifiSsid = "Wi-Fi names are at most 32 bytes.";
  }

  const password = draft.wifiPassword;
  if (
    password !== "" &&
    !(
      (password.length >= 8 && password.length <= 63) ||
      /^[0-9a-fA-F]{64}$/.test(password)
    )
  ) {
    errors.wifiPassword = "Use the network password (8–63 characters), or leave it empty.";
  }

  const baseUrl = parseDeskApiBaseUrl(draft.apiBaseUrl);
  if (!baseUrl.ok) errors.apiBaseUrl = baseUrl.error;

  if (
    !Number.isInteger(draft.focusMinutes) ||
    draft.focusMinutes < 5 ||
    draft.focusMinutes > 180
  ) {
    errors.focusMinutes = "Focus blocks are 5 to 180 minutes.";
  }
  if (
    !Number.isInteger(draft.breakMinutes) ||
    draft.breakMinutes < 1 ||
    draft.breakMinutes > 60
  ) {
    errors.breakMinutes = "Breaks are 1 to 60 minutes.";
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      name,
      wifiSsid: ssid,
      wifiPassword: password,
      apiBaseUrl: baseUrl.ok ? baseUrl.value : draft.apiBaseUrl,
      focusMinutes: draft.focusMinutes,
      breakMinutes: draft.breakMinutes,
      autoFocus: draft.autoFocus === true,
      dnd: draft.dnd === true,
    },
  };
}

/**
 * The JSON written to the board. Short keys keep the document inside one
 * 4 KB buffer; the token is the only secret and is never logged.
 */
export function buildProvisionDocument(payload: ProvisionPayload): string {
  const validation = validateProvisioningDraft(payload);
  if (!validation.ok) {
    throw new Error("The provisioning details are invalid.");
  }
  const document = JSON.stringify({
    v: 1,
    name: validation.value.name,
    wifi: {
      ssid: validation.value.wifiSsid,
      password: validation.value.wifiPassword,
    },
    api: {
      baseUrl: validation.value.apiBaseUrl,
      token: payload.token,
      deviceId: payload.deviceId,
    },
    settings: {
      focusMinutes: validation.value.focusMinutes,
      breakMinutes: validation.value.breakMinutes,
      autoFocus: validation.value.autoFocus,
      dnd: validation.value.dnd,
    },
  });
  if (utf8Encode(document).length > MAX_PROVISION_BYTES) {
    throw new Error("The provisioning document is too large.");
  }
  return document;
}

/** Human copy for the board's provisioning error code. */
export function provisionErrorCopy(code: string | null): string {
  switch (code) {
    case "bad_frame":
      return "The board lost part of the setup data. Keep the phone close and try again.";
    case "bad_length":
      return "The setup data was incomplete. Try again.";
    case "bad_sha":
      return "The setup data was damaged in transit. Try again.";
    case "bad_json":
      return "The board couldn't read the setup data. Update the board firmware and try again.";
    case "wifi_failed":
      return "The board couldn't join that Wi-Fi network. Check the name and password.";
    case "server_unreachable":
      return "The board joined Wi-Fi but couldn't reach UniPilot. Check the desk address.";
    case "bad_token":
      return "UniPilot rejected the board's new token. Run setup again.";
    case "nvs_failed":
      return "The board couldn't save its setup. Restart it and try again.";
    case "aborted":
      return "Setup was cancelled. Try again.";
    default:
      return "The board couldn't finish setup. Try again.";
  }
}
