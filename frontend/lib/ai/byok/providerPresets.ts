/**
 * BYOK provider presets.
 *
 * The three preconfigured providers use fixed HTTPS base URLs and official
 * model slugs. Each default can be overridden per deployment with the named
 * server env var, so a model rename never requires a code change. `other`
 * takes the student's OpenAI-compatible base URL and an optional model.
 */
import type { ByokConfig, ByokProvider } from "./types";

export type PresetProvider = Exclude<ByokProvider, "other">;

export type ProviderPreset = {
  id: PresetProvider;
  label: string;
  baseUrl: string;
  defaultModel: string;
  modelEnv: string;
  supportsVision: boolean;
};

export const BYOK_PROVIDER_LABELS: Record<ByokProvider, string> = {
  google: "Google",
  anthropic: "Anthropic",
  openai: "OpenAI",
  other: "Other",
};

export const PRESETS: Record<PresetProvider, ProviderPreset> = {
  google: {
    id: "google",
    label: "Google",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    defaultModel: "gemini-4-hydrogen",
    modelEnv: "BYOK_DEFAULT_GOOGLE_MODEL",
    supportsVision: true,
  },
  anthropic: {
    id: "anthropic",
    label: "Anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-sonnet-5-5",
    modelEnv: "BYOK_DEFAULT_ANTHROPIC_MODEL",
    supportsVision: true,
  },
  openai: {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-6.2-sol",
    modelEnv: "BYOK_DEFAULT_OPENAI_MODEL",
    supportsVision: true,
  },
};

/** Used only when `other` omits its model; overridable for self-hosted gateways. */
export const OTHER_DEFAULT_MODEL = "gpt-4o-mini";

const MODEL_PATTERN = /^[A-Za-z0-9._:/@-]{1,200}$/;

type Env = Record<string, string | undefined>;

export class ByokPresetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ByokPresetError";
  }
}

export function isValidModelId(model: string): boolean {
  return MODEL_PATTERN.test(model.trim());
}

/** The preset with its env override applied, or a sanitized error. */
export function resolvePreset(
  provider: PresetProvider,
  env: Env = process.env,
): ProviderPreset {
  const preset = PRESETS[provider];
  const override = (env[preset.modelEnv] ?? "").trim();
  const model = override === "" ? preset.defaultModel : override;
  if (!isValidModelId(model)) {
    throw new ByokPresetError(
      `${preset.label}'s configured model is not a valid model id.`,
    );
  }
  return { ...preset, defaultModel: model };
}

export type ByokConfigInput = {
  provider: ByokProvider;
  apiKey: string;
  customBaseUrl?: string | null;
  customModel?: string | null;
};

/**
 * Resolve the provider/base/model without touching the network or the DB.
 * `other` requires a base URL; its model falls back to the deployment default.
 */
export function resolveByokConfig(
  input: ByokConfigInput,
  env: Env = process.env,
): ByokConfig {
  const apiKey = input.apiKey.trim();
  if (apiKey === "") throw new ByokPresetError("Enter an API key.");

  if (input.provider !== "other") {
    const preset = resolvePreset(input.provider, env);
    return {
      provider: input.provider,
      apiKey,
      baseUrl: preset.baseUrl,
      model: preset.defaultModel,
    };
  }

  const baseUrl = (input.customBaseUrl ?? "").trim();
  if (baseUrl === "") {
    throw new ByokPresetError("Enter the provider's base URL.");
  }
  const configuredModel = (input.customModel ?? "").trim();
  const model =
    configuredModel !== ""
      ? configuredModel
      : (env.BYOK_DEFAULT_OTHER_MODEL ?? "").trim() || OTHER_DEFAULT_MODEL;
  if (!isValidModelId(model)) {
    throw new ByokPresetError("Enter a valid model id.");
  }

  return { provider: "other", apiKey, baseUrl, model };
}
