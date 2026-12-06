import test from "node:test";
import assert from "node:assert/strict";

import {
  ByokPresetError,
  OTHER_DEFAULT_MODEL,
  resolveByokConfig,
  resolvePreset,
} from "../providerPresets";

test("uses the documented defaults", () => {
  assert.equal(resolvePreset("google", {}).defaultModel, "gemini-4-hydrogen");
  assert.equal(resolvePreset("anthropic", {}).defaultModel, "claude-sonnet-5-5");
  assert.equal(resolvePreset("openai", {}).defaultModel, "gpt-6.2-sol");
});

test("allows a deployment to override each preset model", () => {
  assert.equal(
    resolvePreset("google", { BYOK_DEFAULT_GOOGLE_MODEL: "custom-google" })
      .defaultModel,
    "custom-google",
  );
  assert.equal(
    resolvePreset("anthropic", {
      BYOK_DEFAULT_ANTHROPIC_MODEL: "custom-anthropic",
    }).defaultModel,
    "custom-anthropic",
  );
  assert.equal(
    resolvePreset("openai", { BYOK_DEFAULT_OPENAI_MODEL: "custom-openai" })
      .defaultModel,
    "custom-openai",
  );
});

test("resolves a preset config with its fixed base URL", () => {
  const config = resolveByokConfig(
    { provider: "google", apiKey: " key ", customBaseUrl: "ignored" },
    {},
  );
  assert.deepEqual(config, {
    provider: "google",
    apiKey: "key",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    model: "gemini-4-hydrogen",
  });
});

test("other requires a base URL and falls back to a model", () => {
  const config = resolveByokConfig(
    {
      provider: "other",
      apiKey: "key",
      customBaseUrl: " https://api.example.com/v1 ",
    },
    {},
  );
  assert.equal(config.baseUrl, "https://api.example.com/v1");
  assert.equal(config.model, OTHER_DEFAULT_MODEL);

  assert.equal(
    resolveByokConfig(
      {
        provider: "other",
        apiKey: "key",
        customBaseUrl: "https://api.example.com/v1",
        customModel: "llama-3.1-70b",
      },
      {},
    ).model,
    "llama-3.1-70b",
  );
  assert.equal(
    resolveByokConfig(
      {
        provider: "other",
        apiKey: "key",
        customBaseUrl: "https://api.example.com/v1",
      },
      { BYOK_DEFAULT_OTHER_MODEL: "gateway-default" },
    ).model,
    "gateway-default",
  );
});

test("rejects missing keys, base URLs and invalid model ids", () => {
  assert.throws(
    () => resolveByokConfig({ provider: "google", apiKey: "  " }, {}),
    ByokPresetError,
  );
  assert.throws(
    () => resolveByokConfig({ provider: "other", apiKey: "key" }, {}),
    ByokPresetError,
  );
  assert.throws(
    () =>
      resolveByokConfig(
        {
          provider: "other",
          apiKey: "key",
          customBaseUrl: "https://api.example.com/v1",
          customModel: "bad model",
        },
        {},
      ),
    ByokPresetError,
  );
  assert.throws(
    () => resolvePreset("google", { BYOK_DEFAULT_GOOGLE_MODEL: "bad model" }),
    ByokPresetError,
  );
});
