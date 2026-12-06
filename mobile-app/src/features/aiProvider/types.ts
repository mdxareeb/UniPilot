export const AI_PROVIDERS = ["google", "anthropic", "openai", "other"] as const;

export type AiProvider = (typeof AI_PROVIDERS)[number];

export type AiKeyStatus =
  | { configured: false }
  | {
      configured: true;
      provider: AiProvider;
      keyHint: string;
      customBaseUrl: string | null;
      customModel: string | null;
      isEnabled: boolean;
      validatedAt: string | null;
    };

export type SaveAiKeyInput = {
  provider: AiProvider;
  apiKey: string;
  customBaseUrl?: string | null;
  customModel?: string | null;
  isEnabled?: boolean;
};

export const AI_PROVIDER_LABELS: Record<AiProvider, string> = {
  google: "Google",
  anthropic: "Anthropic",
  openai: "OpenAI",
  other: "Other",
};

export const AI_PROVIDER_MODELS: Record<AiProvider, string> = {
  google: "gemini-4-hydrogen",
  anthropic: "claude-sonnet-5-5",
  openai: "gpt-6.2-sol",
  other: "OpenAI-compatible",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function isProvider(value: unknown): value is AiProvider {
  return (
    typeof value === "string" &&
    (AI_PROVIDERS as readonly string[]).includes(value)
  );
}

export function parseAiKeyStatus(value: unknown): AiKeyStatus | null {
  if (!isRecord(value)) return null;
  if (value.configured === false) return { configured: false };
  if (value.configured !== true) return null;
  const provider = value.provider;
  const keyHint = str(value.keyHint);
  if (!isProvider(provider) || keyHint === null) return null;
  return {
    configured: true,
    provider,
    keyHint,
    customBaseUrl: str(value.customBaseUrl),
    customModel: str(value.customModel),
    isEnabled: value.isEnabled === true,
    validatedAt: str(value.validatedAt),
  };
}
