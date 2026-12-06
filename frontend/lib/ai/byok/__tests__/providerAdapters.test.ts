import test from "node:test";
import assert from "node:assert/strict";

import {
  byokSupportsVision,
  createByokAdapter,
} from "../providerAdapters";
import { ByokProviderError, type ByokConfig } from "../types";

const MESSAGES = [
  { role: "system" as const, content: "SYS" },
  { role: "user" as const, content: "QUESTION" },
];

function fakeFetch(body: unknown, status = 200) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: input.toString(), init });
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { fn, calls };
}

const GOOGLE: ByokConfig = {
  provider: "google",
  apiKey: "google-key",
  baseUrl: "https://generativelanguage.googleapis.com/v1beta",
  model: "gemini-4-hydrogen",
};

const ANTHROPIC: ByokConfig = {
  provider: "anthropic",
  apiKey: "anthropic-key",
  baseUrl: "https://api.anthropic.com/v1",
  model: "claude-sonnet-5-5",
};

const OPENAI: ByokConfig = {
  provider: "openai",
  apiKey: "openai-key",
  baseUrl: "https://api.openai.com/v1",
  model: "gpt-6.2-sol",
};

const OTHER: ByokConfig = {
  provider: "other",
  apiKey: "other-key",
  baseUrl: "https://api.example.com/v1",
  model: "custom-model",
};

test("Google sends the native generateContent shape and normalizes usage", async () => {
  const { fn, calls } = fakeFetch({
    candidates: [
      { content: { parts: [{ text: "Hello" }] }, finishReason: "STOP" },
    ],
    usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2 },
  });
  const result = await createByokAdapter("google").chat(GOOGLE, {
    messages: MESSAGES,
    fetchImpl: fn,
  });

  assert.deepEqual(result, {
    text: "Hello",
    usage: { promptTokens: 3, completionTokens: 2 },
  });
  assert.equal(
    calls[0].url,
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent",
  );
  const headers = calls[0].init?.headers as Record<string, string>;
  assert.equal(headers["x-goog-api-key"], "google-key");
  const body = JSON.parse(String(calls[0].init?.body)) as Record<string, unknown>;
  assert.deepEqual(body.systemInstruction, { parts: [{ text: "SYS" }] });
  assert.deepEqual(body.contents, [
    { role: "user", parts: [{ text: "QUESTION" }] },
  ]);
});

test("Anthropic sends x-api-key, version and a system field", async () => {
  const { fn, calls } = fakeFetch({
    content: [{ type: "text", text: "Hi" }],
    usage: { input_tokens: 4, output_tokens: 1 },
  });
  const result = await createByokAdapter("anthropic").chat(ANTHROPIC, {
    messages: MESSAGES,
    fetchImpl: fn,
  });

  assert.deepEqual(result, {
    text: "Hi",
    usage: { promptTokens: 4, completionTokens: 1 },
  });
  assert.equal(calls[0].url, "https://api.anthropic.com/v1/messages");
  const headers = calls[0].init?.headers as Record<string, string>;
  assert.equal(headers["x-api-key"], "anthropic-key");
  assert.equal(headers["anthropic-version"], "2023-06-01");
  const body = JSON.parse(String(calls[0].init?.body)) as Record<string, unknown>;
  assert.equal(body.system, "SYS");
  assert.deepEqual(body.messages, [{ role: "user", content: "QUESTION" }]);
});

test("OpenAI sends Bearer auth and chat/completions", async () => {
  const { fn, calls } = fakeFetch({
    choices: [
      { message: { content: "Yo" }, finish_reason: "stop" },
    ],
    usage: { prompt_tokens: 1, completion_tokens: 1 },
  });
  const result = await createByokAdapter("openai").chat(OPENAI, {
    messages: MESSAGES,
    fetchImpl: fn,
  });

  assert.equal(result.text, "Yo");
  assert.equal(calls[0].url, "https://api.openai.com/v1/chat/completions");
  const headers = calls[0].init?.headers as Record<string, string>;
  assert.equal(headers.authorization, "Bearer openai-key");
  const body = JSON.parse(String(calls[0].init?.body)) as Record<string, unknown>;
  assert.deepEqual(body.messages, [
    { role: "system", content: "SYS" },
    { role: "user", content: "QUESTION" },
  ]);
});

test("other uses the custom base URL and model", async () => {
  const { fn, calls } = fakeFetch({
    choices: [{ message: { content: "Custom" }, finish_reason: "stop" }],
  });
  const result = await createByokAdapter("other").chat(OTHER, {
    messages: MESSAGES,
    fetchImpl: fn,
  });

  assert.equal(result.text, "Custom");
  assert.equal(calls[0].url, "https://api.example.com/v1/chat/completions");
  const body = JSON.parse(String(calls[0].init?.body)) as Record<string, unknown>;
  assert.equal(body.model, "custom-model");
});

test("maps provider statuses to sanitized normalized errors", async () => {
  for (const [status, code] of [
    [401, "rejected"],
    [429, "rate_limited"],
    [500, "unavailable"],
    [302, "redirect"],
  ] as const) {
    const { fn } = fakeFetch({ error: { message: "secret detail" } }, status);
    await assert.rejects(
      createByokAdapter("openai").chat(OPENAI, {
        messages: MESSAGES,
        fetchImpl: fn,
      }),
      (error: unknown) => {
        assert.ok(error instanceof ByokProviderError);
        assert.equal(error.code, code);
        assert.equal(error.message.includes("secret detail"), false);
        return true;
      },
    );
  }
});

test("verifies preset keys against /models", async () => {
  const { fn, calls } = fakeFetch({ data: [] });
  await createByokAdapter("google").verify(GOOGLE, { fetchImpl: fn });
  assert.equal(
    calls[0].url,
    "https://generativelanguage.googleapis.com/v1beta/models",
  );
  assert.equal(calls[0].init?.method, "GET");
});

test("verifies an other key with a one-token chat request", async () => {
  const { fn, calls } = fakeFetch({ choices: [{ message: { content: "p" } }] });
  await createByokAdapter("other").verify(OTHER, { fetchImpl: fn });
  assert.equal(calls[0].url, "https://api.example.com/v1/chat/completions");
  assert.equal(calls[0].init?.method, "POST");
  const body = JSON.parse(String(calls[0].init?.body)) as Record<string, unknown>;
  assert.equal(body.max_tokens, 1);
});

test("vision capability follows the provider, not the model", () => {
  assert.equal(byokSupportsVision("google"), true);
  assert.equal(byokSupportsVision("anthropic"), true);
  assert.equal(byokSupportsVision("openai"), true);
  assert.equal(byokSupportsVision("other"), false);
});
