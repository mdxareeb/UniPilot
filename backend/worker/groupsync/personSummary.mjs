/**
 * WhatsApp people: the cached AI summary job (`whatsapp.person_summary`).
 *
 * Payload is ids-only: `{ userId, personKey, displayName }`. The handler reads
 * the full profile context plus up to 300 recent messages with service-role
 * RPCs, asks Gemini for a short neutral dossier, validates it with Zod and
 * upserts `whatsapp_person_summaries`.
 *
 * Honesty rules:
 *  - no Gemini config -> status `unavailable`, no retry, nothing fabricated;
 *  - no messages -> `unavailable` with a clear sentence;
 *  - a permanent provider refusal -> `failed` with sanitized copy;
 *  - a retryable error is rethrown until the worker's last attempt, then the
 *    cache records `failed`.
 * Nothing from the prompt or response is logged.
 */
import { startJobHeartbeat } from "../heartbeat.mjs";
import {
  createGeminiClient,
  GeminiError,
  readGeminiConfig,
} from "./gemini.mjs";
import {
  buildPersonSummaryParts,
  PERSON_SUMMARY_SYSTEM,
} from "./prompts.mjs";
import { PersonSummarySchema, toRequestSchema } from "./schemas.mjs";

const MAX_MESSAGES = 300;
const UNAVAILABLE_NOT_CONFIGURED =
  "AI summaries aren't configured on this server.";
const UNAVAILABLE_NO_MESSAGES =
  "No messages are available for a summary.";
const FAILED_GENERIC =
  "The AI summary couldn't be generated. Try again later.";

function permanent(message) {
  const error = new Error(message);
  error.retryable = false;
  return error;
}

async function readContext(ctx, userId, personKey) {
  const { data, error } = await ctx.client.rpc(
    "whatsapp_person_summary_context",
    { p_user_id: userId, p_person_key: personKey },
  );
  if (error) throw new Error("Failed to read the summary context.");
  return Array.isArray(data) ? (data[0] ?? null) : (data ?? null);
}

async function readMessages(ctx, userId, personKey) {
  const { data, error } = await ctx.client.rpc(
    "whatsapp_person_summary_input",
    {
      p_user_id: userId,
      p_person_key: personKey,
      p_limit: MAX_MESSAGES,
    },
  );
  if (error) throw new Error("Failed to read the summary messages.");
  return Array.isArray(data) ? data : [];
}

function summaryRow(context) {
  return {
    message_count:
      typeof context?.message_count === "number" ? context.message_count : 0,
    material_count:
      typeof context?.material_count === "number" ? context.material_count : 0,
    last_message_at: context?.last_message_at ?? null,
  };
}

async function upsert(ctx, row) {
  const { error } = await ctx.client
    .from("whatsapp_person_summaries")
    .upsert(row, { onConflict: "user_id,person_key" });
  if (error) throw new Error("Failed to store the summary.");
}

async function storeUnavailable(ctx, userId, personKey, displayName, context, message) {
  await upsert(ctx, {
    user_id: userId,
    person_key: personKey,
    display_name: displayName,
    summary: null,
    topics: [],
    ...summaryRow(context),
    model: null,
    status: "unavailable",
    error: message,
    generated_at: new Date().toISOString(),
  });
}

async function storeFailed(ctx, userId, personKey, displayName, context, message) {
  // Keep any previous summary text; only the state and reason change.
  await upsert(ctx, {
    user_id: userId,
    person_key: personKey,
    display_name: displayName,
    ...summaryRow(context),
    status: "failed",
    error: message.slice(0, 500),
    generated_at: new Date().toISOString(),
  });
}

async function storeReady(ctx, userId, personKey, displayName, context, model, value) {
  const topics = (value.topics ?? [])
    .map((topic) => topic.trim())
    .filter(Boolean)
    .slice(0, 8);
  await upsert(ctx, {
    user_id: userId,
    person_key: personKey,
    display_name: displayName,
    summary: value.summary.trim().slice(0, 1200),
    topics,
    ...summaryRow(context),
    model,
    status: "ready",
    error: null,
    generated_at: new Date().toISOString(),
  });
}

/** The registry entry: `handlers["whatsapp.person_summary"]`. */
export async function whatsappPersonSummary(payload, ctx) {
  const userId =
    typeof payload?.userId === "string" ? payload.userId.trim() : "";
  const personKey =
    typeof payload?.personKey === "string" ? payload.personKey.trim() : "";
  if (!userId || !personKey) {
    throw permanent("whatsapp.person_summary needs userId and personKey.");
  }
  const displayName =
    typeof payload?.displayName === "string" && payload.displayName.trim() !== ""
      ? payload.displayName.trim().slice(0, 100)
      : personKey;

  const stopHeartbeat = startJobHeartbeat(ctx);
  try {
    const context = await readContext(ctx, userId, personKey);
    if (!context || Number(context.message_count) === 0) {
      await storeUnavailable(
        ctx,
        userId,
        personKey,
        displayName,
        context,
        UNAVAILABLE_NO_MESSAGES,
      );
      return;
    }

    const config = readGeminiConfig();
    if (!config) {
      await storeUnavailable(
        ctx,
        userId,
        personKey,
        displayName,
        context,
        UNAVAILABLE_NOT_CONFIGURED,
      );
      return;
    }

    const messages = await readMessages(ctx, userId, personKey);
    if (messages.length === 0) {
      await storeUnavailable(
        ctx,
        userId,
        personKey,
        displayName,
        context,
        UNAVAILABLE_NO_MESSAGES,
      );
      return;
    }

    const gemini = createGeminiClient({ config });
    try {
      const result = await gemini.generateJson({
        system: PERSON_SUMMARY_SYSTEM,
        parts: buildPersonSummaryParts({ displayName, messages }),
        jsonSchema: toRequestSchema(PersonSummarySchema),
        maxOutputTokens: 1200,
      });
      const parsed = PersonSummarySchema.safeParse(result.value);
      if (!parsed.success) {
        throw new Error("invalid summary response");
      }
      await storeReady(
        ctx,
        userId,
        personKey,
        displayName,
        context,
        config.model,
        parsed.data,
      );
    } catch (error) {
      const message =
        error instanceof GeminiError ? error.message : FAILED_GENERIC;
      const retryable =
        error instanceof GeminiError ? error.retryable : true;
      if (retryable && ctx.attempt < ctx.maxAttempts) throw error;
      await storeFailed(
        ctx,
        userId,
        personKey,
        displayName,
        context,
        message,
      );
    }
  } finally {
    stopHeartbeat();
  }
}
