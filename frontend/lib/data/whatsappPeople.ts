/**
 * WhatsApp people dossier (2026-12): the server-side read model over live
 * `raw_messages` and archive `integration_messages`, plus the on-demand AI
 * summary.
 *
 * Reads use the caller's own client and the SQL functions from
 * `20261203120000_whatsapp_people_archive.sql`, so owner RLS is the
 * enforcement layer and `auth.uid()` scopes every row. Only the summary job
 * insert and the live-job check use the service role (the jobs table has no
 * client write path).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import type { Database } from "@/lib/supabase/database.types";
import {
  isValidPersonKey,
  personProfileRowToProfile,
  personRowToItem,
  summaryRowToSummary,
  timelineRowToMessage,
  whatsappPersonKey,
  WHATSAPP_PEOPLE_LIMIT,
  WHATSAPP_SUMMARY_REQUEST_WINDOW_MS,
  WHATSAPP_TIMELINE_LIMIT,
  type PersonListItem,
  type PersonPage,
  type PersonProfile,
  type PersonSummary,
  type PersonTimelineCursor,
  type PersonTimelineMessage,
} from "./whatsappPeopleValues";

type ClientOptions = { client?: SupabaseClient<Database> };

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(Math.trunc(value), min), max);
}

/** Recent people when `query` is empty, otherwise a case-insensitive match. */
export async function searchPeople(
  userId: string,
  query: string,
  limit = WHATSAPP_PEOPLE_LIMIT,
  options: ClientOptions = {},
): Promise<PersonListItem[]> {
  const supabase = options.client ?? (await createClient());
  const { data, error } = await supabase.rpc("search_whatsapp_people", {
    p_query: query.trim().slice(0, 100),
    p_limit: clamp(limit, 1, 50),
  });
  if (error) throw new Error("Failed to load the people.");
  return (data ?? [])
    .map(personRowToItem)
    .filter((item): item is PersonListItem => item !== null);
}

export async function getPersonProfile(
  userId: string,
  personKey: string,
  options: ClientOptions = {},
): Promise<PersonProfile | null> {
  const key = whatsappPersonKey(personKey);
  if (!isValidPersonKey(key)) return null;
  const supabase = options.client ?? (await createClient());
  const { data, error } = await supabase.rpc("whatsapp_person_profile", {
    p_person_key: key,
  });
  if (error) throw new Error("Failed to load that person.");
  const row = (data ?? [])[0];
  return row === undefined ? null : personProfileRowToProfile(row);
}

export async function getPersonTimeline(
  userId: string,
  personKey: string,
  cursor: PersonTimelineCursor | null,
  limit = WHATSAPP_TIMELINE_LIMIT,
  options: ClientOptions = {},
): Promise<{
  messages: PersonTimelineMessage[];
  nextCursor: PersonTimelineCursor | null;
}> {
  const key = whatsappPersonKey(personKey);
  if (!isValidPersonKey(key)) return { messages: [], nextCursor: null };
  const supabase = options.client ?? (await createClient());
  const pageSize = clamp(limit, 1, 100);
  const { data, error } = await supabase.rpc("whatsapp_person_timeline", {
    p_person_key: key,
    ...(cursor === null
      ? {}
      : { p_before: cursor.sentAt, p_before_id: cursor.messageId }),
    p_limit: pageSize,
  });
  if (error) throw new Error("Failed to load that timeline.");
  const messages = (data ?? [])
    .map(timelineRowToMessage)
    .filter((message): message is PersonTimelineMessage => message !== null);
  const last = messages[messages.length - 1];
  return {
    messages,
    nextCursor:
      messages.length === pageSize && last !== undefined
        ? { sentAt: last.sentAt, messageId: last.id }
        : null,
  };
}

export async function getPersonSummary(
  userId: string,
  personKey: string,
  profile: Pick<PersonProfile, "messageCount" | "lastMessageAt">,
  options: ClientOptions = {},
): Promise<PersonSummary | null> {
  const key = whatsappPersonKey(personKey);
  const supabase = options.client ?? (await createClient());
  const { data, error } = await supabase
    .from("whatsapp_person_summaries")
    .select(
      "status, summary, topics, message_count, material_count, last_message_at, model, error, generated_at",
    )
    .eq("user_id", userId)
    .eq("person_key", key)
    .maybeSingle();
  if (error) throw new Error("Failed to load the summary.");
  return data ? summaryRowToSummary(data, profile) : null;
}

/** The profile, first timeline page and cached summary in one owner-scoped read. */
export async function getPersonPage(
  userId: string,
  personKey: string,
  cursor: PersonTimelineCursor | null = null,
  limit = WHATSAPP_TIMELINE_LIMIT,
  options: ClientOptions = {},
): Promise<PersonPage | null> {
  const profile = await getPersonProfile(userId, personKey, options);
  if (profile === null) return null;

  const [timeline, summary] = await Promise.all([
    getPersonTimeline(userId, personKey, cursor, limit, options),
    getPersonSummary(userId, personKey, profile, options),
  ]);
  return {
    profile,
    summary,
    messages: timeline.messages,
    nextCursor: timeline.nextCursor,
  };
}

export type RequestSummaryResult =
  | { status: "ready" }
  | { status: "queued" }
  | { status: "unavailable" }
  | { status: "not-found" };

type SummaryJobRow = {
  id: string;
  payload: unknown;
  created_at: string;
};

function jobPersonKey(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  const value = (payload as { personKey?: unknown }).personKey;
  return typeof value === "string" ? value : null;
}

/**
 * Queue one summary generation for a person. A fresh cache is returned as
 * ready; an unconfigured server is returned as unavailable without a pointless
 * job; a job already queued/running is not duplicated; a request inside the
 * 10-minute window is coalesced.
 */
export async function requestPersonSummary(
  userId: string,
  personKey: string,
  options: ClientOptions = {},
): Promise<RequestSummaryResult> {
  const key = whatsappPersonKey(personKey);
  if (!isValidPersonKey(key)) return { status: "not-found" };

  const profile = await getPersonProfile(userId, key, options);
  if (profile === null) return { status: "not-found" };

  const cached = await getPersonSummary(userId, key, profile, options);
  if (cached?.status === "ready" && !cached.stale) return { status: "ready" };
  if (cached?.status === "unavailable") return { status: "unavailable" };

  const service = createServiceClient();
  const live = await service
    .from("jobs")
    .select("id, payload, created_at")
    .eq("user_id", userId)
    .eq("kind", "whatsapp.person_summary")
    .in("status", ["queued", "running"])
    .limit(100);
  if (live.error) throw new Error("Failed to read the summary job.");
  if (
    ((live.data ?? []) as SummaryJobRow[]).some(
      (job) => jobPersonKey(job.payload) === key,
    )
  ) {
    return { status: "queued" };
  }

  const windowStart = new Date(
    Date.now() - WHATSAPP_SUMMARY_REQUEST_WINDOW_MS,
  ).toISOString();
  const recent = await service
    .from("jobs")
    .select("id, payload, created_at")
    .eq("user_id", userId)
    .eq("kind", "whatsapp.person_summary")
    .gte("created_at", windowStart)
    .limit(100);
  if (recent.error) throw new Error("Failed to read the summary history.");
  if (
    ((recent.data ?? []) as SummaryJobRow[]).some(
      (job) => jobPersonKey(job.payload) === key,
    )
  ) {
    return { status: "queued" };
  }

  const { error } = await service.from("jobs").insert({
    user_id: userId,
    kind: "whatsapp.person_summary",
    payload: { userId, personKey: key, displayName: profile.name },
  });
  if (error) throw new Error("Failed to queue the summary.");
  return { status: "queued" };
}
