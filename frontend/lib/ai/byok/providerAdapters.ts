/**
 * Provider adapters for BYOK chat.
 *
 * Every adapter consumes the provider-neutral `ChatMessage[]` built by
 * `lib/ai/prompt.ts`, so the `<workspace_data>` injection boundary and the
 * citation contract are identical across Google, Anthropic and OpenAI-
 * compatible endpoints. Errors are normalized to `ByokProviderError`; upstream
 * response bodies are never surfaced or logged.
 */
import type { ChatMessage } from "../provider";
import { safeFetch } from "./ssrf";
import { ByokUrlError } from "./ssrf";
import {
  ByokProviderError,
  type ByokAdapter,
  type ByokChatOptions,
  type ByokChatResult,
  type ByokConfig,
  type ByokProvider,
  type ByokVerifyOptions,
} from "./types";

const DEFAULT_MAX_TOKENS = 2048;
const DEFAULT_TEMPERATURE = 0.2;
const MAX_OUTPUT_TOKENS = 4096;
const REQUEST_TIMEOUT_MS = 45_000;
const VERIFY_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_CHARS = 1_000_000;

type JsonResponse = { status: number; body: unknown };

function statusError(status: number): ByokProviderError {
  if (status === 401 || status === 403) {
    return new ByokProviderError(
      "rejected",
      "The provider rejected this API key. Check the key and try again.",
      false,
    );
  }
  if (status === 429) {
    return new ByokProviderError(
      "rate_limited",
      "The provider is rate-limiting this key. Try again later.",
      true,
    );
  }
  if (status >= 500) {
    return new ByokProviderError(
      "unavailable",
      "The provider is temporarily unavailable. Try again later.",
      true,
    );
  }
  return new ByokProviderError(
    "rejected",
    "The provider rejected the request. Check the model and key.",
    false,
  );
}

async function requestJson(
  url: string,
  init: RequestInit,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<JsonResponse> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? REQUEST_TIMEOUT_MS,
  );

  try {
    const response = await fetchImpl(url, {
      ...init,
      redirect: "manual",
      signal: controller.signal,
    });
    if (response.status >= 300 && response.status < 400) {
      throw new ByokProviderError(
        "redirect",
        "The provider returned a redirect, which is not allowed.",
        false,
      );
    }
    const text = await response.text();
    if (text.length > MAX_RESPONSE_CHARS) {
      throw new ByokProviderError(
        "invalid_response",
        "The provider returned an unusable response.",
        false,
      );
    }
    let body: unknown = null;
    if (text.trim() !== "") {
      try {
        body = JSON.parse(text);
      } catch {
        throw new ByokProviderError(
          "invalid_response",
          "The provider returned an unusable response.",
          false,
        );
      }
    }
    if (response.status < 200 || response.status >= 300) {
      throw statusError(response.status);
    }
    return { status: response.status, body };
  } catch (error) {
    if (error instanceof ByokProviderError) throw error;
    if (error instanceof ByokUrlError) {
      throw new ByokProviderError(
        error.code === "timeout"
          ? "timeout"
          : error.code === "redirect"
            ? "redirect"
            : "network",
        error.code === "blocked_host"
          ? "That provider host is not allowed."
          : "Could not reach the provider.",
        error.code !== "blocked_host" && error.code !== "invalid_url",
      );
    }
    if (error instanceof Error && error.name === "AbortError") {
      throw new ByokProviderError(
        "timeout",
        "The provider request timed out.",
        true,
      );
    }
    throw new ByokProviderError(
      "network",
      "Could not reach the provider.",
      true,
    );
  } finally {
    clearTimeout(timer);
  }
}

function fetchFor(provider: ByokProvider): typeof fetch {
  return provider === "other"
    ? (safeFetch as unknown as typeof fetch)
    : fetch;
}

function systemAndConversation(messages: readonly ChatMessage[]): {
  system: string | null;
  conversation: Array<{ role: "user" | "assistant"; content: string }>;
} {
  const systemParts: string[] = [];
  const conversation: Array<{ role: "user" | "assistant"; content: string }> =
    [];

  for (const message of messages) {
    if (message.role === "system") {
      systemParts.push(message.content);
      continue;
    }
    const role = message.role === "assistant" ? "assistant" : "user";
    const last = conversation.at(-1);
    if (last !== undefined && last.role === role) {
      last.content = `${last.content}\n\n${message.content}`;
      continue;
    }
    conversation.push({ role, content: message.content });
  }

  return {
    system: systemParts.length > 0 ? systemParts.join("\n\n") : null,
    conversation,
  };
}

function boundedTokens(value: number | undefined): number {
  const tokens = value ?? DEFAULT_MAX_TOKENS;
  return Math.min(Math.max(Math.trunc(tokens), 1), MAX_OUTPUT_TOKENS);
}

function boundedTemperature(value: number | undefined): number {
  const temperature = value ?? DEFAULT_TEMPERATURE;
  return Math.min(Math.max(temperature, 0), 1);
}

function numberOrZero(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function parseGoogle(body: unknown): ByokChatResult {
  const data = body as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: unknown }> };
      finishReason?: string;
    }>;
    promptFeedback?: { blockReason?: string };
    usageMetadata?: {
      promptTokenCount?: unknown;
      candidatesTokenCount?: unknown;
    };
  };
  const candidate = data.candidates?.[0];
  const blockedReasons = new Set([
    "SAFETY",
    "BLOCKLIST",
    "PROHIBITED_CONTENT",
    "RECITATION",
  ]);
  if (
    data.promptFeedback?.blockReason !== undefined ||
    blockedReasons.has(candidate?.finishReason ?? "")
  ) {
    throw new ByokProviderError(
      "blocked",
      "The provider declined to process this content.",
      false,
    );
  }
  const text = (candidate?.content?.parts ?? [])
    .map((part) => (typeof part.text === "string" ? part.text : ""))
    .join("")
    .trim();
  if (text === "") {
    throw new ByokProviderError(
      "invalid_response",
      "The provider returned no text.",
      false,
    );
  }
  return {
    text,
    usage: {
      promptTokens: numberOrZero(data.usageMetadata?.promptTokenCount),
      completionTokens: numberOrZero(data.usageMetadata?.candidatesTokenCount),
    },
  };
}

function parseAnthropic(body: unknown): ByokChatResult {
  const data = body as {
    content?: Array<{ type?: string; text?: unknown }>;
    stop_reason?: string;
    usage?: { input_tokens?: unknown; output_tokens?: unknown };
  };
  if (data.stop_reason === "refusal") {
    throw new ByokProviderError(
      "blocked",
      "The provider declined to process this content.",
      false,
    );
  }
  const text = (data.content ?? [])
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text as string)
    .join("")
    .trim();
  if (text === "") {
    throw new ByokProviderError(
      "invalid_response",
      "The provider returned no text.",
      false,
    );
  }
  return {
    text,
    usage: {
      promptTokens: numberOrZero(data.usage?.input_tokens),
      completionTokens: numberOrZero(data.usage?.output_tokens),
    },
  };
}

function openAiContent(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .map((part) =>
      typeof part === "object" &&
      part !== null &&
      typeof (part as { text?: unknown }).text === "string"
        ? ((part as { text: string }).text)
        : "",
    )
    .join("");
}

function parseOpenAi(body: unknown): ByokChatResult {
  const data = body as {
    choices?: Array<{
      message?: { content?: unknown };
      finish_reason?: string;
    }>;
    usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
  };
  const choice = data.choices?.[0];
  if (choice?.finish_reason === "content_filter") {
    throw new ByokProviderError(
      "blocked",
      "The provider declined to process this content.",
      false,
    );
  }
  const text = openAiContent(choice?.message?.content).trim();
  if (text === "") {
    throw new ByokProviderError(
      "invalid_response",
      "The provider returned no text.",
      false,
    );
  }
  return {
    text,
    usage: {
      promptTokens: numberOrZero(data.usage?.prompt_tokens),
      completionTokens: numberOrZero(data.usage?.completion_tokens),
    },
  };
}

async function googleChat(
  config: ByokConfig,
  options: ByokChatOptions,
): Promise<ByokChatResult> {
  const { system, conversation } = systemAndConversation(options.messages);
  const body: Record<string, unknown> = {
    contents: conversation.map((message) => ({
      role: message.role === "assistant" ? "model" : "user",
      parts: [{ text: message.content }],
    })),
    generationConfig: {
      temperature: boundedTemperature(options.temperature),
      maxOutputTokens: boundedTokens(options.maxOutputTokens),
    },
  };
  if (system !== null) {
    body.systemInstruction = { parts: [{ text: system }] };
  }

  const response = await requestJson(
    `${config.baseUrl}/models/${encodeURIComponent(config.model)}:generateContent`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": config.apiKey,
      },
      body: JSON.stringify(body),
    },
    {
      fetchImpl: options.fetchImpl ?? fetchFor("google"),
      timeoutMs: REQUEST_TIMEOUT_MS,
    },
  );
  return parseGoogle(response.body);
}

async function anthropicChat(
  config: ByokConfig,
  options: ByokChatOptions,
): Promise<ByokChatResult> {
  const { system, conversation } = systemAndConversation(options.messages);
  const body: Record<string, unknown> = {
    model: config.model,
    max_tokens: boundedTokens(options.maxOutputTokens),
    temperature: boundedTemperature(options.temperature),
    messages: conversation,
  };
  if (system !== null) body.system = system;

  const response = await requestJson(
    `${config.baseUrl}/messages`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": config.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify(body),
    },
    {
      fetchImpl: options.fetchImpl ?? fetchFor("anthropic"),
      timeoutMs: REQUEST_TIMEOUT_MS,
    },
  );
  return parseAnthropic(response.body);
}

async function openAiChat(
  config: ByokConfig,
  options: ByokChatOptions,
): Promise<ByokChatResult> {
  const body = {
    model: config.model,
    messages: options.messages.map((message) => ({
      role: message.role,
      content: message.content,
    })),
    max_tokens: boundedTokens(options.maxOutputTokens),
    temperature: boundedTemperature(options.temperature),
  };

  const response = await requestJson(
    completionsUrl(config.baseUrl),
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(body),
    },
    {
      fetchImpl: options.fetchImpl ?? fetchFor(config.provider),
      timeoutMs: REQUEST_TIMEOUT_MS,
    },
  );
  return parseOpenAi(response.body);
}

function completionsUrl(baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  return /\/chat\/completions$/.test(base)
    ? base
    : `${base}/chat/completions`;
}

async function googleVerify(
  config: ByokConfig,
  options: ByokVerifyOptions = {},
): Promise<void> {
  await requestJson(
    `${config.baseUrl}/models`,
    {
      method: "GET",
      headers: { "x-goog-api-key": config.apiKey },
    },
    {
      fetchImpl: options.fetchImpl ?? fetchFor("google"),
      timeoutMs: VERIFY_TIMEOUT_MS,
    },
  );
}

async function anthropicVerify(
  config: ByokConfig,
  options: ByokVerifyOptions = {},
): Promise<void> {
  await requestJson(
    `${config.baseUrl}/models`,
    {
      method: "GET",
      headers: {
        "x-api-key": config.apiKey,
        "anthropic-version": "2023-06-01",
      },
    },
    {
      fetchImpl: options.fetchImpl ?? fetchFor("anthropic"),
      timeoutMs: VERIFY_TIMEOUT_MS,
    },
  );
}

async function openAiVerify(
  config: ByokConfig,
  options: ByokVerifyOptions = {},
): Promise<void> {
  await requestJson(
    `${config.baseUrl}/models`,
    {
      method: "GET",
      headers: { authorization: `Bearer ${config.apiKey}` },
    },
    {
      fetchImpl: options.fetchImpl ?? fetchFor(config.provider),
      timeoutMs: VERIFY_TIMEOUT_MS,
    },
  );
}

async function otherVerify(
  config: ByokConfig,
  options: ByokVerifyOptions = {},
): Promise<void> {
  await requestJson(
    completionsUrl(config.baseUrl),
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 1,
        temperature: 0,
      }),
    },
    {
      fetchImpl: options.fetchImpl ?? fetchFor("other"),
      timeoutMs: VERIFY_TIMEOUT_MS,
    },
  );
}

const GOOGLE: ByokAdapter = {
  provider: "google",
  supportsVision: true,
  chat: googleChat,
  verify: googleVerify,
};

const ANTHROPIC: ByokAdapter = {
  provider: "anthropic",
  supportsVision: true,
  chat: anthropicChat,
  verify: anthropicVerify,
};

const OPENAI: ByokAdapter = {
  provider: "openai",
  supportsVision: true,
  chat: openAiChat,
  verify: openAiVerify,
};

const OTHER: ByokAdapter = {
  provider: "other",
  supportsVision: false,
  chat: openAiChat,
  verify: otherVerify,
};

/** The adapter for a stored provider id. */
export function createByokAdapter(provider: ByokProvider): ByokAdapter {
  switch (provider) {
    case "google":
      return GOOGLE;
    case "anthropic":
      return ANTHROPIC;
    case "openai":
      return OPENAI;
    case "other":
      return OTHER;
  }
}

/** Vision capability is a property of the provider, not the model string. */
export function byokSupportsVision(provider: ByokProvider): boolean {
  return createByokAdapter(provider).supportsVision;
}
