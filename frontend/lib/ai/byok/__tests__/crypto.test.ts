import test from "node:test";
import assert from "node:assert/strict";

import {
  ByokCryptoError,
  decryptApiKey,
  deriveByokKey,
  encryptApiKey,
} from "../crypto";

const SECRET = "byok-test-secret-32-bytes-long";

test("round-trips an API key with AES-256-GCM", () => {
  const payload = encryptApiKey("sk-test-1234", { secret: SECRET });
  assert.match(payload, /^v1:/);
  assert.equal(payload.split(":").length, 4);
  assert.equal(payload.includes("sk-test-1234"), false);
  assert.equal(decryptApiKey(payload, { secret: SECRET }), "sk-test-1234");
});

test("uses a fresh IV for every encryption", () => {
  const first = encryptApiKey("sk-test-1234", { secret: SECRET });
  const second = encryptApiKey("sk-test-1234", { secret: SECRET });
  assert.notEqual(first, second);
  assert.notEqual(first.split(":")[1], second.split(":")[1]);
});

test("rejects a wrong secret", () => {
  const payload = encryptApiKey("sk-test-1234", { secret: SECRET });
  assert.throws(
    () => decryptApiKey(payload, { secret: "a-different-secret" }),
    ByokCryptoError,
  );
});

test("rejects a tampered ciphertext", () => {
  const payload = encryptApiKey("sk-test-1234", { secret: SECRET });
  const parts = payload.split(":");
  const data = Buffer.from(parts[3], "base64");
  data[0] ^= 1;
  parts[3] = data.toString("base64");
  assert.throws(
    () => decryptApiKey(parts.join(":"), { secret: SECRET }),
    ByokCryptoError,
  );
});

test("rejects malformed payloads and missing configuration", () => {
  assert.throws(() => decryptApiKey("not-a-payload", { secret: SECRET }), ByokCryptoError);
  assert.throws(() => decryptApiKey("v1:bad:bad:bad", { secret: SECRET }), ByokCryptoError);
  assert.throws(() => deriveByokKey("   "), ByokCryptoError);
  assert.throws(() => encryptApiKey("   ", { secret: SECRET }), ByokCryptoError);
});
