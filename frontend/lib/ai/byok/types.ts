/**
 * BYOK (bring your own key) provider contract.
 *
 * The adapters are provider-neutral: callers pass the same `ChatMessage[]`
 * that `lib/ai/prompt.ts` assembles (one system message + one
 * `<workspace_data>` user turn), so prompt-injection fencing and citations do
 * not depend on which provider answers.
 */
import type { ChatMessage, ProviderUsage } from "../provider";

export const BYOK_PROVIDERS = ["google", "anthropic", "openai", "other"] as const;

export type ByokProvider = (typeof BYOK_PROVIDERS)[number];

export type ByokConfig = {
  provider: ByokProvider;
  apiKey: string;
  baseUrl: string;
  model: string;
};

export type ByokChatOptions = {
  messages: readonly ChatMessage[];
  maxOutputTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
  /** Tests inject a fake; production defaults per provider. */
  fetchImpl?: typeof fetch;
};

export type ByokChatResult = {
  text: string;
  usage: ProviderUsage;
};

export type ByokVerifyOptions = {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
};

export type ByokErrorCode =
  | "not_configured"
  | "rate_limited"
  | "unavailable"
  | "rejected"
  | "blocked"
  | "invalid_response"
  | "redirect"
  | "timeout"
  | "network";

/** Sanitized provider failure. The upstream body is never stored or surfaced. */
export class ByokProviderError extends Error {
  readonly code: ByokErrorCode;
  readonly retryable: boolean;

  constructor(code: ByokErrorCode, message: string, retryable: boolean) {
    super(message);
    this.name = "ByokProviderError";
    this.code = code;
    this.retryable = retryable;
  }
}

export type ByokAdapter = {
  provider: ByokProvider;
  /** Google/Anthropic/OpenAI accept images; `other` is text-only in v1. */
  supportsVision: boolean;
  chat(config: ByokConfig, options: ByokChatOptions): Promise<ByokChatResult>;
  verify(config: ByokConfig, options?: ByokVerifyOptions): Promise<void>;
};
