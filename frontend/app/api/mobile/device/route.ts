/**
 * GET /api/mobile/device
 *
 * The owner's paired desk boards, settings, liveness and today's completed
 * focus minutes. Token material is never returned; only the display prefix
 * and last-use timestamp are exposed.
 */
import { authenticateBearer, noStoreJson } from "@/lib/auth/apiAuth";
import { createServiceClient } from "@/lib/supabase/service";
import { getMobileDeskSnapshot } from "@/lib/data/deskDevices";
import { DESK_DEVICE_COPY } from "@/lib/data/deskDeviceValues";

export async function GET(request: Request): Promise<Response> {
  const auth = await authenticateBearer(request);
  if (!auth.ok) return auth.response;

  let service;
  try {
    service = createServiceClient();
  } catch {
    return noStoreJson({ error: DESK_DEVICE_COPY.UNAVAILABLE }, 503);
  }

  try {
    const snapshot = await getMobileDeskSnapshot(
      auth.user.client,
      service,
      auth.user.id,
    );
    return noStoreJson({
      devices: snapshot.devices,
      todayFocusMinutes: snapshot.todayFocusMinutes,
      serverTime: new Date().toISOString(),
    });
  } catch {
    return noStoreJson({ error: DESK_DEVICE_COPY.UNAVAILABLE }, 503);
  }
}
