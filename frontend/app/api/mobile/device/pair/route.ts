/**
 * POST /api/mobile/device/pair
 *
 * Mints a fresh, one-time device token for a Bearer-authenticated student.
 * Only the SHA-256 hash is stored; the plaintext crosses this response once so
 * the app can write it over the encrypted BLE provisioning link and forget it.
 * Pairing the same board again revokes its previous active tokens atomically.
 */
import { randomBytes } from "node:crypto";

import { authenticateBearer, noStoreJson } from "@/lib/auth/apiAuth";
import { hashDeviceToken } from "@/lib/auth/deviceAuth";
import { createServiceClient } from "@/lib/supabase/service";
import { pairDeskDevice } from "@/lib/data/deskDevices";
import {
  DESK_DEVICE_COPY,
  DESK_PAIR_BODY_MAX_BYTES,
  parsePairDeskBody,
} from "@/lib/data/deskDeviceValues";
import { readJsonBody } from "@/lib/api/readJsonBody";

function deskApiBaseUrl(request: Request): string {
  const configured =
    (process.env.DESK_API_BASE_URL ?? "").trim() ||
    (process.env.NEXT_PUBLIC_SITE_URL ?? "").trim();
  if (configured !== "") {
    try {
      const url = new URL(configured);
      if (url.protocol === "http:" || url.protocol === "https:") {
        return url.origin;
      }
    } catch {
      // Fall through to the request origin.
    }
  }
  try {
    return new URL(request.url).origin;
  } catch {
    return "";
  }
}

export async function POST(request: Request): Promise<Response> {
  const auth = await authenticateBearer(request);
  if (!auth.ok) return auth.response;

  const parsedBody = await readJsonBody(request, DESK_PAIR_BODY_MAX_BYTES, {
    invalid: DESK_DEVICE_COPY.INVALID,
    tooLarge: DESK_DEVICE_COPY.INVALID,
  });
  if (!parsedBody.ok) {
    return noStoreJson({ error: parsedBody.error }, parsedBody.status);
  }

  const parsed = parsePairDeskBody(parsedBody.body);
  if (!parsed.ok) return noStoreJson({ error: parsed.error }, 400);

  let service;
  try {
    service = createServiceClient();
  } catch {
    return noStoreJson({ error: DESK_DEVICE_COPY.UNAVAILABLE }, 503);
  }

  const plaintextToken = randomBytes(32).toString("base64url");
  const tokenHash = hashDeviceToken(plaintextToken);
  const tokenPrefix = plaintextToken.slice(0, 8);

  try {
    const result = await pairDeskDevice(service, {
      userId: auth.user.id,
      deviceUid: parsed.value.deviceUid,
      name: parsed.value.name,
      firmwareVersion: parsed.value.firmwareVersion,
      tokenHash,
      tokenPrefix,
    });
    if (result.status === "conflict") {
      return noStoreJson({ error: DESK_DEVICE_COPY.ALREADY_PAIRED }, 409);
    }
    if (result.status === "error") {
      return noStoreJson({ error: DESK_DEVICE_COPY.UNAVAILABLE }, 500);
    }
    return noStoreJson({
      deviceId: result.deviceId,
      plaintextToken,
      tokenPrefix,
      apiBaseUrl: deskApiBaseUrl(request),
    });
  } catch {
    return noStoreJson({ error: DESK_DEVICE_COPY.UNAVAILABLE }, 500);
  }
}
