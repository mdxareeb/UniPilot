/**
 * Bearer client for the Desk Companion mobile routes.
 *
 * The Supabase access token is the only credential; the device token minted by
 * `/pair` is returned to the caller and never kept here. Every server error
 * arrives as copy safe to show, and this layer adds its own only when the
 * server said nothing useful.
 */
import {
  parseActiveSessionId,
  parseDeskSnapshot,
  parsePairBoardResult,
  parseRecordSessionResult,
  parseDeskDevice,
} from "./deskValues";
import type {
  DeskDevice,
  DeskDevicePatch,
  DeskSnapshot,
  FocusSessionDraft,
  PairBoardResult,
  RecordSessionResult,
} from "./types";

export type DeskApiErrorKind =
  | "unconfigured"
  | "unauthorized"
  | "onboarding"
  | "invalid"
  | "already_paired"
  | "active_conflict"
  | "not_found"
  | "rate_limited"
  | "server"
  | "network";

export class DeskApiError extends Error {
  readonly kind: DeskApiErrorKind;
  readonly status: number | null;
  readonly activeSessionId: string | null;

  constructor(
    kind: DeskApiErrorKind,
    message: string,
    status: number | null = null,
    activeSessionId: string | null = null,
  ) {
    super(message);
    this.name = "DeskApiError";
    this.kind = kind;
    this.status = status;
    this.activeSessionId = activeSessionId;
  }
}

export const DESK_API_COPY = {
  UNCONFIGURED:
    "This build isn't connected to the UniPilot server, so the desk can't load.",
  UNAUTHORIZED: "Sign in again to continue.",
  ONBOARDING: "Finish setting up your account first.",
  NETWORK: "Couldn't reach UniPilot. Check your connection and try again.",
  SERVER: "Something went wrong on our side. Try again in a moment.",
  INVALID: "That desk request wasn't valid. Check the details and try again.",
  ALREADY_PAIRED:
    "This board is already paired to another UniPilot account. Unpair it there first.",
  ACTIVE_CONFLICT: "A focus session is already running.",
  NOT_FOUND: "That desk isn't available.",
  RATE_LIMITED: "The desk is checking in too quickly. Try again in a moment.",
  BAD_RESPONSE: "UniPilot sent something unexpected. Try again.",
} as const;

export type DeskApiDeps = {
  /** `EXPO_PUBLIC_API_BASE_URL`, no trailing slash needed. */
  baseUrl: string;
  getToken: () => Promise<string | null>;
  fetch?: typeof fetch;
};

export type DeskApi = {
  getSnapshot: () => Promise<DeskSnapshot>;
  pairBoard: (input: {
    deviceUid: string;
    name: string;
    firmwareVersion: string | null;
  }) => Promise<PairBoardResult>;
  updateDevice: (id: string, patch: DeskDevicePatch) => Promise<DeskDevice>;
  deleteDevice: (id: string) => Promise<void>;
  recordSession: (draft: FocusSessionDraft) => Promise<RecordSessionResult>;
};

const ROOT = "/api/mobile";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function serverMessage(json: unknown): string | null {
  if (!isRecord(json) || typeof json.error !== "string") return null;
  const text = json.error.trim();
  return text === "" ? null : text;
}

export function createDeskApi(deps: DeskApiDeps): DeskApi {
  const base = deps.baseUrl.trim().replace(/\/+$/, "");
  const doFetch = deps.fetch ?? fetch;

  async function call(
    path: string,
    init: { method: "GET" | "POST" | "PATCH" | "DELETE"; body?: unknown },
    conflictKind: "already_paired" | "active_conflict",
  ): Promise<{ status: number; json: unknown }> {
    if (base === "") {
      throw new DeskApiError("unconfigured", DESK_API_COPY.UNCONFIGURED);
    }
    const token = await deps.getToken();
    if (token === null || token === "") {
      throw new DeskApiError("unauthorized", DESK_API_COPY.UNAUTHORIZED);
    }

    let response: Response;
    try {
      response = await doFetch(`${base}${ROOT}${path}`, {
        method: init.method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          ...(init.body === undefined
            ? null
            : { "Content-Type": "application/json" }),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      });
    } catch {
      throw new DeskApiError("network", DESK_API_COPY.NETWORK);
    }

    let json: unknown = null;
    try {
      json = await response.json();
    } catch {
      json = null;
    }
    if (!response.ok) {
      throw mapFailure(response.status, json, conflictKind);
    }
    return { status: response.status, json };
  }

  return {
    async getSnapshot() {
      const { json } = await call("/device", { method: "GET" }, "already_paired");
      const snapshot = parseDeskSnapshot(json);
      if (snapshot === null) {
        throw new DeskApiError("server", DESK_API_COPY.BAD_RESPONSE);
      }
      return snapshot;
    },

    async pairBoard(input) {
      const { json } = await call(
        "/device/pair",
        {
          method: "POST",
          body: {
            deviceUid: input.deviceUid,
            name: input.name,
            firmwareVersion: input.firmwareVersion,
          },
        },
        "already_paired",
      );
      const result = parsePairBoardResult(json);
      if (result === null) {
        throw new DeskApiError("server", DESK_API_COPY.BAD_RESPONSE);
      }
      return result;
    },

    async updateDevice(id, patch) {
      const { json } = await call(
        `/device/${encodeURIComponent(id)}`,
        { method: "PATCH", body: patch },
        "already_paired",
      );
      const device = isRecord(json) ? parseDeskDevice(json.device) : null;
      if (device === null) {
        throw new DeskApiError("server", DESK_API_COPY.BAD_RESPONSE);
      }
      return device;
    },

    async deleteDevice(id) {
      await call(`/device/${encodeURIComponent(id)}`, { method: "DELETE" }, "already_paired");
    },

    async recordSession(draft) {
      const { json } = await call(
        "/focus/sessions",
        { method: "POST", body: draft },
        "active_conflict",
      );
      const result = parseRecordSessionResult(json);
      if (result === null) {
        throw new DeskApiError("server", DESK_API_COPY.BAD_RESPONSE);
      }
      return result;
    },
  };
}

export function mapFailure(
  status: number,
  json: unknown,
  conflictKind: "already_paired" | "active_conflict",
): DeskApiError {
  const message = serverMessage(json);
  switch (status) {
    case 400:
      return new DeskApiError("invalid", message ?? DESK_API_COPY.INVALID, status);
    case 401:
      return new DeskApiError("unauthorized", DESK_API_COPY.UNAUTHORIZED, status);
    case 403:
      return new DeskApiError("onboarding", message ?? DESK_API_COPY.ONBOARDING, status);
    case 404:
      return new DeskApiError("not_found", message ?? DESK_API_COPY.NOT_FOUND, status);
    case 409:
      return new DeskApiError(
        conflictKind,
        message ??
          (conflictKind === "active_conflict"
            ? DESK_API_COPY.ACTIVE_CONFLICT
            : DESK_API_COPY.ALREADY_PAIRED),
        status,
        parseActiveSessionId(json),
      );
    case 429:
      return new DeskApiError("rate_limited", message ?? DESK_API_COPY.RATE_LIMITED, status);
    default:
      return new DeskApiError("server", message ?? DESK_API_COPY.SERVER, status);
  }
}
