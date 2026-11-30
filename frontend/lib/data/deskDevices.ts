/**
 * Desk Companion data layer.
 *
 * Bearer routes use the caller's RLS-scoped client for device reads/settings
 * and the service client for token metadata, summary RPCs and server-written
 * focus sessions. Device routes pass the device id from the hashed token; no
 * request body can select another user's device.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/supabase/database.types";
import {
  DESK_CONNECTED_WINDOW_MS,
  DESK_DEVICE_COPY,
  type DeskDevicePatch,
  type FocusSessionDraft,
} from "./deskDeviceValues";
import type { DeviceServiceClient } from "@/lib/auth/deviceAuth";

type Client = SupabaseClient<Database>;
type DeviceRow = Database["public"]["Tables"]["desk_devices"]["Row"];
type DeviceViewRow = Pick<
  DeviceRow,
  | "id"
  | "name"
  | "device_uid"
  | "firmware_version"
  | "auto_focus_enabled"
  | "dnd_enabled"
  | "focus_minutes"
  | "break_minutes"
  | "last_seen_at"
>;

export type PairDeskResult =
  | { status: "ok"; deviceId: string }
  | { status: "conflict" }
  | { status: "error" };

export type DeskDeviceView = {
  id: string;
  name: string;
  deviceUid: string;
  firmwareVersion: string | null;
  autoFocusEnabled: boolean;
  dndEnabled: boolean;
  focusMinutes: number;
  breakMinutes: number;
  lastSeenAt: string | null;
  connected: boolean;
  tokenPrefix: string | null;
  lastTokenUsedAt: string | null;
};

export type MobileDeskSnapshot = {
  devices: DeskDeviceView[];
  todayFocusMinutes: number;
};

export type DeviceSummary = {
  focusMinutes: number;
  breakMinutes: number;
  autoFocusEnabled: boolean;
  dndEnabled: boolean;
  hasUrgentDeadline: boolean;
  nextDueInMinutes: number | null;
  todayPendingCount: number;
  serverTime: string;
};

export type RecordFocusResult =
  | { status: "created" | "updated" | "existing"; sessionId: string }
  | { status: "active_conflict"; sessionId: string | null }
  | { status: "invalid_link" };

function deviceView(
  row: DeviceViewRow,
  token: { token_prefix: string; last_used_at: string | null } | null,
  now: number,
): DeskDeviceView {
  const seen = row.last_seen_at ? Date.parse(row.last_seen_at) : NaN;
  return {
    id: row.id,
    name: row.name,
    deviceUid: row.device_uid,
    firmwareVersion: row.firmware_version,
    autoFocusEnabled: row.auto_focus_enabled,
    dndEnabled: row.dnd_enabled,
    focusMinutes: row.focus_minutes,
    breakMinutes: row.break_minutes,
    lastSeenAt: row.last_seen_at,
    connected: Number.isFinite(seen) && now - seen <= DESK_CONNECTED_WINDOW_MS,
    tokenPrefix: token?.token_prefix ?? null,
    lastTokenUsedAt: token?.last_used_at ?? null,
  };
}

export async function pairDeskDevice(
  service: DeviceServiceClient,
  input: {
    userId: string;
    deviceUid: string;
    name: string;
    firmwareVersion: string | null;
    tokenHash: string;
    tokenPrefix: string;
  },
): Promise<PairDeskResult> {
  const { data, error } = await service.rpc("pair_desk_device", {
    p_user_id: input.userId,
    p_device_uid: input.deviceUid,
    p_name: input.name,
    p_firmware_version: input.firmwareVersion ?? "",
    p_token_hash: input.tokenHash,
    p_token_prefix: input.tokenPrefix,
  });
  if (error) return { status: "error" };
  if (data === null) return { status: "conflict" };
  return { status: "ok", deviceId: data };
}

export async function getMobileDeskSnapshot(
  client: Client,
  service: DeviceServiceClient,
  userId: string,
  now = Date.now(),
): Promise<MobileDeskSnapshot> {
  const { data: devices, error: devicesError } = await client
    .from("desk_devices")
    .select(
      "id, name, device_uid, firmware_version, auto_focus_enabled, dnd_enabled, focus_minutes, break_minutes, last_seen_at",
    )
    .eq("user_id", userId)
    .order("created_at", { ascending: true })
    .limit(50);
  if (devicesError) throw new Error("Failed to load desk devices.");

  const { data: tokens, error: tokensError } = await service
    .from("device_tokens")
    .select("device_id, token_prefix, last_used_at")
    .eq("user_id", userId)
    .is("revoked_at", null)
    .order("created_at", { ascending: false });
  if (tokensError) throw new Error("Failed to load device tokens.");

  const tokenByDevice = new Map<
    string,
    { token_prefix: string; last_used_at: string | null }
  >();
  for (const token of tokens ?? []) {
    if (!tokenByDevice.has(token.device_id)) {
      tokenByDevice.set(token.device_id, {
        token_prefix: token.token_prefix,
        last_used_at: token.last_used_at,
      });
    }
  }

  const { data: minutes, error: minutesError } = await service.rpc(
    "focus_today_minutes",
    { p_user_id: userId },
  );
  if (minutesError) throw new Error("Failed to load focus minutes.");

  return {
    devices: (devices ?? []).map((row) =>
      deviceView(row, tokenByDevice.get(row.id) ?? null, now),
    ),
    todayFocusMinutes: typeof minutes === "number" ? minutes : 0,
  };
}

export async function updateDeskDevice(
  client: Client,
  userId: string,
  deviceId: string,
  patch: DeskDevicePatch,
): Promise<DeskDeviceView | null> {
  const { data, error } = await client
    .from("desk_devices")
    .update(patch)
    .eq("id", deviceId)
    .eq("user_id", userId)
    .select(
      "id, name, device_uid, firmware_version, auto_focus_enabled, dnd_enabled, focus_minutes, break_minutes, last_seen_at",
    )
    .maybeSingle();
  if (error) throw new Error("Failed to update the desk device.");
  if (data === null) return null;
  return deviceView(data, null, Date.now());
}

export async function deleteDeskDevice(
  client: Client,
  userId: string,
  deviceId: string,
): Promise<boolean> {
  const { data, error } = await client
    .from("desk_devices")
    .delete()
    .eq("id", deviceId)
    .eq("user_id", userId)
    .select("id")
    .maybeSingle();
  if (error) throw new Error("Failed to delete the desk device.");
  return data !== null;
}

export async function getDeviceSummary(
  service: DeviceServiceClient,
  deviceId: string,
): Promise<DeviceSummary | null> {
  const { data, error } = await service.rpc("device_summary", {
    p_device_id: deviceId,
  });
  if (error) throw new Error("Failed to load the device summary.");
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return null;
  }
  const record = data as Record<string, unknown>;
  const focusMinutes = record.focusMinutes;
  const breakMinutes = record.breakMinutes;
  const autoFocusEnabled = record.autoFocusEnabled;
  const dndEnabled = record.dndEnabled;
  const hasUrgentDeadline = record.hasUrgentDeadline;
  const nextDueInMinutes = record.nextDueInMinutes;
  const todayPendingCount = record.todayPendingCount;
  const serverTime = record.serverTime;
  if (
    typeof focusMinutes !== "number" ||
    typeof breakMinutes !== "number" ||
    typeof autoFocusEnabled !== "boolean" ||
    typeof dndEnabled !== "boolean" ||
    typeof hasUrgentDeadline !== "boolean" ||
    (nextDueInMinutes !== null && typeof nextDueInMinutes !== "number") ||
    typeof todayPendingCount !== "number" ||
    typeof serverTime !== "string"
  ) {
    throw new Error("The device summary was malformed.");
  }
  return {
    focusMinutes,
    breakMinutes,
    autoFocusEnabled,
    dndEnabled,
    hasUrgentDeadline,
    nextDueInMinutes,
    todayPendingCount,
    serverTime,
  };
}

async function ownsSubject(
  service: DeviceServiceClient,
  userId: string,
  subjectId: string,
): Promise<boolean> {
  const { data, error } = await service
    .from("subjects")
    .select("id")
    .eq("id", subjectId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error("Failed to verify the subject.");
  return data !== null;
}

async function ownsTask(
  service: DeviceServiceClient,
  userId: string,
  taskId: string,
): Promise<boolean> {
  const { data, error } = await service
    .from("tasks")
    .select("id")
    .eq("id", taskId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error("Failed to verify the task.");
  return data !== null;
}

async function ownsDevice(
  service: DeviceServiceClient,
  userId: string,
  deviceId: string,
): Promise<boolean> {
  const { data, error } = await service
    .from("desk_devices")
    .select("id")
    .eq("id", deviceId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error("Failed to verify the device.");
  return data !== null;
}

export async function recordFocusSession(
  service: DeviceServiceClient,
  userId: string,
  draft: FocusSessionDraft,
): Promise<RecordFocusResult> {
  if (draft.subjectId !== null && !(await ownsSubject(service, userId, draft.subjectId))) {
    return { status: "invalid_link" };
  }
  if (draft.taskId !== null && !(await ownsTask(service, userId, draft.taskId))) {
    return { status: "invalid_link" };
  }
  if (draft.deviceId !== null && !(await ownsDevice(service, userId, draft.deviceId))) {
    return { status: "invalid_link" };
  }

  const { data: existing, error: existingError } = await service
    .from("focus_sessions")
    .select("id, status, device_id, subject_id, task_id")
    .eq("user_id", userId)
    .eq("client_session_uuid", draft.clientSessionUuid)
    .maybeSingle();
  if (existingError) throw new Error("Failed to check the focus session.");

  if (existing !== null) {
    if (
      existing.status === "active" &&
      (draft.status === "completed" || draft.status === "abandoned")
    ) {
      const { data: updated, error: updateError } = await service
        .from("focus_sessions")
        .update({
          actual_minutes: draft.actualMinutes,
          status: draft.status,
          ended_at: draft.endedAt,
          // A completion may omit the links; preserve the active session's
          // attribution instead of erasing it.
          subject_id: draft.subjectId ?? existing.subject_id,
          task_id: draft.taskId ?? existing.task_id,
          device_id: draft.deviceId ?? existing.device_id,
        })
        .eq("id", existing.id)
        .eq("user_id", userId)
        .select("id")
        .single();
      if (updateError) throw new Error("Failed to settle the focus session.");
      return { status: "updated", sessionId: updated.id };
    }
    return { status: "existing", sessionId: existing.id };
  }

  const { data: created, error: insertError } = await service
    .from("focus_sessions")
    .insert({
      user_id: userId,
      device_id: draft.deviceId,
      subject_id: draft.subjectId,
      task_id: draft.taskId,
      trigger_source: draft.triggerSource,
      planned_minutes: draft.plannedMinutes,
      actual_minutes: draft.actualMinutes,
      status: draft.status,
      started_at: draft.startedAt,
      ended_at: draft.endedAt,
      client_session_uuid: draft.clientSessionUuid,
    })
    .select("id")
    .single();

  if (insertError) {
    // A concurrent idempotent retry wins the unique key.
    const { data: raced } = await service
      .from("focus_sessions")
      .select("id, status")
      .eq("user_id", userId)
      .eq("client_session_uuid", draft.clientSessionUuid)
      .maybeSingle();
    if (raced !== null) {
      return { status: "existing", sessionId: raced.id };
    }
    // The partial unique index rejects a second active session for this user.
    if (draft.status === "active") {
      const { data: active } = await service
        .from("focus_sessions")
        .select("id")
        .eq("user_id", userId)
        .eq("status", "active")
        .maybeSingle();
      if (active !== null) {
        return { status: "active_conflict", sessionId: active.id };
      }
    }
    throw new Error("Failed to record the focus session.");
  }

  return { status: "created", sessionId: created.id };
}

export const DESK_DEVICE_ERROR_COPY = DESK_DEVICE_COPY;
