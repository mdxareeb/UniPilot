/**
 * BYOK credential service (server-only).
 *
 * Reads/writes `user_ai_credentials` through the service-role client. The
 * encrypted key and plaintext never leave this module except as a decrypted
 * config for a server-side inference call. API responses only ever receive the
 * masked `AiKeyStatus` shape.
 */
import { createServiceClient } from "@/lib/supabase/service";
import { createByokAdapter } from "./providerAdapters";
import { resolveByokConfig } from "./providerPresets";
import {
  encryptApiKey,
  decryptApiKey,
  ByokCryptoError,
} from "./crypto";
import { maskApiKey } from "./keyHint";
import { ByokPresetError } from "./providerPresets";
import {
  ByokProviderError,
  BYOK_PROVIDERS,
  type ByokChatResult,
  type ByokConfig,
  type ByokProvider,
} from "./types";
import {
  ByokUrlError,
  validateCustomBaseUrl,
} from "./ssrf";

export type AiKeyStatus =
  | { configured: false }
  | {
      configured: true;
      provider: ByokProvider;
      keyHint: string;
      customBaseUrl: string | null;
      customModel: string | null;
      isEnabled: boolean;
      validatedAt: string | null;
    };

export type SaveAiKeyInput = {
  provider: ByokProvider;
  apiKey: string;
  customBaseUrl?: string | null;
  customModel?: string | null;
  isEnabled?: boolean;
};

export type ActiveAiCredential = {
  config: ByokConfig;
  adapter: ReturnType<typeof createByokAdapter>;
};

export class AiKeyError extends Error {
  readonly status: 400 | 404 | 500;

  constructor(status: 400 | 404 | 500, message: string) {
    super(message);
    this.name = "AiKeyError";
    this.status = status;
  }
}

const GENERIC_ERROR = "Something went wrong. Please try again.";

function isByokProvider(value: unknown): value is ByokProvider {
  return (
    typeof value === "string" &&
    (BYOK_PROVIDERS as readonly string[]).includes(value)
  );
}

function normalizeProvider(value: unknown): ByokProvider {
  if (!isByokProvider(value)) {
    throw new AiKeyError(400, "Choose a supported AI provider.");
  }
  return value;
}

function normalizeApiKey(value: unknown): string {
  if (typeof value !== "string") {
    throw new AiKeyError(400, "Enter an API key.");
  }
  const key = value.trim();
  if (key.length < 8 || key.length > 4096) {
    throw new AiKeyError(400, "Enter a valid API key.");
  }
  return key;
}

function normalizeEnabled(value: unknown, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") {
    throw new AiKeyError(400, "The enabled setting must be true or false.");
  }
  return value;
}

/**
 * Validate the save payload and resolve the provider/base/model. For `other`
 * this also runs the SSRF check and stores the normalized URL.
 */
export async function validateAiKeyInput(
  input: unknown,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{
  config: ByokConfig;
  customBaseUrl: string | null;
  customModel: string | null;
  isEnabled: boolean;
}> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new AiKeyError(400, "Send a valid AI provider request.");
  }
  const record = input as Record<string, unknown>;
  const provider = normalizeProvider(record.provider);
  const apiKey = normalizeApiKey(record.apiKey);

  const rawBaseUrl =
    typeof record.customBaseUrl === "string" ? record.customBaseUrl : null;
  const rawModel =
    typeof record.customModel === "string" ? record.customModel : null;

  if (provider !== "other") {
    if (
      (rawBaseUrl !== null && rawBaseUrl.trim() !== "") ||
      (rawModel !== null && rawModel.trim() !== "")
    ) {
      throw new AiKeyError(
        400,
        "Base URL and model are fixed for the preconfigured providers.",
      );
    }
  } else if (rawBaseUrl === null || rawBaseUrl.trim() === "") {
    throw new AiKeyError(400, "Enter the provider's base URL.");
  }

  let normalizedBaseUrl: string | null = null;
  let normalizedModel: string | null = null;
  if (provider === "other") {
    try {
      const safe = await validateCustomBaseUrl(rawBaseUrl ?? "", { env });
      normalizedBaseUrl = safe.url.toString();
    } catch (error) {
      if (error instanceof ByokUrlError) {
        throw new AiKeyError(400, error.message);
      }
      throw new AiKeyError(400, "Enter a valid base URL.");
    }
    normalizedModel =
      rawModel !== null && rawModel.trim() !== "" ? rawModel.trim() : null;
  }

  let config: ByokConfig;
  try {
    config = resolveByokConfig(
      {
        provider,
        apiKey,
        customBaseUrl: normalizedBaseUrl,
        customModel: normalizedModel,
      },
      env,
    );
  } catch (error) {
    if (error instanceof ByokPresetError) {
      throw new AiKeyError(400, error.message);
    }
    throw new AiKeyError(400, "Enter a valid provider configuration.");
  }

  return {
    config,
    customBaseUrl: normalizedBaseUrl,
    customModel: normalizedModel,
    isEnabled: normalizeEnabled(record.isEnabled, true),
  };
}

/** Masked status for the UI. Never includes the ciphertext or plaintext. */
export async function getAiKeyStatus(userId: string): Promise<AiKeyStatus> {
  const service = createServiceClient();
  const { data, error } = await service
    .from("user_ai_credentials")
    .select(
      "provider, key_hint, custom_base_url, custom_model, is_enabled, validated_at",
    )
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new AiKeyError(500, GENERIC_ERROR);
  if (!data) return { configured: false };
  if (!isByokProvider(data.provider)) {
    throw new AiKeyError(500, GENERIC_ERROR);
  }
  return {
    configured: true,
    provider: data.provider,
    keyHint: data.key_hint,
    customBaseUrl: data.custom_base_url,
    customModel: data.custom_model,
    isEnabled: data.is_enabled,
    validatedAt: data.validated_at,
  };
}

/** Cheap check for the Ask AI guard; no decryption. */
export async function hasActiveAiKey(userId: string): Promise<boolean> {
  const service = createServiceClient();
  const { data, error } = await service
    .from("user_ai_credentials")
    .select("user_id")
    .eq("user_id", userId)
    .eq("is_enabled", true)
    .maybeSingle();
  if (error) throw new AiKeyError(500, GENERIC_ERROR);
  return data !== null;
}

/**
 * Decrypt the active credential for one server-side inference call. Returns
 * null when no enabled credential exists. A corrupted/rotated payload throws a
 * sanitized error rather than silently spending the shared quota.
 */
export async function getActiveAiCredential(
  userId: string,
): Promise<ActiveAiCredential | null> {
  const service = createServiceClient();
  const { data, error } = await service
    .from("user_ai_credentials")
    .select(
      "provider, encrypted_api_key, custom_base_url, custom_model, is_enabled",
    )
    .eq("user_id", userId)
    .eq("is_enabled", true)
    .maybeSingle();
  if (error) throw new AiKeyError(500, GENERIC_ERROR);
  if (!data) return null;
  if (!isByokProvider(data.provider)) {
    throw new AiKeyError(500, GENERIC_ERROR);
  }

  let apiKey: string;
  try {
    apiKey = decryptApiKey(data.encrypted_api_key);
  } catch (error) {
    if (error instanceof ByokCryptoError) {
      throw new AiKeyError(
        400,
        "Your saved AI key could not be read. Update it in Settings.",
      );
    }
    throw new AiKeyError(
      400,
      "Your saved AI key could not be read. Update it in Settings.",
    );
  }

  let config: ByokConfig;
  try {
    config = resolveByokConfig({
      provider: data.provider,
      apiKey,
      customBaseUrl: data.custom_base_url,
      customModel: data.custom_model,
    });
  } catch {
    throw new AiKeyError(
      400,
      "Your saved AI key configuration is invalid. Update it in Settings.",
    );
  }

  return { config, adapter: createByokAdapter(data.provider) };
}

/** Verify upstream, encrypt, and replace the student's one credential. */
export async function saveAiKey(
  userId: string,
  input: unknown,
): Promise<AiKeyStatus> {
  const parsed = await validateAiKeyInput(input);
  const adapter = createByokAdapter(parsed.config.provider);

  try {
    await adapter.verify(parsed.config);
  } catch (error) {
    if (error instanceof ByokProviderError) {
      throw new AiKeyError(400, error.message);
    }
    if (error instanceof ByokUrlError) {
      throw new AiKeyError(400, error.message);
    }
    throw new AiKeyError(
      400,
      "The provider could not verify this key. Check it and try again.",
    );
  }

  let encrypted: string;
  try {
    encrypted = encryptApiKey(parsed.config.apiKey);
  } catch {
    throw new AiKeyError(500, "BYOK encryption is not configured on this server.");
  }

  const service = createServiceClient();
  const { error } = await service.from("user_ai_credentials").upsert(
    {
      user_id: userId,
      provider: parsed.config.provider,
      encrypted_api_key: encrypted,
      key_hint: maskApiKey(parsed.config.apiKey),
      custom_base_url: parsed.customBaseUrl,
      custom_model: parsed.customModel,
      is_enabled: parsed.isEnabled,
      validated_at: new Date().toISOString(),
    },
    { onConflict: "user_id" },
  );
  if (error) throw new AiKeyError(500, GENERIC_ERROR);

  return getAiKeyStatus(userId);
}

/** Toggle without contacting the provider. */
export async function setAiKeyEnabled(
  userId: string,
  isEnabled: boolean,
): Promise<"ok" | "not_found"> {
  const service = createServiceClient();
  const { data, error } = await service
    .from("user_ai_credentials")
    .update({ is_enabled: isEnabled })
    .eq("user_id", userId)
    .select("user_id")
    .maybeSingle();
  if (error) throw new AiKeyError(500, GENERIC_ERROR);
  return data === null ? "not_found" : "ok";
}

/** Remove the credential; the next turn falls back to the built-in Gemini. */
export async function deleteAiKey(userId: string): Promise<void> {
  const service = createServiceClient();
  const { error } = await service
    .from("user_ai_credentials")
    .delete()
    .eq("user_id", userId);
  if (error) throw new AiKeyError(500, GENERIC_ERROR);
}

export type { ByokChatResult };
