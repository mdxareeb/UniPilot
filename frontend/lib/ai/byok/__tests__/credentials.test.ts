import test from "node:test";
import assert from "node:assert/strict";

import { AiKeyError, validateAiKeyInput } from "../credentials";

const DEV_ENV = { NODE_ENV: "development" } as NodeJS.ProcessEnv;

test("resolves a preset config and ignores fixed fields", async () => {
  const parsed = await validateAiKeyInput(
    { provider: "google", apiKey: " sk-test-1234 " },
    DEV_ENV,
  );
  assert.equal(parsed.config.provider, "google");
  assert.equal(parsed.config.apiKey, "sk-test-1234");
  assert.equal(parsed.customBaseUrl, null);
  assert.equal(parsed.isEnabled, true);
});

test("rejects custom base/model on a preset provider", async () => {
  await assert.rejects(
    () =>
      validateAiKeyInput(
        {
          provider: "openai",
          apiKey: "sk-test-1234",
          customBaseUrl: "https://api.example.com/v1",
        },
        DEV_ENV,
      ),
    AiKeyError,
  );
});

test("requires and normalizes an other base URL", async () => {
  await assert.rejects(
    () =>
      validateAiKeyInput(
        { provider: "other", apiKey: "sk-test-1234" },
        DEV_ENV,
      ),
    AiKeyError,
  );

  const parsed = await validateAiKeyInput(
    {
      provider: "other",
      apiKey: "sk-test-1234",
      customBaseUrl: "http://localhost:11434/v1/",
      customModel: "llama-3",
    },
    DEV_ENV,
  );
  assert.equal(parsed.customBaseUrl, "http://localhost:11434/v1");
  assert.equal(parsed.config.model, "llama-3");
});

test("rejects unsafe other URLs and short keys", async () => {
  await assert.rejects(
    () =>
      validateAiKeyInput(
        {
          provider: "other",
          apiKey: "sk-test-1234",
          customBaseUrl: "http://10.0.0.2/v1",
        },
        DEV_ENV,
      ),
    AiKeyError,
  );
  await assert.rejects(
    () =>
      validateAiKeyInput(
        { provider: "google", apiKey: "short" },
        DEV_ENV,
      ),
    AiKeyError,
  );
  await assert.rejects(
    () =>
      validateAiKeyInput(
        {
          provider: "other",
          apiKey: "sk-test-1234",
          customBaseUrl: "https://user:pass@api.example.com/v1",
        },
        DEV_ENV,
      ),
    AiKeyError,
  );
});
