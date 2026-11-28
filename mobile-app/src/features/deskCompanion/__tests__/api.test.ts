import { createDeskApi, DeskApiError, DESK_API_COPY, mapFailure } from "../api";
import type { DeskDevice } from "../types";

const DEVICE_ID = "8f14e45f-ceea-4a67-9a3b-5b2c1d0e9a11";
const SESSION_ID = "3c2f1a76-5e6e-4a0f-9a8c-1d2b3c4d5e6f";

function device(): DeskDevice {
  return {
    id: DEVICE_ID,
    name: "Study desk",
    deviceUid: "UP-A1B2C3",
    firmwareVersion: "0.1.0",
    autoFocusEnabled: true,
    dndEnabled: false,
    focusMinutes: 25,
    breakMinutes: 5,
    lastSeenAt: null,
    connected: false,
    tokenPrefix: "abcd1234",
    lastTokenUsedAt: null,
  };
}

function response(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

function setup(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const mock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const request = init ?? {};
    calls.push({ url, init: request });
    return handler(url, request);
  });
  const api = createDeskApi({
    baseUrl: "https://app.unipilot.example/",
    getToken: async () => "session-token",
    fetch: mock as unknown as typeof fetch,
  });
  return { api, calls, mock };
}

describe("desk API client", () => {
  it("loads the snapshot with the Bearer token", async () => {
    const { api, calls } = setup(() =>
      response(200, {
        devices: [device()],
        todayFocusMinutes: 50,
        serverTime: "2026-11-28T10:00:00Z",
      }),
    );
    const snapshot = await api.getSnapshot();
    expect(snapshot.devices).toHaveLength(1);
    expect(snapshot.todayFocusMinutes).toBe(50);
    expect(calls[0].url).toBe("https://app.unipilot.example/api/mobile/device");
    expect(calls[0].init.method).toBe("GET");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe(
      "Bearer session-token",
    );
    expect((calls[0].init.headers as Record<string, string>)["Content-Type"]).toBeUndefined();
  });

  it("pairs with the firmware identity and no token in the request", async () => {
    const token = "B".repeat(43);
    const { api, calls } = setup(() =>
      response(200, {
        deviceId: DEVICE_ID,
        plaintextToken: token,
        tokenPrefix: token.slice(0, 8),
        apiBaseUrl: "https://app.unipilot.example",
      }),
    );
    const paired = await api.pairBoard({
      deviceUid: "UP-A1B2C3",
      name: "Study desk",
      firmwareVersion: "0.1.0",
    });
    expect(paired.plaintextToken).toBe(token);
    expect(calls[0].url).toBe("https://app.unipilot.example/api/mobile/device/pair");
    expect(calls[0].init.method).toBe("POST");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      deviceUid: "UP-A1B2C3",
      name: "Study desk",
      firmwareVersion: "0.1.0",
    });
    expect(String(calls[0].init.body)).not.toContain(token);
  });

  it("updates and deletes one device by id", async () => {
    const { api, calls } = setup((url, init) => {
      if (init.method === "PATCH") return response(200, { device: device() });
      return response(200, { ok: true });
    });
    const updated = await api.updateDevice(DEVICE_ID, { focusMinutes: 45 });
    expect(updated.id).toBe(DEVICE_ID);
    expect(calls[0].url).toContain(`/api/mobile/device/${DEVICE_ID}`);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ focusMinutes: 45 });

    await api.deleteDevice(DEVICE_ID);
    expect(calls[1].init.method).toBe("DELETE");
  });

  it("records a manual session body exactly", async () => {
    const { api, calls } = setup(() =>
      response(200, { status: "created", sessionId: SESSION_ID, serverTime: "now" }),
    );
    const result = await api.recordSession({
      clientSessionUuid: SESSION_ID,
      plannedMinutes: 25,
      status: "active",
      startedAt: "2026-11-28T10:00:00.000Z",
      endedAt: null,
      actualMinutes: null,
      deviceId: DEVICE_ID,
    });
    expect(result).toEqual({ status: "created", sessionId: SESSION_ID });
    expect(calls[0].url).toBe(
      "https://app.unipilot.example/api/mobile/focus/sessions",
    );
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      clientSessionUuid: SESSION_ID,
      plannedMinutes: 25,
      status: "active",
      startedAt: "2026-11-28T10:00:00.000Z",
      endedAt: null,
      actualMinutes: null,
      deviceId: DEVICE_ID,
    });
  });

  it("maps the statuses people can actually hit", async () => {
    const cases: [number, string, string][] = [
      [400, "invalid", "That desk request wasn't valid. Check the details and try again."],
      [401, "unauthorized", DESK_API_COPY.UNAUTHORIZED],
      [403, "onboarding", DESK_API_COPY.ONBOARDING],
      [404, "not_found", DESK_API_COPY.NOT_FOUND],
      [429, "rate_limited", DESK_API_COPY.RATE_LIMITED],
      [500, "server", DESK_API_COPY.SERVER],
    ];
    for (const [status, kind, copy] of cases) {
      const { api } = setup(() => response(status, {}));
      await expect(api.getSnapshot()).rejects.toMatchObject({ kind, message: copy });
    }
  });

  it("distinguishes pair and session conflicts and keeps the active id", async () => {
    const pair = setup(() => response(409, { error: "Already paired." }));
    await expect(
      pair.api.pairBoard({
        deviceUid: "UP-A1B2C3",
        name: "Desk",
        firmwareVersion: null,
      }),
    ).rejects.toMatchObject({ kind: "already_paired", message: "Already paired." });

    const session = setup(() =>
      response(409, { error: "A focus session is already running.", activeSessionId: DEVICE_ID }),
    );
    await expect(
      session.api.recordSession({
        clientSessionUuid: SESSION_ID,
        plannedMinutes: 25,
        status: "active",
        startedAt: "2026-11-28T10:00:00.000Z",
        endedAt: null,
        actualMinutes: null,
        deviceId: null,
      }),
    ).rejects.toMatchObject({
      kind: "active_conflict",
      activeSessionId: DEVICE_ID,
    });
  });

  it("fails closed on a malformed success body", async () => {
    const { api } = setup(() => response(200, { devices: [{ id: "bad" }] }));
    await expect(api.getSnapshot()).rejects.toMatchObject({
      kind: "server",
      message: DESK_API_COPY.BAD_RESPONSE,
    });
  });

  it("reports an unreachable server without leaking the URL", async () => {
    const { api } = setup(() => {
      throw new Error("socket hang up");
    });
    await expect(api.getSnapshot()).rejects.toMatchObject({
      kind: "network",
      message: DESK_API_COPY.NETWORK,
    });
  });

  it("refuses to call without a configured base or token", async () => {
    const unconfigured = createDeskApi({
      baseUrl: " ",
      getToken: async () => "token",
    });
    await expect(unconfigured.getSnapshot()).rejects.toMatchObject({
      kind: "unconfigured",
    });

    const signedOut = createDeskApi({
      baseUrl: "https://app.unipilot.example",
      getToken: async () => null,
    });
    await expect(signedOut.getSnapshot()).rejects.toMatchObject({
      kind: "unauthorized",
    });
  });
});

describe("mapFailure", () => {
  it("uses server copy when it exists and defaults otherwise", () => {
    expect(mapFailure(400, { error: "Custom." }, "already_paired").message).toBe("Custom.");
    expect(mapFailure(409, {}, "already_paired")).toBeInstanceOf(DeskApiError);
    expect(mapFailure(409, {}, "active_conflict").message).toBe(
      DESK_API_COPY.ACTIVE_CONFLICT,
    );
    expect(mapFailure(418, {}, "already_paired").kind).toBe("server");
  });
});
