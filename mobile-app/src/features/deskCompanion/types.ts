/** Public Desk Companion shapes shared by the API, BLE and screens. */

export type DeskDevice = {
  id: string;
  name: string;
  deviceUid: string;
  firmwareVersion: string | null;
  autoFocusEnabled: boolean;
  dndEnabled: boolean;
  focusMinutes: number;
  breakMinutes: number;
  /** Server-computed liveness: seen within the last two minutes. */
  connected: boolean;
  lastSeenAt: string | null;
  tokenPrefix: string | null;
  lastTokenUsedAt: string | null;
};

export type DeskSnapshot = {
  devices: DeskDevice[];
  todayFocusMinutes: number;
  serverTime: string;
};

export type DeskDevicePatch = {
  name?: string;
  autoFocusEnabled?: boolean;
  dndEnabled?: boolean;
  focusMinutes?: number;
  breakMinutes?: number;
};

export type PairBoardResult = {
  deviceId: string;
  /** Plaintext, shown once by the server; written over BLE and never stored. */
  plaintextToken: string;
  tokenPrefix: string;
  apiBaseUrl: string | null;
};

export type FocusSessionStatus = "active" | "completed" | "abandoned";
export type FocusTriggerSource =
  | "ble_proximity"
  | "hardware_button"
  | "mobile_manual"
  | "wifi_hotspot";

export type FocusSessionDraft = {
  clientSessionUuid: string;
  plannedMinutes: number;
  status: FocusSessionStatus;
  startedAt: string;
  endedAt: string | null;
  actualMinutes: number | null;
  deviceId: string | null;
};

export type RecordSessionResult = {
  status: "created" | "updated" | "existing";
  sessionId: string;
};

export type ActiveFocusSession = {
  /** The idempotency key needed to settle the session. */
  clientSessionUuid: string;
  plannedMinutes: number;
  startedAt: string;
  deviceId: string | null;
  triggerSource: FocusTriggerSource;
};

export type BoardInfo = {
  uid: string;
  name: string;
  firmwareVersion: string;
  provisioned: boolean;
  wifi: boolean;
};

export type BoardPhase = "idle" | "focus" | "break" | "paused";

export type BoardState = {
  state: BoardPhase;
  remainingSec: number;
  sessionId: string | null;
  todayMinutes: number;
  urgent: boolean;
  nextDueMinutes: number | null;
  pendingCount: number;
  wifi: boolean;
  server: boolean;
};

export type ProvisioningDraft = {
  name: string;
  wifiSsid: string;
  wifiPassword: string;
  apiBaseUrl: string;
  focusMinutes: number;
  breakMinutes: number;
  autoFocus: boolean;
  dnd: boolean;
};

export type ProvisionPayload = ProvisioningDraft & {
  version: 1;
  token: string;
  deviceId: string;
};
