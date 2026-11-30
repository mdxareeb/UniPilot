/**
 * Desk Companion's pure request vocabulary.
 *
 * Routes, the Playwright contract and the mobile client share these bounds so
 * a malformed device/session payload is rejected before it reaches Postgres.
 * The database repeats every check; this layer exists for fast 400/404/409
 * answers and one source of user-facing copy.
 */

export const DESK_DEVICE_COPY = {
  INVALID: "That desk request isn't valid. Check the details and try again.",
  INVALID_DEVICE: "That desk isn't available.",
  INVALID_LINK: "That course or task isn't available.",
  ALREADY_PAIRED:
    "This board is already paired to another UniPilot account. Unpair it there first.",
  ACTIVE_EXISTS: "A focus session is already running.",
  RATE_LIMITED: "The desk is checking in too quickly. Try again in a moment.",
  UNAVAILABLE: "The desk service is temporarily unavailable. Try again.",
  SESSION_CREATED: "Focus session saved.",
  SESSION_EXISTING: "Focus session already saved.",
} as const;

export const DESK_TOKEN_MIN_LENGTH = 20;
export const DESK_TOKEN_MAX_LENGTH = 128;
export const DESK_SUMMARY_MIN_INTERVAL_MS = 10_000;
export const DESK_CONNECTED_WINDOW_MS = 120_000;
export const DESK_BODY_MAX_BYTES = 4_096;
export const DESK_PAIR_BODY_MAX_BYTES = 1_024;

export const DEVICE_UID_PATTERN = /^[A-Za-z0-9:_-]{1,64}$/;
export const TOKEN_HASH_PATTERN = /^[0-9a-f]{64}$/;
export const TOKEN_PREFIX_PATTERN = /^[A-Za-z0-9_-]{8}$/;
export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type FocusSessionStatus = "active" | "completed" | "abandoned";
export type FocusTriggerSource =
  | "ble_proximity"
  | "hardware_button"
  | "mobile_manual"
  | "wifi_hotspot";

export type FocusSessionDraft = {
  clientSessionUuid: string;
  plannedMinutes: number;
  actualMinutes: number | null;
  status: FocusSessionStatus;
  startedAt: string;
  endedAt: string | null;
  subjectId: string | null;
  taskId: string | null;
  deviceId: string | null;
  triggerSource: FocusTriggerSource;
};

export type PairDeskDraft = {
  deviceUid: string;
  name: string;
  firmwareVersion: string | null;
};

export type DeskDevicePatch = {
  name?: string;
  auto_focus_enabled?: boolean;
  dnd_enabled?: boolean;
  focus_minutes?: number;
  break_minutes?: number;
};

type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

export function normalizeDeviceUid(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const uid = value.trim().toUpperCase();
  return DEVICE_UID_PATTERN.test(uid) ? uid : null;
}

export function isDeviceId(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

export function parsePairDeskBody(body: unknown): ParseResult<PairDeskDraft> {
  const record = asRecord(body);
  const deviceUid = normalizeDeviceUid(record.deviceUid);
  if (deviceUid === null) {
    return { ok: false, error: DESK_DEVICE_COPY.INVALID };
  }
  const rawName = record.name;
  if (rawName !== undefined && typeof rawName !== "string") {
    return { ok: false, error: DESK_DEVICE_COPY.INVALID };
  }
  const name =
    typeof rawName === "string" && rawName.trim() !== ""
      ? rawName.trim().slice(0, 60)
      : "UniPilot Desk Node";
  const rawFirmware = record.firmwareVersion;
  if (rawFirmware !== undefined && rawFirmware !== null && typeof rawFirmware !== "string") {
    return { ok: false, error: DESK_DEVICE_COPY.INVALID };
  }
  const firmware =
    typeof rawFirmware === "string" && rawFirmware.trim() !== ""
      ? rawFirmware.trim().slice(0, 32)
      : null;
  return { ok: true, value: { deviceUid, name, firmwareVersion: firmware } };
}

const PATCH_KEYS = new Set([
  "name",
  "autoFocusEnabled",
  "dndEnabled",
  "focusMinutes",
  "breakMinutes",
]);

export function parseDeskDevicePatch(
  body: unknown,
): ParseResult<DeskDevicePatch> {
  const record = asRecord(body);
  const keys = Object.keys(record);
  if (keys.length === 0 || keys.some((key) => !PATCH_KEYS.has(key))) {
    return { ok: false, error: DESK_DEVICE_COPY.INVALID };
  }

  const patch: DeskDevicePatch = {};
  if ("name" in record) {
    if (typeof record.name !== "string") {
      return { ok: false, error: DESK_DEVICE_COPY.INVALID };
    }
    const name = record.name.trim();
    if (name.length < 1 || name.length > 60) {
      return { ok: false, error: DESK_DEVICE_COPY.INVALID };
    }
    patch.name = name;
  }
  if ("autoFocusEnabled" in record) {
    if (typeof record.autoFocusEnabled !== "boolean") {
      return { ok: false, error: DESK_DEVICE_COPY.INVALID };
    }
    patch.auto_focus_enabled = record.autoFocusEnabled;
  }
  if ("dndEnabled" in record) {
    if (typeof record.dndEnabled !== "boolean") {
      return { ok: false, error: DESK_DEVICE_COPY.INVALID };
    }
    patch.dnd_enabled = record.dndEnabled;
  }
  if ("focusMinutes" in record) {
    const value = record.focusMinutes;
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < 5 ||
      value > 180
    ) {
      return { ok: false, error: DESK_DEVICE_COPY.INVALID };
    }
    patch.focus_minutes = value;
  }
  if ("breakMinutes" in record) {
    const value = record.breakMinutes;
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < 1 ||
      value > 60
    ) {
      return { ok: false, error: DESK_DEVICE_COPY.INVALID };
    }
    patch.break_minutes = value;
  }

  return { ok: true, value: patch };
}

function parseIso(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed).toISOString();
}

function parseOptionalUuid(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === "") return null;
  return isDeviceId(value) ? value : undefined;
}

export function parseFocusSessionBody(
  body: unknown,
  options: {
    allowedTriggers: readonly FocusTriggerSource[];
    forcedTriggerSource?: FocusTriggerSource;
    forcedDeviceId?: string | null;
  },
): ParseResult<FocusSessionDraft> {
  const record = asRecord(body);
  const clientSessionUuid = record.clientSessionUuid;
  if (!isDeviceId(clientSessionUuid)) {
    return { ok: false, error: DESK_DEVICE_COPY.INVALID };
  }

  const plannedMinutes = record.plannedMinutes;
  if (
    typeof plannedMinutes !== "number" ||
    !Number.isInteger(plannedMinutes) ||
    plannedMinutes < 1 ||
    plannedMinutes > 240
  ) {
    return { ok: false, error: DESK_DEVICE_COPY.INVALID };
  }

  const status = record.status;
  if (status !== "active" && status !== "completed" && status !== "abandoned") {
    return { ok: false, error: DESK_DEVICE_COPY.INVALID };
  }

  const startedAt = parseIso(record.startedAt);
  if (startedAt === null) {
    return { ok: false, error: DESK_DEVICE_COPY.INVALID };
  }
  const endedAtRaw = record.endedAt;
  const endedAt = endedAtRaw === undefined || endedAtRaw === null
    ? null
    : parseIso(endedAtRaw);
  if (endedAtRaw !== undefined && endedAtRaw !== null && endedAt === null) {
    return { ok: false, error: DESK_DEVICE_COPY.INVALID };
  }
  if (endedAt !== null && Date.parse(endedAt) < Date.parse(startedAt)) {
    return { ok: false, error: DESK_DEVICE_COPY.INVALID };
  }

  let actualMinutes: number | null = null;
  if (record.actualMinutes !== undefined && record.actualMinutes !== null) {
    const value = record.actualMinutes;
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < 0 ||
      value > 240
    ) {
      return { ok: false, error: DESK_DEVICE_COPY.INVALID };
    }
    actualMinutes = value;
  }
  if (status === "active" && (actualMinutes !== null || endedAt !== null)) {
    return { ok: false, error: DESK_DEVICE_COPY.INVALID };
  }
  if (status === "completed" && (actualMinutes === null || endedAt === null)) {
    return { ok: false, error: DESK_DEVICE_COPY.INVALID };
  }

  const subjectId = parseOptionalUuid(record.subjectId);
  const taskId = parseOptionalUuid(record.taskId);
  if (subjectId === undefined || taskId === undefined) {
    return { ok: false, error: DESK_DEVICE_COPY.INVALID };
  }

  const forcedDeviceId = options.forcedDeviceId;
  const rawDeviceId = forcedDeviceId === undefined ? record.deviceId : forcedDeviceId;
  const deviceId =
    rawDeviceId === undefined || rawDeviceId === null || rawDeviceId === ""
      ? null
      : parseOptionalUuid(rawDeviceId);
  if (deviceId === undefined) {
    return { ok: false, error: DESK_DEVICE_COPY.INVALID };
  }

  const forcedTrigger = options.forcedTriggerSource;
  const rawTrigger = forcedTrigger ?? record.triggerSource ?? "mobile_manual";
  if (
    (rawTrigger !== "ble_proximity" &&
      rawTrigger !== "hardware_button" &&
      rawTrigger !== "mobile_manual" &&
      rawTrigger !== "wifi_hotspot") ||
    !options.allowedTriggers.includes(rawTrigger)
  ) {
    return { ok: false, error: DESK_DEVICE_COPY.INVALID };
  }
  const triggerSource: FocusTriggerSource = rawTrigger;

  return {
    ok: true,
    value: {
      clientSessionUuid,
      plannedMinutes,
      actualMinutes,
      status,
      startedAt,
      endedAt,
      subjectId,
      taskId,
      deviceId,
      triggerSource,
    },
  };
}
