/**
 * TrueTime Desk Companion BLE wire protocol (phone side).
 *
 * The same UUIDs and frame layout are implemented by the ESP32 firmware, so
 * this file is the single source of truth for both. See PROTOCOL.md.
 *
 * Everything here is pure: no BLE, no native modules, no clock. The transport
 * in `bleTransport.ts` moves these bytes over GATT; the tests pin the layout.
 */

export const DESK_SERVICE_UUID = "7d9f0001-2c4a-4b8e-9f1a-6a2f0c3b5d10";
export const DESK_CONTROL_UUID = "7d9f0002-2c4a-4b8e-9f1a-6a2f0c3b5d10";
export const DESK_DATA_UUID = "7d9f0003-2c4a-4b8e-9f1a-6a2f0c3b5d10";
export const DESK_PROVISION_STATUS_UUID = "7d9f0004-2c4a-4b8e-9f1a-6a2f0c3b5d10";
export const DESK_COMMAND_UUID = "7d9f0005-2c4a-4b8e-9f1a-6a2f0c3b5d10";
export const DESK_STATE_UUID = "7d9f0006-2c4a-4b8e-9f1a-6a2f0c3b5d10";
export const DESK_INFO_UUID = "7d9f0007-2c4a-4b8e-9f1a-6a2f0c3b5d10";

/** The provision JSON must stay below this (uint16 total in every frame). */
export const MAX_PROVISION_BYTES = 4096;
/** A conservative payload: ATT MTU 247 minus 3-byte write header and 5-byte frame header. */
export const PROVISION_CHUNK_BYTES = 180;
export const PROVISION_FRAME_HEADER_BYTES = 5;
export const PROVISION_FRAME_VERSION = 0x01;

export type ProvisionFrame = {
  sequence: number;
  totalBytes: number;
  chunk: Uint8Array;
};

/**
 * Encode the full provisioning document into ordered GATT writes.
 *
 * `[0]=0x01 [1]=sequence [2..3]=total bytes (uint16 LE) [5..]=chunk`
 *
 * Every write uses write-with-response, so the sequence can never arrive out
 * of order; the total lets the board know when the document is complete even
 * if the commit control message is lost.
 */
export function encodeProvisionFrames(
  payload: Uint8Array,
  chunkBytes: number = PROVISION_CHUNK_BYTES,
): Uint8Array[] {
  if (payload.length === 0) {
    throw new Error("The provisioning document is empty.");
  }
  if (payload.length > MAX_PROVISION_BYTES) {
    throw new Error("The provisioning document is too large.");
  }
  if (!Number.isInteger(chunkBytes) || chunkBytes < 1) {
    throw new Error("The provisioning chunk size is invalid.");
  }
  if (chunkBytes > PROVISION_CHUNK_BYTES) {
    throw new Error("The provisioning chunk size is too large for one write.");
  }
  const frames: Uint8Array[] = [];
  for (let offset = 0, sequence = 0; offset < payload.length; offset += chunkBytes, sequence += 1) {
    if (sequence > 0xff) {
      throw new Error("The provisioning document needs too many frames.");
    }
    const chunk = payload.subarray(offset, offset + chunkBytes);
    const frame = new Uint8Array(PROVISION_FRAME_HEADER_BYTES + chunk.length);
    frame[0] = PROVISION_FRAME_VERSION;
    frame[1] = sequence;
    frame[2] = payload.length & 0xff;
    frame[3] = (payload.length >> 8) & 0xff;
    frame.set(chunk, PROVISION_FRAME_HEADER_BYTES);
    frames.push(frame);
  }
  return frames;
}

/** Read a frame back; used by tests and by the firmware's C++ mirror. */
export function decodeProvisionFrame(frame: Uint8Array): ProvisionFrame | null {
  if (frame.length <= PROVISION_FRAME_HEADER_BYTES) return null;
  if (frame[0] !== PROVISION_FRAME_VERSION) return null;
  const totalBytes = frame[2] | (frame[3] << 8);
  const chunk = frame.subarray(PROVISION_FRAME_HEADER_BYTES);
  if (totalBytes === 0 || chunk.length === 0) return null;
  if (chunk.length > PROVISION_CHUNK_BYTES) return null;
  return { sequence: frame[1], totalBytes, chunk };
}

/** UTF-8 encode without TextEncoder (Hermes and Jest both lack a guarantee). */
export function utf8Encode(text: string): Uint8Array {
  const bytes: number[] = [];
  for (const char of text) {
    const codePoint = char.codePointAt(0) ?? 0xfffd;
    if (codePoint <= 0x7f) {
      bytes.push(codePoint);
    } else if (codePoint <= 0x7ff) {
      bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
    } else if (codePoint <= 0xffff) {
      bytes.push(
        0xe0 | (codePoint >> 12),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    }
  }
  return new Uint8Array(bytes);
}

/** UTF-8 decode; malformed sequences become U+FFFD instead of throwing. */
export function utf8Decode(bytes: Uint8Array): string {
  let out = "";
  for (let index = 0; index < bytes.length; ) {
    const first = bytes[index];
    let codePoint = 0xfffd;
    let width = 1;
    if (first <= 0x7f) {
      codePoint = first;
    } else if (first >= 0xc2 && first <= 0xdf && index + 1 < bytes.length) {
      const second = bytes[index + 1];
      if ((second & 0xc0) === 0x80) {
        codePoint = ((first & 0x1f) << 6) | (second & 0x3f);
        width = 2;
      }
    } else if (first >= 0xe0 && first <= 0xef && index + 2 < bytes.length) {
      const second = bytes[index + 1];
      const third = bytes[index + 2];
      if ((second & 0xc0) === 0x80 && (third & 0xc0) === 0x80) {
        codePoint = ((first & 0x0f) << 12) | ((second & 0x3f) << 6) | (third & 0x3f);
        width = 3;
        if (codePoint >= 0xd800 && codePoint <= 0xdfff) codePoint = 0xfffd;
      }
    } else if (first >= 0xf0 && first <= 0xf4 && index + 3 < bytes.length) {
      const second = bytes[index + 1];
      const third = bytes[index + 2];
      const fourth = bytes[index + 3];
      if (
        (second & 0xc0) === 0x80 &&
        (third & 0xc0) === 0x80 &&
        (fourth & 0xc0) === 0x80
      ) {
        codePoint =
          ((first & 0x07) << 18) |
          ((second & 0x3f) << 12) |
          ((third & 0x3f) << 6) |
          (fourth & 0x3f);
        width = 4;
        if (codePoint > 0x10ffff) codePoint = 0xfffd;
      }
    }
    out += String.fromCodePoint(codePoint);
    index += width;
  }
  return out;
}

const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Standard padded base64, because react-native-ble-plx writes base64 strings. */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index];
    const second = index + 1 < bytes.length ? bytes[index + 1] : 0;
    const third = index + 2 < bytes.length ? bytes[index + 2] : 0;
    const triple = (first << 16) | (second << 8) | third;
    out += BASE64_ALPHABET[(triple >> 18) & 0x3f];
    out += BASE64_ALPHABET[(triple >> 12) & 0x3f];
    out += index + 1 < bytes.length ? BASE64_ALPHABET[(triple >> 6) & 0x3f] : "=";
    out += index + 2 < bytes.length ? BASE64_ALPHABET[triple & 0x3f] : "=";
  }
  return out;
}

/** Inverse of bytesToBase64; invalid input yields an empty array. */
export function base64ToBytes(text: string): Uint8Array {
  const clean = text.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 !== 0) {
    return new Uint8Array(0);
  }
  const bytes: number[] = [];
  for (let index = 0; index < clean.length; index += 4) {
    const a = BASE64_ALPHABET.indexOf(clean[index]);
    const b = BASE64_ALPHABET.indexOf(clean[index + 1]);
    const c = clean[index + 2] === "=" ? 0 : BASE64_ALPHABET.indexOf(clean[index + 2]);
    const d = clean[index + 3] === "=" ? 0 : BASE64_ALPHABET.indexOf(clean[index + 3]);
    if (a < 0 || b < 0 || c < 0 || d < 0) return new Uint8Array(0);
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    bytes.push((triple >> 16) & 0xff);
    if (clean[index + 2] !== "=") bytes.push((triple >> 8) & 0xff);
    if (clean[index + 3] !== "=") bytes.push(triple & 0xff);
  }
  return new Uint8Array(bytes);
}
