import {
  deskIntegrationStatus,
  deviceConnectionLabel,
  focusTodayLabel,
  parseActiveSessionId,
  parseDeskDevice,
  parseDeskSnapshot,
  parsePairBoardResult,
  parseRecordSessionResult,
  sanitizeDevicePatch,
} from "../deskValues";
import type { DeskDevice } from "../types";

const DEVICE_ID = "8f14e45f-ceea-4a67-9a3b-5b2c1d0e9a11";

function device(over: Partial<DeskDevice> = {}): DeskDevice {
  return {
    id: DEVICE_ID,
    name: "Study desk",
    deviceUid: "UP-A1B2C3",
    firmwareVersion: "0.1.0",
    autoFocusEnabled: true,
    dndEnabled: false,
    focusMinutes: 25,
    breakMinutes: 5,
    lastSeenAt: "2026-11-28T10:00:00.000Z",
    connected: true,
    tokenPrefix: "abcd1234",
    lastTokenUsedAt: "2026-11-28T09:59:00.000Z",
    ...over,
  };
}

describe("device parsing", () => {
  it("accepts a complete device", () => {
    expect(parseDeskDevice(device())).toEqual(device());
  });

  it("rejects impossible durations and missing identity", () => {
    expect(parseDeskDevice(device({ focusMinutes: 4 }))).toBeNull();
    expect(parseDeskDevice(device({ breakMinutes: 0 }))).toBeNull();
    expect(parseDeskDevice({ ...device(), id: "not-a-uuid" })).toBeNull();
    expect(parseDeskDevice({ ...device(), name: "" })).toBeNull();
    expect(parseDeskDevice({ ...device(), connected: "yes" })).toBeNull();
    expect(parseDeskDevice(null)).toBeNull();
  });

  it("rejects the whole snapshot if one device is malformed", () => {
    const snapshot = {
      devices: [device()],
      todayFocusMinutes: 50,
      serverTime: "2026-11-28T10:00:00Z",
    };
    expect(parseDeskSnapshot(snapshot)).toEqual({
      devices: [device()],
      todayFocusMinutes: 50,
      serverTime: "2026-11-28T10:00:00.000Z",
    });
    expect(
      parseDeskSnapshot({ ...snapshot, devices: [device(), { id: "bad" }] }),
    ).toBeNull();
    expect(parseDeskSnapshot({ ...snapshot, todayFocusMinutes: -1 })).toBeNull();
    expect(parseDeskSnapshot({ ...snapshot, serverTime: "not a date" })).toBeNull();
  });
});

describe("pair and session replies", () => {
  it("parses the one-time pair response", () => {
    const token = "A".repeat(43);
    expect(
      parsePairBoardResult({
        deviceId: DEVICE_ID,
        plaintextToken: token,
        tokenPrefix: token.slice(0, 8),
        apiBaseUrl: "https://app.unipilot.example/",
      }),
    ).toEqual({
      deviceId: DEVICE_ID,
      plaintextToken: token,
      tokenPrefix: token.slice(0, 8),
      apiBaseUrl: "https://app.unipilot.example",
    });
    expect(
      parsePairBoardResult({ deviceId: DEVICE_ID, plaintextToken: "short" }),
    ).toBeNull();
  });

  it("parses session write results and the conflict id", () => {
    expect(
      parseRecordSessionResult({
        status: "created",
        sessionId: "3c2f1a76-5e6e-4a0f-9a8c-1d2b3c4d5e6f",
      }),
    ).toEqual({ status: "created", sessionId: "3c2f1a76-5e6e-4a0f-9a8c-1d2b3c4d5e6f" });
    expect(parseRecordSessionResult({ status: "maybe", sessionId: DEVICE_ID })).toBeNull();
    expect(
      parseActiveSessionId({ error: "busy", activeSessionId: DEVICE_ID }),
    ).toBe(DEVICE_ID);
    expect(parseActiveSessionId({ activeSessionId: "bad" })).toBeNull();
  });
});

describe("integration status", () => {
  it("resolves the honest states", () => {
    expect(deskIntegrationStatus(null, { configured: false }).state).toBe(
      "not_configured",
    );
    expect(deskIntegrationStatus(null, { configured: true }).state).toBe("unknown");
    expect(
      deskIntegrationStatus(null, { configured: true, error: true }).state,
    ).toBe("error");
    expect(
      deskIntegrationStatus(
        { devices: [], todayFocusMinutes: 0, serverTime: "2026-11-28T10:00:00Z" },
        { configured: true },
      ).state,
    ).toBe("not_paired");
    expect(
      deskIntegrationStatus(
        { devices: [device()], todayFocusMinutes: 10, serverTime: "2026-11-28T10:00:00Z" },
        { configured: true },
      ),
    ).toEqual({
      configured: true,
      state: "connected",
      pairedCount: 1,
      lastSeenAt: "2026-11-28T10:00:00.000Z",
    });
    expect(
      deskIntegrationStatus(
        {
          devices: [device({ connected: false })],
          todayFocusMinutes: 10,
          serverTime: "2026-11-28T10:00:00Z",
        },
        { configured: true },
      ).state,
    ).toBe("offline");
  });
});

describe("settings and labels", () => {
  it("clamps only the five mutable fields", () => {
    expect(
      sanitizeDevicePatch({
        name: "  Desk  ",
        autoFocusEnabled: true,
        dndEnabled: false,
        focusMinutes: 999,
        breakMinutes: 0,
      }),
    ).toEqual({
      name: "Desk",
      autoFocusEnabled: true,
      dndEnabled: false,
      focusMinutes: 180,
      breakMinutes: 1,
    });
    expect(sanitizeDevicePatch({ focusMinutes: 2.5 })).toEqual({});
  });

  it("labels connection and today's focus without inventing numbers", () => {
    expect(deviceConnectionLabel(device())).toBe("Connected");
    expect(deviceConnectionLabel(device({ connected: false }))).toBe("Offline");
    expect(focusTodayLabel(0)).toBe("No focus yet today");
    expect(focusTodayLabel(1)).toBe("1 focus minute today");
    expect(focusTodayLabel(50)).toBe("50 focus minutes today");
  });
});
