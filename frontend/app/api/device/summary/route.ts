/**
 * GET /api/device/summary
 *
 * The ESP32's tiny poll: device token in `X-Device-Token`, no task titles or
 * personal content. The token resolves to one user/device; the service-only
 * `device_summary` RPC computes the next deadline and today's open count.
 */
import { noStoreJson } from "@/lib/auth/apiAuth";
import {
  authenticateDeviceToken,
  deviceRateLimited,
  summaryRetryAfterSeconds,
  touchDeviceToken,
  unauthorizedDevice,
} from "@/lib/auth/deviceAuth";
import { getDeviceSummary } from "@/lib/data/deskDevices";
import { DESK_DEVICE_COPY } from "@/lib/data/deskDeviceValues";

export async function GET(request: Request): Promise<Response> {
  const auth = await authenticateDeviceToken(request);
  if (!auth.ok) return auth.response;

  const retryAfter = summaryRetryAfterSeconds(auth.lastUsedAt);
  if (retryAfter !== null) return deviceRateLimited(retryAfter);

  try {
    const summary = await getDeviceSummary(auth.service, auth.deviceId);
    if (summary === null) return unauthorizedDevice();
    await touchDeviceToken(auth.service, auth.tokenId, auth.deviceId);
    return noStoreJson(summary);
  } catch {
    return noStoreJson({ error: DESK_DEVICE_COPY.UNAVAILABLE }, 503);
  }
}
