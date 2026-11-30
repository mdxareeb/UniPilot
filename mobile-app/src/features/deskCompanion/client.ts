import { supabase } from "@/lib/supabase";

import { createDeskApi, type DeskApi } from "./api";
import type { ActiveFocusSession } from "./types";

/**
 * The app's wiring of the Desk API.
 *
 * `EXPO_PUBLIC_API_BASE_URL` is public by design (a URL, never a secret).
 * The plaintext device token never reaches this module: it exists only in the
 * pairing sheet's local variables and goes straight over BLE.
 */
const apiBaseUrl = (process.env.EXPO_PUBLIC_API_BASE_URL ?? "").trim();

/** The HTTPS origin or LAN address the ESP32 should call, prefilled in setup. */
export const deskApiPrefill = (
  (process.env.EXPO_PUBLIC_DESK_API_BASE_URL ?? "").trim() || apiBaseUrl
).replace(/\/+$/, "");

export const isDeskApiConfigured = apiBaseUrl !== "" && supabase !== null;

export const deskApi: DeskApi = createDeskApi({
  baseUrl: apiBaseUrl,
  getToken: async () => {
    if (supabase === null) return null;
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? null;
  },
});

/**
 * Read the one active session through the owner's RLS SELECT.
 *
 * The server's one-active index is authoritative; this read exists only so a
 * killed app or a second phone can resume/settle the session instead of
 * stranding it. Writes still go through the Bearer route.
 */
export async function readActiveFocusSession(): Promise<ActiveFocusSession | null> {
  if (supabase === null) return null;
  const { data: userData, error: userError } = await supabase.auth.getUser();
  const userId = userData.user?.id;
  if (userError !== null || userId === undefined) return null;

  const { data, error } = await supabase
    .from("focus_sessions")
    .select(
      "client_session_uuid, planned_minutes, started_at, device_id, trigger_source",
    )
    .eq("user_id", userId)
    .eq("status", "active")
    .maybeSingle();
  if (error !== null || data === null) return null;

  const plannedMinutes = data.planned_minutes;
  const startedAt = Date.parse(data.started_at);
  const triggerSource = data.trigger_source;
  if (
    typeof data.client_session_uuid !== "string" ||
    !Number.isInteger(plannedMinutes) ||
    plannedMinutes < 1 ||
    plannedMinutes > 240 ||
    !Number.isFinite(startedAt) ||
    (triggerSource !== "ble_proximity" &&
      triggerSource !== "hardware_button" &&
      triggerSource !== "mobile_manual" &&
      triggerSource !== "wifi_hotspot")
  ) {
    return null;
  }
  return {
    clientSessionUuid: data.client_session_uuid,
    plannedMinutes,
    startedAt: new Date(startedAt).toISOString(),
    deviceId: data.device_id,
    triggerSource,
  };
}
