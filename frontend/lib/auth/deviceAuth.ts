/**
 * Device-token authentication for the ESP32's two routes.
 *
 * The board holds a 32-byte random token in NVS. Only its SHA-256 hash is
 * stored in `device_tokens`, so a database dump cannot be replayed as a token.
 * A valid token resolves to exactly one device and user; the user id is never
 * accepted from the request body.
 *
 * Unknown, malformed, revoked and dangling tokens intentionally produce the
 * same 401. Summary polling is rate-limited by `last_used_at`; the route does
 * the same 10-second check after this helper returns.
 */
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

import { createServiceClient } from "@/lib/supabase/service";
import type { Database } from "@/lib/supabase/database.types";
import {
  DESK_DEVICE_COPY,
  DESK_SUMMARY_MIN_INTERVAL_MS,
  DESK_TOKEN_MAX_LENGTH,
  DESK_TOKEN_MIN_LENGTH,
  TOKEN_HASH_PATTERN,
} from "@/lib/data/deskDeviceValues";

export type DeviceServiceClient = SupabaseClient<Database>;

export type DeviceAuthResult =
  | {
      ok: true;
      service: DeviceServiceClient;
      tokenId: string;
      deviceId: string;
      userId: string;
      lastUsedAt: string | null;
    }
  | { ok: false; response: Response };

const NO_STORE = { "Cache-Control": "no-store" } as const;

function fail(status: 401 | 503, error: string): DeviceAuthResult {
  return {
    ok: false,
    response: Response.json({ error }, { status, headers: NO_STORE }),
  };
}

export function unauthorizedDevice(): Response {
  return Response.json(
    { error: "The desk token is invalid or revoked." },
    { status: 401, headers: NO_STORE },
  );
}

export function deviceRateLimited(retryAfterSeconds: number): Response {
  return Response.json(
    {
      error: DESK_DEVICE_COPY.RATE_LIMITED,
      retryAfterSeconds,
    },
    {
      status: 429,
      headers: {
        ...NO_STORE,
        "Retry-After": String(Math.max(1, retryAfterSeconds)),
      },
    },
  );
}

export function readDeviceToken(headers: Headers): string | null {
  const raw = headers.get("x-device-token");
  if (raw === null) return null;
  const token = raw.trim();
  if (
    token.length < DESK_TOKEN_MIN_LENGTH ||
    token.length > DESK_TOKEN_MAX_LENGTH ||
    !/^[A-Za-z0-9_-]+$/.test(token)
  ) {
    return null;
  }
  return token;
}

export function hashDeviceToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function isTokenHash(value: unknown): value is string {
  return typeof value === "string" && TOKEN_HASH_PATTERN.test(value);
}

export async function authenticateDeviceToken(
  request: Request,
): Promise<DeviceAuthResult> {
  const token = readDeviceToken(request.headers);
  if (token === null) return fail(401, "The desk token is invalid or revoked.");

  let service: DeviceServiceClient;
  try {
    service = createServiceClient();
  } catch {
    return fail(503, DESK_DEVICE_COPY.UNAVAILABLE);
  }

  const { data: tokenRow, error: tokenError } = await service
    .from("device_tokens")
    .select("id, device_id, user_id, last_used_at, revoked_at")
    .eq("token_hash", hashDeviceToken(token))
    .maybeSingle();
  if (tokenError) return fail(503, DESK_DEVICE_COPY.UNAVAILABLE);
  if (!tokenRow || tokenRow.revoked_at !== null) {
    return fail(401, "The desk token is invalid or revoked.");
  }

  const { data: device, error: deviceError } = await service
    .from("desk_devices")
    .select("id, user_id")
    .eq("id", tokenRow.device_id)
    .maybeSingle();
  if (deviceError) return fail(503, DESK_DEVICE_COPY.UNAVAILABLE);
  if (!device || device.user_id !== tokenRow.user_id) {
    return fail(401, "The desk token is invalid or revoked.");
  }

  return {
    ok: true,
    service,
    tokenId: tokenRow.id,
    deviceId: tokenRow.device_id,
    userId: tokenRow.user_id,
    lastUsedAt: tokenRow.last_used_at,
  };
}

/** Seconds until the next allowed summary poll; null means allowed now. */
export function summaryRetryAfterSeconds(
  lastUsedAt: string | null,
  now = Date.now(),
): number | null {
  if (lastUsedAt === null) return null;
  const last = Date.parse(lastUsedAt);
  if (!Number.isFinite(last)) return null;
  const remaining = DESK_SUMMARY_MIN_INTERVAL_MS - (now - last);
  return remaining > 0 ? Math.ceil(remaining / 1_000) : null;
}

/** Best-effort liveness stamps. A failed stamp must not hide the response. */
export async function touchDeviceToken(
  service: DeviceServiceClient,
  tokenId: string,
  deviceId: string,
): Promise<void> {
  const now = new Date().toISOString();
  await Promise.all([
    service.from("device_tokens").update({ last_used_at: now }).eq("id", tokenId),
    service.from("desk_devices").update({ last_seen_at: now }).eq("id", deviceId),
  ]);
}
