/**
 * The native BLE edge. Everything protocol-shaped lives in pure modules; this
 * file only moves bytes over GATT and translates platform failures into one
 * small copy vocabulary.
 *
 * react-native-ble-plx is loaded lazily so Expo Go/web and Jest can import the
 * screen without a native-module crash; the first scan reports "unsupported"
 * when the module or the platform is missing.
 */
import { PermissionsAndroid, Platform, type Permission } from "react-native";
import type {
  BleError as PlxBleError,
  BleManager as BleManagerType,
  Characteristic,
  Device,
  Subscription,
} from "react-native-ble-plx";
import * as Crypto from "expo-crypto";

import {
  base64ToBytes,
  bytesToBase64,
  DESK_COMMAND_UUID,
  DESK_CONTROL_UUID,
  DESK_DATA_UUID,
  DESK_INFO_UUID,
  DESK_PROVISION_STATUS_UUID,
  DESK_SERVICE_UUID,
  DESK_STATE_UUID,
  encodeProvisionFrames,
  PROVISION_CHUNK_BYTES,
  utf8Decode,
  utf8Encode,
} from "./protocol";
import {
  isTerminalProvisionStatus,
  parseBoardInfo,
  parseBoardState,
  parseProvisionStatus,
  provisionErrorCopy,
  uidFromAdvertisedName,
  type ProvisionStatus,
} from "./bleProvisioning";
import {
  ProximityTracker,
  type ProximityState,
} from "./bleProximity";
import type { BoardInfo, BoardState } from "./types";

export type BleFailureKind =
  | "unsupported"
  | "permission"
  | "bluetooth_off"
  | "not_found"
  | "connect"
  | "provision"
  | "timeout"
  | "io";

export class BleFailure extends Error {
  readonly kind: BleFailureKind;
  readonly code: string | null;

  constructor(kind: BleFailureKind, message: string, code: string | null = null) {
    super(message);
    this.name = "BleFailure";
    this.kind = kind;
    this.code = code;
  }
}

export type DeskScanResult = {
  id: string;
  name: string | null;
  uid: string | null;
  rssi: number | null;
};

export type ProximityProbe = {
  state: ProximityState;
  rssi: number | null;
  samples: number;
};

export type DeskConnection = {
  deviceId: string;
  info: () => Promise<BoardInfo>;
  provision: (document: string) => Promise<void>;
  sendCommand: (command: Record<string, unknown>) => Promise<void>;
  readState: () => Promise<BoardState>;
  monitorState: (listener: (state: BoardState) => void) => Subscription;
  disconnect: () => Promise<void>;
};

let manager: BleManagerType | null = null;
let managerModule: typeof import("react-native-ble-plx") | null = null;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function loadManager(): Promise<BleManagerType> {
  if (manager !== null) return manager;
  try {
    managerModule = await import("react-native-ble-plx");
    manager = new managerModule.BleManager();
    return manager;
  } catch {
    throw new BleFailure(
      "unsupported",
      "Bluetooth setup isn't in this app build. Install the latest UniPilot build and try again.",
    );
  }
}

export function isBlePlatformSupported(): boolean {
  return Platform.OS === "android" || Platform.OS === "ios";
}

async function ensurePermissions(): Promise<void> {
  if (Platform.OS !== "android") return;
  const api = typeof Platform.Version === "number" ? Platform.Version : Number(Platform.Version);
  try {
    if (api >= 31) {
      const missing: Permission[] = [];
      if (!(await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN))) {
        missing.push(PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN);
      }
      if (!(await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT))) {
        missing.push(PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT);
      }
      if (missing.length === 0) return;
      const result = await PermissionsAndroid.requestMultiple(missing);
      const granted = missing.every(
        (permission) => result[permission] === PermissionsAndroid.RESULTS.GRANTED,
      );
      if (!granted) {
        throw new BleFailure(
          "permission",
          "Allow Nearby devices so UniPilot can find and set up your desk.",
        );
      }
      return;
    }
    if (api >= 23) {
      if (await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION)) {
        return;
      }
      const result = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
      );
      if (result !== PermissionsAndroid.RESULTS.GRANTED) {
        throw new BleFailure(
          "permission",
          "Allow location while finding the desk. Android requires it for Bluetooth on this version.",
        );
      }
    }
  } catch (error) {
    if (error instanceof BleFailure) throw error;
    throw new BleFailure(
      "permission",
      "Android couldn't grant Bluetooth access. Check the app's permissions and try again.",
    );
  }
}

async function ensureReady(): Promise<BleManagerType> {
  if (!isBlePlatformSupported()) {
    throw new BleFailure(
      "unsupported",
      "The Desk Companion needs the Android app. Bluetooth setup isn't available here.",
    );
  }
  await ensurePermissions();
  const ble = await loadManager();
  let state: string;
  try {
    state = await ble.state();
  } catch {
    throw new BleFailure(
      "io",
      "Bluetooth isn't available right now. Turn Bluetooth on and try again.",
    );
  }
  if (state === "PoweredOff") {
    throw new BleFailure("bluetooth_off", "Turn Bluetooth on to find your desk.");
  }
  if (state === "Unauthorized") {
    throw new BleFailure(
      "permission",
      "Allow Bluetooth for UniPilot in Android settings, then try again.",
    );
  }
  if (state !== "PoweredOn") {
    throw new BleFailure(
      "io",
      "Bluetooth is still starting. Wait a moment and try again.",
    );
  }
  return ble;
}

function rssiOf(device: Device): number | null {
  return typeof device.rssi === "number" ? device.rssi : null;
}

function nameOf(device: Device): string | null {
  const name = device.localName ?? device.name;
  return typeof name === "string" && name.trim() !== "" ? name.trim() : null;
}

function mapScanError(error: PlxBleError): BleFailure {
  if (error.message.toLowerCase().includes("powered off")) {
    return new BleFailure("bluetooth_off", "Turn Bluetooth on to find your desk.");
  }
  return new BleFailure(
    "io",
    "Bluetooth scanning failed. Turn Bluetooth off and on, then try again.",
  );
}

/**
 * Scan for UniPilot desk boards for a fixed window. Duplicate advertisements
 * update the same row with the freshest RSSI, so the list never grows from a
 * chatty advert.
 */
export async function scanForDesks(options: {
  durationMs?: number;
  onSample?: (device: DeskScanResult) => void;
} = {}): Promise<DeskScanResult[]> {
  const durationMs = options.durationMs ?? 6_000;
  const ble = await ensureReady();
  const found = new Map<string, DeskScanResult>();
  let scanError: PlxBleError | null = null;

  try {
    await ble.startDeviceScan(
      [DESK_SERVICE_UUID],
      { allowDuplicates: true },
      (error, device) => {
        if (error !== null) {
          scanError = error;
          return;
        }
        if (device === null) return;
        const name = nameOf(device);
        const uid = uidFromAdvertisedName(name);
        // The service UUID is unique to UniPilot; a missing scan-response name
        // is still selectable because the info characteristic carries the UID.
        const row: DeskScanResult = {
          id: device.id,
          name,
          uid,
          rssi: rssiOf(device),
        };
        found.set(device.id, row);
        options.onSample?.(row);
      },
    );
    await delay(durationMs);
  } catch (error) {
    if (error instanceof BleFailure) throw error;
    throw new BleFailure(
      "io",
      "Bluetooth scanning failed. Turn Bluetooth off and on, then try again.",
    );
  } finally {
    await ble.stopDeviceScan().catch(() => undefined);
  }

  if (scanError !== null) throw mapScanError(scanError);
  return [...found.values()].sort(
    (left, right) => (right.rssi ?? -127) - (left.rssi ?? -127),
  );
}

/**
 * One manual proximity read: scan for the named board and classify its RSSI
 * with the pure hysteresis tracker. It never connects, so it cannot disturb a
 * focus session running on the board.
 */
export async function probeDeskProximity(
  deviceUid: string,
  options: { durationMs?: number } = {},
): Promise<ProximityProbe> {
  const tracker = new ProximityTracker();
  const target = deviceUid.trim().toUpperCase();
  await scanForDesks({
    durationMs: options.durationMs ?? 6_000,
    onSample: (device) => {
      if (device.uid === target && device.rssi !== null) {
        tracker.push(device.rssi, Date.now());
      }
    },
  });
  return {
    state: tracker.stateAt(Date.now()),
    rssi: tracker.lastRssi,
    samples: tracker.sampleCount,
  };
}

/**
 * Best-effort bond/NVS wipe before the owner unpairs the board on the server.
 * The board restarts immediately, so a failed disconnect after the command is
 * expected; only not finding or reaching the board is a soft failure.
 */
export async function wipeDeskBoard(
  deviceUid: string,
): Promise<{ wiped: boolean; error: string | null }> {
  const target = deviceUid.trim().toUpperCase();
  try {
    const rows = await scanForDesks({ durationMs: 5_000 });
    const row = rows.find((candidate) => candidate.uid === target);
    if (row === undefined) {
      return {
        wiped: false,
        error: "The board wasn't in range. Hold BOOT for 5 seconds to clear its bond.",
      };
    }
    const connection = await connectToDesk(row.id);
    try {
      await connection.sendCommand({ op: "wipe" });
    } finally {
      await connection.disconnect().catch(() => undefined);
    }
    return { wiped: true, error: null };
  } catch (caught) {
    return { wiped: false, error: bleFailureCopy(caught) };
  }
}

function textOf(characteristic: Characteristic): string {
  if (characteristic.value === null) {
    throw new BleFailure("io", "The desk sent an empty reply. Try again.");
  }
  return utf8Decode(base64ToBytes(characteristic.value));
}

function safeText(characteristic: Characteristic): string | null {
  try {
    return textOf(characteristic);
  } catch {
    return null;
  }
}

function wrapIo(error: unknown, fallback: string): BleFailure {
  if (error instanceof BleFailure) return error;
  return new BleFailure("io", fallback);
}

export async function connectToDesk(deviceId: string): Promise<DeskConnection> {
  const ble = await ensureReady();
  let device: Device;
  try {
    device = await ble.connectToDevice(deviceId, { timeout: 15_000 });
    await device.discoverAllServicesAndCharacteristics();
    if (Platform.OS === "android") {
      await device.requestMTU(512).catch(() => undefined);
    }
  } catch {
    await ble.cancelDeviceConnection(deviceId).catch(() => undefined);
    throw new BleFailure(
      "connect",
      "Couldn't connect. Keep the phone close, make sure the board is in setup mode, and try again.",
    );
  }

  const subscriptions: Subscription[] = [];

  const readInfo = async (): Promise<BoardInfo> => {
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const characteristic = await device.readCharacteristicForService(
          DESK_SERVICE_UUID,
          DESK_INFO_UUID,
        );
        const info = parseBoardInfo(textOf(characteristic));
        if (info === null) break;
        return info;
      } catch (error) {
        lastError = error;
        await delay(300);
      }
    }
    if (lastError instanceof BleFailure) throw lastError;
    throw new BleFailure(
      "io",
      "The board didn't identify itself. Update its firmware and try again.",
    );
  };

  const writeJson = async (characteristicUuid: string, value: unknown): Promise<void> => {
    const text = JSON.stringify(value);
    await device
      .writeCharacteristicWithResponseForService(
        DESK_SERVICE_UUID,
        characteristicUuid,
        bytesToBase64(utf8Encode(text)),
      )
      .catch(() => {
        throw new BleFailure(
          "io",
          "The desk didn't accept that. Keep the phone close, accept Android's pairing prompt if it appears, and try again.",
        );
      });
  };

  const provision = async (document: string): Promise<void> => {
    const bytes = utf8Encode(document);
    // A write carries ATT payload minus 3; keep 5 bytes for the frame header.
    // Android 14 defaults to 517, older devices fall back to 23 until MTU
    // negotiation succeeds, so never assume 512.
    const mtu = typeof device.mtu === "number" ? device.mtu : 23;
    const chunkBytes = Math.max(
      15,
      Math.min(PROVISION_CHUNK_BYTES, mtu - 8),
    );
    const frames = encodeProvisionFrames(bytes, chunkBytes);
    const digest = await Crypto.digestStringAsync(
      Crypto.CryptoDigestAlgorithm.SHA256,
      document,
      { encoding: Crypto.CryptoEncoding.HEX },
    );

    let settle: ((status: ProvisionStatus) => void) | null = null;
    const settled = new Promise<ProvisionStatus>((resolve) => {
      settle = resolve;
    });
    const subscription = device.monitorCharacteristicForService(
      DESK_SERVICE_UUID,
      DESK_PROVISION_STATUS_UUID,
      (error, characteristic) => {
        if (error !== null || characteristic === null) return;
        const text = safeText(characteristic);
        if (text === null) return;
        const status = parseProvisionStatus(text);
        if (status === null || !isTerminalProvisionStatus(status)) return;
        settle?.(status);
      },
    );
    subscriptions.push(subscription);

    try {
      await writeJson(DESK_CONTROL_UUID, {
        op: "provision.begin",
        total: bytes.length,
        sha256: digest.toLowerCase(),
      });
      for (const frame of frames) {
        await device
          .writeCharacteristicWithResponseForService(
            DESK_SERVICE_UUID,
            DESK_DATA_UUID,
            bytesToBase64(frame),
          )
          .catch(() => {
            throw new BleFailure(
              "provision",
              "The setup data stopped partway. Keep the phone close and try again.",
            );
          });
      }
      await writeJson(DESK_CONTROL_UUID, { op: "provision.commit" });

      const status = await withTimeout(settled, 30_000, () =>
        new BleFailure(
          "timeout",
          "The board didn't confirm setup. Keep the phone close and try again.",
        ),
      );
      if (status.state === "error") {
        throw new BleFailure(
          "provision",
          provisionErrorCopy(status.code),
          status.code,
        );
      }
      if (status.state !== "saved") {
        throw new BleFailure(
          "provision",
          "The board didn't finish saving setup. Try again.",
        );
      }
    } finally {
      subscription.remove();
      const index = subscriptions.indexOf(subscription);
      if (index >= 0) subscriptions.splice(index, 1);
    }
  };

  const sendCommand = async (command: Record<string, unknown>): Promise<void> => {
    await writeJson(DESK_COMMAND_UUID, command);
  };

  const readState = async (): Promise<BoardState> => {
    try {
      const characteristic = await device.readCharacteristicForService(
        DESK_SERVICE_UUID,
        DESK_STATE_UUID,
      );
      const state = parseBoardState(textOf(characteristic));
      if (state === null) {
        throw new BleFailure("io", "The desk sent an unreadable state. Try again.");
      }
      return state;
    } catch (error) {
      throw wrapIo(error, "Couldn't read the desk's state. Try again.");
    }
  };

  const monitorState = (listener: (state: BoardState) => void): Subscription => {
    const subscription = device.monitorCharacteristicForService(
      DESK_SERVICE_UUID,
      DESK_STATE_UUID,
      (error, characteristic) => {
        if (error !== null || characteristic === null) return;
        const text = safeText(characteristic);
        if (text === null) return;
        const state = parseBoardState(text);
        if (state !== null) listener(state);
      },
    );
    subscriptions.push(subscription);
    return subscription;
  };

  const disconnect = async (): Promise<void> => {
    for (const subscription of subscriptions.splice(0)) {
      subscription.remove();
    }
    await device.cancelConnection().catch(() => undefined);
  };

  return {
    deviceId,
    info: readInfo,
    provision,
    sendCommand,
    readState,
    monitorState,
    disconnect,
  };
}

function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  onTimeout: () => Error,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(onTimeout());
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** One sentence for any failure, safe to render directly. */
export function bleFailureCopy(error: unknown): string {
  if (error instanceof BleFailure) return error.message;
  return "Bluetooth couldn't finish that. Keep the phone close and try again.";
}
