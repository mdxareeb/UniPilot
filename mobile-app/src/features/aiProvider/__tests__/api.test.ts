import { AiProviderApiError, createAiProviderApi } from "../api";
import { parseAiKeyStatus } from "../types";

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function setup(status = 200, body: unknown = { configured: false }) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const api = createAiProviderApi({
    baseUrl: "https://app.test",
    getToken: async () => "token",
    fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: url.toString(), init });
      return reply(status, body);
    }) as typeof fetch,
  });
  return { api, calls };
}

test("reads and parses the masked status", async () => {
  const { api, calls } = setup(200, {
    configured: true,
    provider: "google",
    keyHint: "••••a9f2",
    customBaseUrl: null,
    customModel: null,
    isEnabled: true,
    validatedAt: "2026-12-06T12:00:00Z",
  });
  await expect(api.get()).resolves.toMatchObject({
    configured: true,
    provider: "google",
    keyHint: "••••a9f2",
    isEnabled: true,
  });
  expect(calls[0].url).toBe("https://app.test/api/mobile/profile/ai-key");
  expect(calls[0].init?.headers).toMatchObject({
    Authorization: "Bearer token",
  });
});

test("sends the save payload and toggles/deletes", async () => {
  const { api, calls } = setup(200, { configured: false });
  await api.save({
    provider: "other",
    apiKey: "sk-test-1234",
    customBaseUrl: "https://api.example.com/v1",
    customModel: "llama-3",
  });
  expect(JSON.parse(String(calls[0].init?.body))).toMatchObject({
    provider: "other",
    apiKey: "sk-test-1234",
    customBaseUrl: "https://api.example.com/v1",
  });

  await api.setEnabled(false);
  expect(calls[1].init?.method).toBe("PATCH");
  expect(JSON.parse(String(calls[1].init?.body))).toEqual({ isEnabled: false });

  await api.remove();
  expect(calls[2].init?.method).toBe("DELETE");
});

test("surfaces the server's sanitized error", async () => {
  const { api } = setup(400, { error: "The provider rejected this API key." });
  await expect(
    api.save({ provider: "google", apiKey: "bad-key-123" }),
  ).rejects.toBeInstanceOf(AiProviderApiError);
  await expect(
    api.save({ provider: "google", apiKey: "bad-key-123" }),
  ).rejects.toThrow("The provider rejected this API key.");
});

test("rejects malformed status payloads", () => {
  expect(parseAiKeyStatus({ configured: true })).toBeNull();
  expect(parseAiKeyStatus({ configured: false })).toEqual({ configured: false });
});
