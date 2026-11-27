/**
 * tests/qa/desk-companion.spec.ts — Phase 1's device boundary.
 *
 * Local-only, real stack: hashed device tokens, summary/urgency, idempotent
 * sessions, one-active-session enforcement, cross-user IDOR, column-grant
 * denials and token revocation. The suite signs in through Supabase, not the
 * app UI; it cleans every row it creates.
 */
import { test, expect, type APIRequestContext } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";

import { hashDeviceToken } from "../../lib/auth/deviceAuth";

const LOCAL_TARGET = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
const qa1Password = process.env.UNIPILOT_QA_PASSWORD ?? "";
const qa2Password = process.env.UNIPILOT_QA2_PASSWORD ?? "";
const QA1 = "qa.unipilot@unipilot.test";
const QA2 = "qa2.unipilot@unipilot.test";
const PREFIX = "QA DESK";

let qa1Id = "";
let qa2Id = "";
let qa1Token = "";
let qa2Token = "";
let qa2OriginalCompletion: string | null = null;
let service: SupabaseClient;
let qa1: SupabaseClient;
let qa2: SupabaseClient;

const deviceIds: string[] = [];
const sessionUuids: string[] = [];
const taskIds: string[] = [];
const eventIds: string[] = [];
const subjectIds: string[] = [];

function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

function deviceHeaders(token: string): Record<string, string> {
  return { "X-Device-Token": token };
}

function deviceUid(suffix: string): string {
  return `AA:BB:CC:DD:EE:${suffix}`.slice(0, 64).toUpperCase();
}

async function signIn(
  client: SupabaseClient,
  email: string,
  password: string,
): Promise<{ id: string; token: string }> {
  const { data, error } = await client.auth.signInWithPassword({
    email,
    password,
  });
  expect(error, `sign-in failed for ${email}: ${error?.message}`).toBeNull();
  return { id: data.user!.id, token: data.session!.access_token };
}

async function pair(
  request: APIRequestContext,
  token: string,
  uid: string,
  name = `${PREFIX} board`,
) {
  const response = await request.post("/api/mobile/device/pair", {
    headers: bearer(token),
    data: { deviceUid: uid, name, firmwareVersion: "0.1.0" },
  });
  const body = (await response.json()) as Record<string, unknown>;
  if (response.ok() && typeof body.deviceId === "string") {
    if (!deviceIds.includes(body.deviceId)) deviceIds.push(body.deviceId);
  }
  return { response, body };
}

async function seedTask(
  title: string,
  dueDate: string | null,
): Promise<string> {
  const { data, error } = await service
    .from("tasks")
    .insert({
      user_id: qa1Id,
      title: `${PREFIX} ${title}`,
      status: "todo",
      due_date: dueDate,
    })
    .select("id")
    .single();
  expect(error, error?.message).toBeNull();
  taskIds.push(data!.id);
  return data!.id;
}

async function seedEvent(
  title: string,
  startAt: string,
  type: "exam" | "deadline",
): Promise<string> {
  const { data, error } = await service
    .from("events")
    .insert({
      user_id: qa1Id,
      title: `${PREFIX} ${title}`,
      start_at: startAt,
      type,
    })
    .select("id")
    .single();
  expect(error, error?.message).toBeNull();
  eventIds.push(data!.id);
  return data!.id;
}

async function resetTokenClock(token: string): Promise<void> {
  const { error } = await service
    .from("device_tokens")
    .update({ last_used_at: new Date(Date.now() - 60_000).toISOString() })
    .eq("token_hash", hashDeviceToken(token));
  expect(error, error?.message).toBeNull();
}

async function summary(request: APIRequestContext, token: string) {
  const response = await request.get("/api/device/summary", {
    headers: deviceHeaders(token),
  });
  return { response, body: (await response.json()) as Record<string, unknown> };
}

test.beforeAll(async () => {
  if (!LOCAL_TARGET.test(url)) {
    throw new Error(
      `desk-companion is local-only; refusing target "${url || "(unset)"}"`,
    );
  }
  if (!anonKey || !serviceKey) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_ANON_KEY or SUPABASE_SERVICE_ROLE_KEY (frontend/.env)",
    );
  }
  if (!qa1Password || !qa2Password) {
    throw new Error(
      "Missing UNIPILOT_QA_PASSWORD / UNIPILOT_QA2_PASSWORD; run npm run seed:qa",
    );
  }

  service = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  qa1 = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  qa2 = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  ({ id: qa1Id, token: qa1Token } = await signIn(qa1, QA1, qa1Password));
  ({ id: qa2Id, token: qa2Token } = await signIn(qa2, QA2, qa2Password));

  // The onboarding fixture intentionally leaves QA2 incomplete. The IDOR
  // cases need a second onboarded caller; enable only the gate for this suite
  // and restore the exact prior value in afterAll.
  const { data: qa2Profile, error: qa2ProfileError } = await service
    .from("profiles")
    .select("onboarding_completed_at")
    .eq("id", qa2Id)
    .single();
  expect(qa2ProfileError, qa2ProfileError?.message).toBeNull();
  qa2OriginalCompletion = qa2Profile?.onboarding_completed_at ?? null;
  const { error: enableQa2Error } = await service
    .from("profiles")
    .update({ onboarding_completed_at: new Date().toISOString() })
    .eq("id", qa2Id);
  expect(enableQa2Error, enableQa2Error?.message).toBeNull();
});

test.afterAll(async () => {
  if (service !== undefined && qa2Id !== "") {
    await service
      .from("profiles")
      .update({ onboarding_completed_at: qa2OriginalCompletion })
      .eq("id", qa2Id);
  }
});

test.afterEach(async () => {
  if (sessionUuids.length > 0) {
    await service
      .from("focus_sessions")
      .delete()
      .in("client_session_uuid", sessionUuids);
  }
  if (deviceIds.length > 0) {
    await service.from("desk_devices").delete().in("id", deviceIds);
  }
  if (taskIds.length > 0) {
    await service.from("tasks").delete().in("id", taskIds);
  }
  if (eventIds.length > 0) {
    await service.from("events").delete().in("id", eventIds);
  }
  if (subjectIds.length > 0) {
    await service.from("subjects").delete().in("id", subjectIds);
  }
  sessionUuids.length = 0;
  deviceIds.length = 0;
  taskIds.length = 0;
  eventIds.length = 0;
  subjectIds.length = 0;
});

test.describe.serial("desk companion Phase 1", () => {
  test("all device and mobile routes reject missing credentials with no-store", async ({
    request,
  }) => {
    const cases = [
      request.get("/api/device/summary"),
      request.post("/api/device/sessions", { data: {} }),
      request.get("/api/mobile/device"),
      request.post("/api/mobile/device/pair", { data: {} }),
      request.patch(`/api/mobile/device/${randomUUID()}`, { data: {} }),
      request.delete(`/api/mobile/device/${randomUUID()}`),
      request.post("/api/mobile/focus/sessions", { data: {} }),
    ];
    for (const response of await Promise.all(cases)) {
      expect(response.status()).toBe(401);
      expect(response.headers()["cache-control"]).toBe("no-store");
    }
  });

  test("pairing stores only a hash and rotates the previous token atomically", async ({
    request,
  }) => {
    const uid = deviceUid("01");
    const first = await pair(request, qa1Token, uid);
    expect(first.response.status()).toBe(200);
    expect(first.body.apiBaseUrl).toEqual(expect.any(String));
    expect(first.body.plaintextToken).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(first.body.tokenPrefix).toBe(
      (first.body.plaintextToken as string).slice(0, 8),
    );
    const token1 = first.body.plaintextToken as string;
    const deviceId = first.body.deviceId as string;

    const { data: row, error } = await service
      .from("device_tokens")
      .select("token_hash, token_prefix, revoked_at")
      .eq("device_id", deviceId)
      .maybeSingle();
    expect(error, error?.message).toBeNull();
    expect(row?.token_hash).toBe(hashDeviceToken(token1));
    expect(row?.token_hash).not.toBe(token1);
    expect(row?.token_prefix).toBe(token1.slice(0, 8));

    const second = await pair(request, qa1Token, uid);
    expect(second.response.status()).toBe(200);
    const token2 = second.body.plaintextToken as string;
    const oldResponse = await summary(request, token1);
    expect(oldResponse.response.status()).toBe(401);
    const newResponse = await summary(request, token2);
    expect(newResponse.response.status()).toBe(200);
  });

  test("a board UID is globally unique and a foreign board is a 409", async ({
    request,
  }) => {
    const uid = deviceUid("02");
    const first = await pair(request, qa1Token, uid);
    expect(first.response.status()).toBe(200);

    const foreign = await pair(request, qa2Token, uid);
    expect(foreign.response.status()).toBe(409);
    await expect(foreign.response.json()).resolves.toMatchObject({
      error: expect.stringContaining("already paired"),
    });

    const ownAgain = await pair(request, qa1Token, uid);
    expect(ownAgain.response.status()).toBe(200);
  });

  test("malformed provisioning and focus bodies are rejected", async ({
    request,
  }) => {
    const traversal = await pair(request, qa1Token, "../../evil.pdf");
    expect(traversal.response.status()).toBe(400);

    const empty = await request.post("/api/mobile/focus/sessions", {
      headers: bearer(qa1Token),
      data: { status: "active" },
    });
    expect(empty.status()).toBe(400);

    const patch = await request.patch(
      `/api/mobile/device/${randomUUID()}`,
      {
        headers: bearer(qa1Token),
        data: { deviceUid: "HACK" },
      },
    );
    expect(patch.status()).toBe(400);
  });

  test("summary is tiny, urgent-aware, updates liveness and rate-limits polling", async ({
    request,
  }) => {
    const paired = await pair(request, qa1Token, deviceUid("03"));
    const token = paired.body.plaintextToken as string;
    const deviceId = paired.body.deviceId as string;

    await seedTask("urgent task", new Date(Date.now() + 42 * 60_000).toISOString());

    const first = await summary(request, token);
    expect(first.response.status()).toBe(200);
    expect(first.response.headers()["cache-control"]).toBe("no-store");
    expect(first.body).toMatchObject({
      focusMinutes: 25,
      breakMinutes: 5,
      hasUrgentDeadline: true,
      todayPendingCount: expect.any(Number),
    });
    expect(first.body.nextDueInMinutes).toBeGreaterThanOrEqual(35);
    expect(first.body.nextDueInMinutes).toBeLessThanOrEqual(45);
    expect(JSON.stringify(first.body).length).toBeLessThan(300);

    const second = await summary(request, token);
    expect(second.response.status()).toBe(429);
    expect(Number(second.response.headers()["retry-after"])).toBeGreaterThan(0);

    const { data: tokenRow } = await service
      .from("device_tokens")
      .select("last_used_at")
      .eq("token_hash", hashDeviceToken(token))
      .maybeSingle();
    expect(tokenRow?.last_used_at).toEqual(expect.any(String));

    const { data: deviceRow } = await service
      .from("desk_devices")
      .select("last_seen_at")
      .eq("id", deviceId)
      .maybeSingle();
    expect(deviceRow?.last_seen_at).toEqual(expect.any(String));

    await resetTokenClock(token);
  });

  test("summary counts a task due today and sees an exam event", async ({
    request,
  }) => {
    const paired = await pair(request, qa1Token, deviceUid("04"));
    const token = paired.body.plaintextToken as string;

    await seedTask("due today", new Date().toISOString());
    const withTask = await summary(request, token);
    expect(withTask.response.status()).toBe(200);
    expect(withTask.body.todayPendingCount).toBeGreaterThanOrEqual(1);

    const taskId = taskIds[taskIds.length - 1];
    if (taskId !== undefined) {
      await service.from("tasks").delete().eq("id", taskId);
      const index = taskIds.indexOf(taskId);
      if (index >= 0) taskIds.splice(index, 1);
    }

    await resetTokenClock(token);
    await seedEvent("exam soon", new Date(Date.now() + 30 * 60_000).toISOString(), "exam");
    const withEvent = await summary(request, token);
    expect(withEvent.response.status()).toBe(200);
    expect(withEvent.body.hasUrgentDeadline).toBe(true);
    expect(withEvent.body.nextDueInMinutes).toBeGreaterThanOrEqual(20);
    expect(withEvent.body.nextDueInMinutes).toBeLessThanOrEqual(35);
  });

  test("device sessions are idempotent and device/user ids come from the token", async ({
    request,
  }) => {
    const paired = await pair(request, qa1Token, deviceUid("05"));
    const token = paired.body.plaintextToken as string;
    const deviceId = paired.body.deviceId as string;
    const clientSessionUuid = randomUUID();
    sessionUuids.push(clientSessionUuid);
    const body = {
      clientSessionUuid,
      plannedMinutes: 25,
      actualMinutes: 25,
      status: "completed",
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
      triggerSource: "hardware_button",
      subjectId: null,
      taskId: null,
    };

    const first = await request.post("/api/device/sessions", {
      headers: deviceHeaders(token),
      data: body,
    });
    expect(first.status()).toBe(200);
    await expect(first.json()).resolves.toMatchObject({
      status: "created",
      sessionId: expect.any(String),
    });
    const created = (await first.json()) as { sessionId: string };

    const second = await request.post("/api/device/sessions", {
      headers: deviceHeaders(token),
      data: body,
    });
    expect(second.status()).toBe(200);
    await expect(second.json()).resolves.toMatchObject({
      status: "existing",
      sessionId: created.sessionId,
    });

    const { data: rows, error } = await service
      .from("focus_sessions")
      .select("user_id, device_id, trigger_source, status, actual_minutes")
      .eq("client_session_uuid", clientSessionUuid);
    expect(error, error?.message).toBeNull();
    expect(rows).toHaveLength(1);
    expect(rows![0]).toMatchObject({
      user_id: qa1Id,
      device_id: deviceId,
      trigger_source: "hardware_button",
      status: "completed",
      actual_minutes: 25,
    });

    const ownRead = await qa1
      .from("focus_sessions")
      .select("id")
      .eq("id", created.sessionId);
    expect(ownRead.error).toBeNull();
    expect(ownRead.data?.map((row) => row.id)).toEqual([created.sessionId]);
    const foreignRead = await qa2
      .from("focus_sessions")
      .select("id")
      .eq("id", created.sessionId);
    expect(foreignRead.error).toBeNull();
    expect(foreignRead.data ?? []).toHaveLength(0);

    const mobileSnapshot = await request.get("/api/mobile/device", {
      headers: bearer(qa1Token),
    });
    expect(mobileSnapshot.status()).toBe(200);
    const snapshotBody = (await mobileSnapshot.json()) as {
      todayFocusMinutes: number;
    };
    expect(snapshotBody.todayFocusMinutes).toBeGreaterThanOrEqual(25);

    const foreignToken = await pair(request, qa2Token, deviceUid("06"));
    expect(foreignToken.response.status()).toBe(200);
    const foreignSummary = await summary(
      request,
      foreignToken.body.plaintextToken as string,
    );
    expect(foreignSummary.response.status()).toBe(200);
    expect(JSON.stringify(foreignSummary.body)).not.toContain(qa1Id);
  });

  test("manual sessions enforce one active session and idempotent completion", async ({
    request,
  }) => {
    const firstUuid = randomUUID();
    const secondUuid = randomUUID();
    sessionUuids.push(firstUuid, secondUuid);
    const start = {
      clientSessionUuid: firstUuid,
      plannedMinutes: 25,
      status: "active",
      startedAt: new Date().toISOString(),
    };

    const created = await request.post("/api/mobile/focus/sessions", {
      headers: bearer(qa1Token),
      data: start,
    });
    expect(created.status()).toBe(200);
    await expect(created.json()).resolves.toMatchObject({
      status: "created",
      sessionId: expect.any(String),
    });

    const conflict = await request.post("/api/mobile/focus/sessions", {
      headers: bearer(qa1Token),
      data: {
        clientSessionUuid: secondUuid,
        plannedMinutes: 25,
        status: "active",
        startedAt: new Date().toISOString(),
      },
    });
    expect(conflict.status()).toBe(409);
    await expect(conflict.json()).resolves.toMatchObject({
      error: expect.stringContaining("already running"),
    });

    const completed = await request.post("/api/mobile/focus/sessions", {
      headers: bearer(qa1Token),
      data: {
        ...start,
        status: "completed",
        actualMinutes: 25,
        endedAt: new Date().toISOString(),
      },
    });
    expect(completed.status()).toBe(200);
    await expect(completed.json()).resolves.toMatchObject({
      status: "updated",
    });

    const next = await request.post("/api/mobile/focus/sessions", {
      headers: bearer(qa1Token),
      data: {
        clientSessionUuid: secondUuid,
        plannedMinutes: 25,
        status: "active",
        startedAt: new Date().toISOString(),
      },
    });
    expect(next.status()).toBe(200);
  });

  test("completing an active session preserves omitted board attribution", async ({
    request,
  }) => {
    const paired = await pair(request, qa1Token, deviceUid("10"));
    const deviceId = paired.body.deviceId as string;
    const clientSessionUuid = randomUUID();
    sessionUuids.push(clientSessionUuid);

    const active = await request.post("/api/mobile/focus/sessions", {
      headers: bearer(qa1Token),
      data: {
        clientSessionUuid,
        plannedMinutes: 25,
        status: "active",
        startedAt: new Date().toISOString(),
        deviceId,
      },
    });
    expect(active.status()).toBe(200);

    const completed = await request.post("/api/mobile/focus/sessions", {
      headers: bearer(qa1Token),
      data: {
        clientSessionUuid,
        plannedMinutes: 25,
        status: "completed",
        actualMinutes: 25,
        startedAt: new Date(Date.now() - 25 * 60_000).toISOString(),
        endedAt: new Date().toISOString(),
      },
    });
    expect(completed.status()).toBe(200);
    await expect(completed.json()).resolves.toMatchObject({
      status: "updated",
    });

    const { data: row } = await service
      .from("focus_sessions")
      .select("device_id, status")
      .eq("client_session_uuid", clientSessionUuid)
      .single();
    expect(row).toMatchObject({ device_id: deviceId, status: "completed" });
  });

  test("foreign subject/task links are 404 and never written", async ({
    request,
  }) => {
    const { data: foreignSubject, error: subjectError } = await service
      .from("subjects")
      .insert({ user_id: qa2Id, name: `${PREFIX} foreign subject` })
      .select("id")
      .single();
    expect(subjectError, subjectError?.message).toBeNull();
    subjectIds.push(foreignSubject!.id);
    const { data: foreignTask, error: taskError } = await service
      .from("tasks")
      .insert({
        user_id: qa2Id,
        title: `${PREFIX} foreign task`,
        status: "todo",
      })
      .select("id")
      .single();
    expect(taskError, taskError?.message).toBeNull();
    taskIds.push(foreignTask!.id);

    const clientSessionUuid = randomUUID();
    sessionUuids.push(clientSessionUuid);
    const response = await request.post("/api/mobile/focus/sessions", {
      headers: bearer(qa1Token),
      data: {
        clientSessionUuid,
        plannedMinutes: 25,
        status: "completed",
        actualMinutes: 25,
        startedAt: new Date(Date.now() - 25 * 60_000).toISOString(),
        endedAt: new Date().toISOString(),
        subjectId: foreignSubject!.id,
        taskId: foreignTask!.id,
      },
    });
    expect(response.status()).toBe(404);

    const { data: rows } = await service
      .from("focus_sessions")
      .select("id")
      .eq("client_session_uuid", clientSessionUuid);
    expect(rows ?? []).toHaveLength(0);
  });

  test("mobile device reads/patches/deletes are owner-scoped", async ({
    request,
  }) => {
    const qa1Pair = await pair(request, qa1Token, deviceUid("07"));
    const qa2Pair = await pair(request, qa2Token, deviceUid("08"));
    const deviceId = qa1Pair.body.deviceId as string;
    const device2Id = qa2Pair.body.deviceId as string;

    const list1 = await request.get("/api/mobile/device", {
      headers: bearer(qa1Token),
    });
    expect(list1.status()).toBe(200);
    const listBody = (await list1.json()) as {
      devices: { id: string }[];
      todayFocusMinutes: number;
    };
    expect(listBody.devices.map((device) => device.id)).toContain(deviceId);
    expect(listBody.devices.map((device) => device.id)).not.toContain(device2Id);
    expect(listBody.todayFocusMinutes).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(listBody)).not.toContain(
      qa1Pair.body.plaintextToken as string,
    );

    const patch1 = await request.patch(
      `/api/mobile/device/${deviceId}`,
      {
        headers: bearer(qa1Token),
        data: { focusMinutes: 50, breakMinutes: 10, dndEnabled: true },
      },
    );
    expect(patch1.status()).toBe(200);
    await expect(patch1.json()).resolves.toMatchObject({
      device: {
        id: deviceId,
        focusMinutes: 50,
        breakMinutes: 10,
        dndEnabled: true,
      },
    });

    const foreignPatch = await request.patch(
      `/api/mobile/device/${deviceId}`,
      {
        headers: bearer(qa2Token),
        data: { focusMinutes: 30 },
      },
    );
    expect(foreignPatch.status()).toBe(404);
    const foreignDelete = await request.delete(
      `/api/mobile/device/${deviceId}`,
      { headers: bearer(qa2Token) },
    );
    expect(foreignDelete.status()).toBe(404);

    const deleteQa1 = await request.delete(
      `/api/mobile/device/${deviceId}`,
      { headers: bearer(qa1Token) },
    );
    expect(deleteQa1.status()).toBe(200);
    const token = qa1Pair.body.plaintextToken as string;
    const afterDelete = await summary(request, token);
    expect(afterDelete.response.status()).toBe(401);

    const { data: tokenRows } = await service
      .from("device_tokens")
      .select("id")
      .eq("device_id", deviceId);
    expect(tokenRows ?? []).toHaveLength(0);
  });

  test("device tokens and focus-session writes are denied to client roles", async ({
    request,
  }) => {
    const paired = await pair(request, qa1Token, deviceUid("09"));
    const deviceId = paired.body.deviceId as string;

    const tokenRead = await qa1
      .from("device_tokens")
      .select("id")
      .limit(1);
    expect(tokenRead.error?.message).toContain("permission denied");

    const immutableUpdate = await qa1
      .from("desk_devices")
      .update({ device_uid: "HACKED" })
      .eq("id", deviceId);
    expect(immutableUpdate.error?.message).toContain("permission denied");

    const { data: unchanged } = await service
      .from("desk_devices")
      .select("device_uid")
      .eq("id", deviceId)
      .single();
    expect(unchanged?.device_uid).not.toBe("HACKED");

    const foreignRead = await qa2
      .from("desk_devices")
      .select("id")
      .eq("id", deviceId);
    expect(foreignRead.error).toBeNull();
    expect(foreignRead.data ?? []).toHaveLength(0);

    const clientSessionWrite = await qa1.from("focus_sessions").insert({
      user_id: qa1Id,
      trigger_source: "mobile_manual",
      planned_minutes: 25,
      status: "active",
      started_at: new Date().toISOString(),
      client_session_uuid: randomUUID(),
    });
    expect(clientSessionWrite.error?.message).toContain("permission denied");
  });
});
