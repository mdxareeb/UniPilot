/**
 * BYOK credential encryption.
 *
 * AES-256-GCM with a 32-byte key derived from the server-only
 * `UNIPILOT_INTEGRATIONS_KEY` via HKDF-SHA256. The stored format is
 * `v1:iv:tag:ciphertext`, each component base64. A wrong key or a tampered
 * payload fails the GCM tag check and throws a sanitized error.
 *
 * Node-only: never import this module from a client component.
 */
import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";

const VERSION = "v1";
const ALGORITHM = "aes-256-gcm";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HKDF_SALT = "unipilot-byok-v1";
const HKDF_INFO = "api-key-encryption";

export class ByokCryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ByokCryptoError";
  }
}

/** Derive the 32-byte AES key; `secret` is only for tests. */
export function deriveByokKey(
  secret: string = process.env.UNIPILOT_INTEGRATIONS_KEY ?? "",
): Buffer {
  const material = secret.trim();
  if (material === "") {
    throw new ByokCryptoError("BYOK encryption is not configured on this server.");
  }
  return Buffer.from(
    hkdfSync("sha256", material, HKDF_SALT, HKDF_INFO, KEY_BYTES),
  );
}

/** Encrypt an API key into the stored `v1:iv:tag:ciphertext` format. */
export function encryptApiKey(
  apiKey: string,
  options: { secret?: string } = {},
): string {
  const plaintext = apiKey.trim();
  if (plaintext === "") {
    throw new ByokCryptoError("Enter an API key.");
  }

  const key = deriveByokKey(options.secret);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return [
    VERSION,
    iv.toString("base64"),
    tag.toString("base64"),
    ciphertext.toString("base64"),
  ].join(":");
}

/** Decrypt a stored payload; throws on malformed data, a wrong key or tamper. */
export function decryptApiKey(
  payload: string,
  options: { secret?: string } = {},
): string {
  const parts = payload.split(":");
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new ByokCryptoError("The stored API key is not readable.");
  }

  const iv = decodePart(parts[1], IV_BYTES, "iv");
  const tag = decodePart(parts[2], TAG_BYTES, "tag");
  const ciphertext = Buffer.from(parts[3], "base64");
  if (ciphertext.length === 0) {
    throw new ByokCryptoError("The stored API key is not readable.");
  }

  const key = deriveByokKey(options.secret);
  const decipher = createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new ByokCryptoError("The stored API key is not readable.");
  }
}

function decodePart(value: string, expectedBytes: number, label: string): Buffer {
  const buffer = Buffer.from(value, "base64");
  if (buffer.length !== expectedBytes) {
    throw new ByokCryptoError(`The stored API key ${label} is not readable.`);
  }
  return buffer;
}
