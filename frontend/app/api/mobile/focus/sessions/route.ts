/**
 * POST /api/mobile/focus/sessions
 *
 * Manual focus blocks from the phone. Writes are service-role only, while the
 * owner can read them through RLS. The same client_session_uuid contract as
 * the ESP32 route makes a retried request idempotent; one-active-session is
 * enforced by the database's partial unique index.
 */
import { authenticateBearer, noStoreJson } from "@/lib/auth/apiAuth";
import { createServiceClient } from "@/lib/supabase/service";
import { recordFocusSession } from "@/lib/data/deskDevices";
import {
  DESK_BODY_MAX_BYTES,
  DESK_DEVICE_COPY,
  parseFocusSessionBody,
} from "@/lib/data/deskDeviceValues";
import { readJsonBody } from "@/lib/api/readJsonBody";

export async function POST(request: Request): Promise<Response> {
  const auth = await authenticateBearer(request);
  if (!auth.ok) return auth.response;

  const parsedBody = await readJsonBody(request, DESK_BODY_MAX_BYTES, {
    invalid: DESK_DEVICE_COPY.INVALID,
    tooLarge: DESK_DEVICE_COPY.INVALID,
  });
  if (!parsedBody.ok) {
    return noStoreJson({ error: parsedBody.error }, parsedBody.status);
  }

  const parsed = parseFocusSessionBody(parsedBody.body, {
    allowedTriggers: ["mobile_manual"],
    forcedTriggerSource: "mobile_manual",
  });
  if (!parsed.ok) return noStoreJson({ error: parsed.error }, 400);

  let service;
  try {
    service = createServiceClient();
  } catch {
    return noStoreJson({ error: DESK_DEVICE_COPY.UNAVAILABLE }, 503);
  }

  try {
    const result = await recordFocusSession(
      service,
      auth.user.id,
      parsed.value,
    );
    if (result.status === "invalid_link") {
      return noStoreJson({ error: DESK_DEVICE_COPY.INVALID_LINK }, 404);
    }
    if (result.status === "active_conflict") {
      return noStoreJson(
        {
          error: DESK_DEVICE_COPY.ACTIVE_EXISTS,
          activeSessionId: result.sessionId,
        },
        409,
      );
    }
    return noStoreJson({
      status: result.status,
      sessionId: result.sessionId,
      serverTime: new Date().toISOString(),
    });
  } catch {
    return noStoreJson({ error: DESK_DEVICE_COPY.UNAVAILABLE }, 503);
  }
}
