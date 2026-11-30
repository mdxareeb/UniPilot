/**
 * POST /api/device/sessions
 *
 * The ESP32 logs a completed or abandoned Pomodoro block with its device token.
 * The token supplies the user and board; the body cannot choose either. The
 * client UUID makes a retry idempotent, and one-active-session enforcement is
 * shared with the mobile route.
 */
import { noStoreJson } from "@/lib/auth/apiAuth";
import {
  authenticateDeviceToken,
  touchDeviceToken,
} from "@/lib/auth/deviceAuth";
import { recordFocusSession } from "@/lib/data/deskDevices";
import {
  DESK_BODY_MAX_BYTES,
  DESK_DEVICE_COPY,
  parseFocusSessionBody,
} from "@/lib/data/deskDeviceValues";
import { readJsonBody } from "@/lib/api/readJsonBody";

export async function POST(request: Request): Promise<Response> {
  const auth = await authenticateDeviceToken(request);
  if (!auth.ok) return auth.response;

  const parsedBody = await readJsonBody(request, DESK_BODY_MAX_BYTES, {
    invalid: DESK_DEVICE_COPY.INVALID,
    tooLarge: DESK_DEVICE_COPY.INVALID,
  });
  if (!parsedBody.ok) {
    return noStoreJson({ error: parsedBody.error }, parsedBody.status);
  }

  const parsed = parseFocusSessionBody(parsedBody.body, {
    allowedTriggers: ["hardware_button", "ble_proximity", "wifi_hotspot"],
    forcedDeviceId: auth.deviceId,
  });
  if (!parsed.ok) {
    return noStoreJson({ error: parsed.error }, 400);
  }

  try {
    const result = await recordFocusSession(
      auth.service,
      auth.userId,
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
    await touchDeviceToken(auth.service, auth.tokenId, auth.deviceId);
    return noStoreJson({
      status: result.status,
      sessionId: result.sessionId,
      serverTime: new Date().toISOString(),
    });
  } catch {
    return noStoreJson({ error: DESK_DEVICE_COPY.UNAVAILABLE }, 503);
  }
}
