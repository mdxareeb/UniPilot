import {
  advertisedNameForUid,
  buildProvisionDocument,
  isLocalHostname,
  isTerminalProvisionStatus,
  parseBoardInfo,
  parseBoardState,
  parseDeskApiBaseUrl,
  parseProvisionStatus,
  provisionErrorCopy,
  uidFromAdvertisedName,
  validateProvisioningDraft,
} from "../bleProvisioning";
import type { ProvisionPayload, ProvisioningDraft } from "../types";

const draft: ProvisioningDraft = {
  name: "Desk",
  wifiSsid: "Hostel-5G",
  wifiPassword: "correct horse battery",
  apiBaseUrl: "https://app.unipilot.example",
  focusMinutes: 25,
  breakMinutes: 5,
  autoFocus: true,
  dnd: false,
};

describe("board identity", () => {
  it("maps the firmware UID to the advertised name and back", () => {
    expect(advertisedNameForUid("UP-A1B2C3")).toBe("UniPilot-A1B2C3");
    expect(uidFromAdvertisedName("UniPilot-A1B2C3")).toBe("UP-A1B2C3");
    expect(uidFromAdvertisedName("unipilot-a1b2c3")).toBeNull();
    expect(uidFromAdvertisedName("UniPilot Desk")).toBeNull();
    expect(advertisedNameForUid("CUSTOM-DESK")).toBe("UniPilot Desk");
  });

  it("parses the info characteristic strictly", () => {
    expect(
      parseBoardInfo(
        JSON.stringify({
          uid: "up-a1b2c3",
          name: "Study desk",
          fw: "0.1.0",
          provisioned: true,
          wifi: false,
        }),
      ),
    ).toEqual({
      uid: "UP-A1B2C3",
      name: "Study desk",
      firmwareVersion: "0.1.0",
      provisioned: true,
      wifi: false,
    });
    expect(parseBoardInfo("{}")).toBeNull();
    expect(parseBoardInfo("not json")).toBeNull();
    expect(parseBoardInfo(JSON.stringify({ uid: "UP-A1B2C3", fw: "" }))).toBeNull();
  });
});

describe("board replies", () => {
  it("parses provisioning status", () => {
    expect(
      parseProvisionStatus('{"state":"receiving","received":180,"total":420}'),
    ).toEqual({ state: "receiving", received: 180, total: 420, code: null });
    expect(parseProvisionStatus('{"state":"saved"}')).toEqual({
      state: "saved",
      received: null,
      total: null,
      code: null,
    });
    expect(parseProvisionStatus('{"state":"error","code":"bad_sha"}')).toEqual({
      state: "error",
      received: null,
      total: null,
      code: "bad_sha",
    });
    expect(parseProvisionStatus('{"state":"exploded"}')).toBeNull();
  });

  it("only settles provisioning on saved or error", () => {
    expect(
      isTerminalProvisionStatus({
        state: "receiving",
        received: 0,
        total: 420,
        code: null,
      }),
    ).toBe(false);
    expect(
      isTerminalProvisionStatus({
        state: "saved",
        received: null,
        total: null,
        code: null,
      }),
    ).toBe(true);
    expect(
      isTerminalProvisionStatus({
        state: "error",
        received: null,
        total: null,
        code: "bad_sha",
      }),
    ).toBe(true);
  });

  it("parses a live state and rejects impossible numbers", () => {
    expect(
      parseBoardState(
        '{"state":"focus","remaining":900,"sessionId":"abc","today":50,"urgent":true,"nextDue":12,"pending":3,"wifi":true,"server":true}',
      ),
    ).toEqual({
      state: "focus",
      remainingSec: 900,
      sessionId: "abc",
      todayMinutes: 50,
      urgent: true,
      nextDueMinutes: 12,
      pendingCount: 3,
      wifi: true,
      server: true,
    });
    expect(parseBoardState('{"state":"focus","remaining":-1,"today":0}')).toBeNull();
    expect(parseBoardState('{"state":"sleeping","remaining":10,"today":0}')).toBeNull();
  });
});

describe("Desk API URL", () => {
  it("normalises an HTTPS origin and path", () => {
    expect(parseDeskApiBaseUrl(" https://app.unipilot.example/ ")).toEqual({
      ok: true,
      value: "https://app.unipilot.example",
    });
    expect(parseDeskApiBaseUrl("https://example.com/unipilot/")).toEqual({
      ok: true,
      value: "https://example.com/unipilot",
    });
  });

  it("allows cleartext only on a genuinely local host", () => {
    for (const host of [
      "localhost",
      "127.0.0.1",
      "192.168.1.20",
      "10.0.0.5",
      "172.16.4.8",
      "desk.local",
    ]) {
      expect(isLocalHostname(host)).toBe(true);
      expect(parseDeskApiBaseUrl(`http://${host}:3000`).ok).toBe(true);
    }
    expect(parseDeskApiBaseUrl("http://app.unipilot.example").ok).toBe(false);
    expect(parseDeskApiBaseUrl("http://172.32.0.1:3000").ok).toBe(false);
  });

  it("rejects credentials, queries, fragments and other schemes", () => {
    expect(parseDeskApiBaseUrl("https://user:pass@example.com").ok).toBe(false);
    expect(parseDeskApiBaseUrl("https://example.com?x=1").ok).toBe(false);
    expect(parseDeskApiBaseUrl("https://example.com#frag").ok).toBe(false);
    expect(parseDeskApiBaseUrl("ftp://example.com").ok).toBe(false);
    expect(parseDeskApiBaseUrl("not a url").ok).toBe(false);
    expect(parseDeskApiBaseUrl("").ok).toBe(false);
    expect(
      parseDeskApiBaseUrl(`https://example.com/${"a".repeat(200)}`).ok,
    ).toBe(false);
  });
});

describe("provisioning validation", () => {
  it("accepts a complete draft and normalises the URL", () => {
    const result = validateProvisioningDraft(draft);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.apiBaseUrl).toBe("https://app.unipilot.example");
      expect(result.value.name).toBe("Desk");
    }
  });

  it("allows an open network and a 64-hex WPA key", () => {
    expect(
      validateProvisioningDraft({ ...draft, wifiPassword: "" }).ok,
    ).toBe(true);
    expect(
      validateProvisioningDraft({ ...draft, wifiPassword: "a".repeat(64) }).ok,
    ).toBe(true);
  });

  it("rejects short passwords, empty SSIDs and impossible durations", () => {
    const result = validateProvisioningDraft({
      ...draft,
      name: "",
      wifiSsid: " ",
      wifiPassword: "short",
      focusMinutes: 4,
      breakMinutes: 90,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(Object.keys(result.errors).sort()).toEqual([
        "breakMinutes",
        "focusMinutes",
        "name",
        "wifiPassword",
        "wifiSsid",
      ]);
    }
  });

  it("rejects an SSID longer than 32 UTF-8 bytes", () => {
    const result = validateProvisioningDraft({ ...draft, wifiSsid: "東".repeat(11) });
    expect(result.ok).toBe(false);
  });
});

describe("provisioning document", () => {
  const payload: ProvisionPayload = {
    ...draft,
    version: 1,
    token: "t".repeat(43),
    deviceId: "8f14e45f-ceea-4a67-9a3b-5b2c1d0e9a11",
  };

  it("builds the exact short-key document", () => {
    const parsed = JSON.parse(buildProvisionDocument(payload));
    expect(parsed).toEqual({
      v: 1,
      name: "Desk",
      wifi: { ssid: "Hostel-5G", password: "correct horse battery" },
      api: {
        baseUrl: "https://app.unipilot.example",
        token: payload.token,
        deviceId: payload.deviceId,
      },
      settings: {
        focusMinutes: 25,
        breakMinutes: 5,
        autoFocus: true,
        dnd: false,
      },
    });
  });

  it("refuses to build an invalid document", () => {
    expect(() =>
      buildProvisionDocument({ ...payload, wifiSsid: "" }),
    ).toThrow();
  });

  it("maps board error codes to honest copy", () => {
    expect(provisionErrorCopy("bad_sha")).toContain("damaged");
    expect(provisionErrorCopy("wifi_failed")).toContain("Wi-Fi");
    expect(provisionErrorCopy("bad_token")).toContain("token");
    expect(provisionErrorCopy(null)).toContain("Try again");
  });
});
