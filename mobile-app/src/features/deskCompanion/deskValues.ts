/**
 * Desk API payload vocabulary and the integration-status summary.
 *
 * The server is still the validator; this layer only accepts a complete,
 * well-typed body so a half-parsed device can never render as fact.
 */
import type {
  DeskDevice,
  DeskDevicePatch,
  DeskSnapshot,
  PairBoardResult,
  RecordSessionResult,
} from "./types";

export type DeskIntegrationState =
  | "unknown"
  | "not_configured"
  | "not_paired"
  | "connected"
  | "offline"
  | "error";

export type DeskIntegrationStatus = {
  configured: boolean;
  state: DeskIntegrationState;
  pairedCount: number;
  lastSeenAt: string | null;
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isDeskUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asInt(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function asIsoOrNull(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
}

/** Parse one device; null means the payload is not trustworthy. */
export function parseDeskDevice(value: unknown): DeskDevice | null {
  if (!isRecord(value)) return null;
  const id = value.id;
  const name = value.name;
  const deviceUid = value.deviceUid;
  const firmwareVersion = value.firmwareVersion;
  const focusMinutes = asInt(value.focusMinutes);
  const breakMinutes = asInt(value.breakMinutes);
  const lastSeenAt = asIsoOrNull(value.lastSeenAt);
  const lastTokenUsedAt = asIsoOrNull(value.lastTokenUsedAt);
  if (!isDeskUuid(id)) return null;
  if (typeof name !== "string" || name.trim() === "") return null;
  if (typeof deviceUid !== "string" || deviceUid.trim() === "") return null;
  if (firmwareVersion !== null && typeof firmwareVersion !== "string") return null;
  if (focusMinutes === null || focusMinutes < 5 || focusMinutes > 180) return null;
  if (breakMinutes === null || breakMinutes < 1 || breakMinutes > 60) return null;
  if (lastSeenAt === undefined || lastTokenUsedAt === undefined) return null;
  if (typeof value.connected !== "boolean") return null;
  return {
    id,
    name: name.trim(),
    deviceUid: deviceUid.trim(),
    firmwareVersion,
    autoFocusEnabled: value.autoFocusEnabled === true,
    dndEnabled: value.dndEnabled === true,
    focusMinutes,
    breakMinutes,
    lastSeenAt,
    connected: value.connected,
    tokenPrefix:
      typeof value.tokenPrefix === "string" && value.tokenPrefix !== ""
        ? value.tokenPrefix
        : null,
    lastTokenUsedAt,
  };
}

export function parseDeskSnapshot(json: unknown): DeskSnapshot | null {
  if (!isRecord(json) || !Array.isArray(json.devices)) return null;
  const devices = json.devices
    .map(parseDeskDevice)
    .filter((device): device is DeskDevice => device !== null);
  if (devices.length !== json.devices.length) return null;
  const minutes = asInt(json.todayFocusMinutes);
  const serverTime = asIsoOrNull(json.serverTime);
  if (minutes === null || minutes < 0 || serverTime === null || serverTime === undefined) {
    return null;
  }
  return { devices, todayFocusMinutes: minutes, serverTime };
}

export function parsePairBoardResult(json: unknown): PairBoardResult | null {
  if (!isRecord(json)) return null;
  const deviceId = json.deviceId;
  const plaintextToken = json.plaintextToken;
  const tokenPrefix = json.tokenPrefix;
  const apiBaseUrl = json.apiBaseUrl;
  if (!isDeskUuid(deviceId)) return null;
  if (
    typeof plaintextToken !== "string" ||
    plaintextToken.length < 20 ||
    plaintextToken.length > 128
  ) {
    return null;
  }
  if (typeof tokenPrefix !== "string" || tokenPrefix.length === 0) return null;
  if (apiBaseUrl !== null && apiBaseUrl !== undefined && typeof apiBaseUrl !== "string") {
    return null;
  }
  return {
    deviceId,
    plaintextToken,
    tokenPrefix,
    apiBaseUrl:
      typeof apiBaseUrl === "string" && apiBaseUrl.trim() !== ""
        ? apiBaseUrl.trim().replace(/\/+$/, "")
        : null,
  };
}

export function parseRecordSessionResult(json: unknown): RecordSessionResult | null {
  if (!isRecord(json)) return null;
  const status = json.status;
  const sessionId = json.sessionId;
  if (
    status !== "created" &&
    status !== "updated" &&
    status !== "existing"
  ) {
    return null;
  }
  if (!isDeskUuid(sessionId)) return null;
  return { status, sessionId };
}

/** The 409 body carries the blocking session id, when one exists. */
export function parseActiveSessionId(json: unknown): string | null {
  return isRecord(json) && isDeskUuid(json.activeSessionId)
    ? json.activeSessionId
    : null;
}

/** One honest summary for Home/More/Desk rows. */
export function deskIntegrationStatus(
  snapshot: DeskSnapshot | null,
  options: { configured: boolean; error?: boolean } = { configured: false },
): DeskIntegrationStatus {
  if (!options.configured) {
    return {
      configured: false,
      state: "not_configured",
      pairedCount: 0,
      lastSeenAt: null,
    };
  }
  if (options.error === true) {
    return {
      configured: true,
      state: "error",
      pairedCount: 0,
      lastSeenAt: null,
    };
  }
  if (snapshot === null) {
    return {
      configured: true,
      state: "unknown",
      pairedCount: 0,
      lastSeenAt: null,
    };
  }
  const seen = snapshot.devices
    .map((device) => device.lastSeenAt)
    .filter((value): value is string => value !== null)
    .sort();
  const lastSeenAt = seen.length === 0 ? null : seen[seen.length - 1];
  if (snapshot.devices.length === 0) {
    return {
      configured: true,
      state: "not_paired",
      pairedCount: 0,
      lastSeenAt: null,
    };
  }
  return {
    configured: true,
    state: snapshot.devices.some((device) => device.connected)
      ? "connected"
      : "offline",
    pairedCount: snapshot.devices.length,
    lastSeenAt,
  };
}

/** The five mutable settings, in the API's camelCase shape. */
export function sanitizeDevicePatch(patch: DeskDevicePatch): DeskDevicePatch {
  const next: DeskDevicePatch = {};
  if (patch.name !== undefined) next.name = patch.name.trim().slice(0, 60);
  if (patch.autoFocusEnabled !== undefined) {
    next.autoFocusEnabled = patch.autoFocusEnabled === true;
  }
  if (patch.dndEnabled !== undefined) next.dndEnabled = patch.dndEnabled === true;
  if (patch.focusMinutes !== undefined && Number.isInteger(patch.focusMinutes)) {
    next.focusMinutes = Math.min(180, Math.max(5, patch.focusMinutes));
  }
  if (patch.breakMinutes !== undefined && Number.isInteger(patch.breakMinutes)) {
    next.breakMinutes = Math.min(60, Math.max(1, patch.breakMinutes));
  }
  return next;
}

export function deviceConnectionLabel(device: DeskDevice): string {
  return device.connected ? "Connected" : "Offline";
}

/** "45m today" without ever showing a made-up number. */
export function focusTodayLabel(minutes: number): string {
  if (minutes <= 0) return "No focus yet today";
  return minutes === 1 ? "1 focus minute today" : `${minutes} focus minutes today`;
}
