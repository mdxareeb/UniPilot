/**
 * Pure people-dossier values: normalization, the RPC row shapes and display
 * mapping. No server imports, so the Bearer route, the server data layer and
 * the tests share one contract.
 *
 * `whatsappPersonKey` mirrors `public.whatsapp_person_key`: lower-case,
 * collapse whitespace, trim, max 100 characters. The SQL trigger is still the
 * authority; this helper makes the API accept `Alice Smith` as the same key as
 * `alice smith`.
 */

export const WHATSAPP_PEOPLE_LIMIT = 30;
export const WHATSAPP_TIMELINE_LIMIT = 50;
export const WHATSAPP_SUMMARY_REQUEST_WINDOW_MS = 10 * 60_000;

export type PersonSource = "live" | "import";

export type PersonListItem = {
  key: string;
  name: string;
  messageCount: number;
  materialCount: number;
  /** Null for an admin/member who has not posted in a captured chat yet. */
  lastMessageAt: string | null;
  groups: string[];
  liveCount: number;
  importCount: number;
  /** True when the person is an admin of at least one active group. */
  isAdmin: boolean;
};

export type PersonProfile = PersonListItem & {
  firstMessageAt: string | null;
};

export type PersonMedia = {
  documentId: string;
  name: string;
  mimeType: string | null;
  sizeBytes: number | null;
  storagePath: string | null;
};

export type PersonTimelineMessage = {
  id: string;
  source: PersonSource;
  senderName: string;
  sentAt: string;
  body: string;
  groupName: string | null;
  media: PersonMedia[];
};

export type PersonTimelineCursor = {
  sentAt: string;
  messageId: string;
};

export type PersonSummaryStatus =
  | "pending"
  | "ready"
  | "unavailable"
  | "failed";

export type PersonSummary = {
  status: PersonSummaryStatus;
  text: string | null;
  topics: string[];
  generatedAt: string | null;
  model: string | null;
  stale: boolean;
  error: string | null;
};

export type PersonPage = {
  profile: PersonProfile;
  summary: PersonSummary | null;
  messages: PersonTimelineMessage[];
  nextCursor: PersonTimelineCursor | null;
};

/** The SQL normalization contract in TypeScript. */
export function whatsappPersonKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase().slice(0, 100);
}

export function isValidPersonKey(key: string): boolean {
  const value = key.trim();
  return (
    value.length > 0 &&
    value.length <= 100 &&
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function asGroups(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item !== "")
    : [];
}

export function personRowToItem(row: unknown): PersonListItem | null {
  if (!isRecord(row)) return null;
  const key = asString(row.person_key);
  if (key === null) return null;
  return {
    key,
    name: asString(row.display_name) ?? key,
    messageCount: asNumber(row.message_count),
    materialCount: asNumber(row.material_count),
    lastMessageAt: asString(row.last_message_at),
    groups: asGroups(row.groups),
    liveCount: asNumber(row.live_count),
    importCount: asNumber(row.import_count),
    isAdmin: row.is_admin === true,
  };
}

export function personProfileRowToProfile(row: unknown): PersonProfile | null {
  const item = personRowToItem(row);
  if (item === null || !isRecord(row)) return null;
  return { ...item, firstMessageAt: asString(row.first_message_at) };
}

function asMedia(value: unknown): PersonMedia[] {
  if (!Array.isArray(value)) return [];
  const out: PersonMedia[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const documentId = asString(entry.documentId);
    const name = asString(entry.name);
    if (documentId === null || name === null) continue;
    out.push({
      documentId,
      name,
      mimeType: asString(entry.mimeType),
      sizeBytes: typeof entry.sizeBytes === "number" ? entry.sizeBytes : null,
      storagePath: asString(entry.storagePath),
    });
  }
  return out;
}

export function timelineRowToMessage(row: unknown): PersonTimelineMessage | null {
  if (!isRecord(row)) return null;
  const id = asString(row.message_id);
  const sentAt = asString(row.sent_at);
  if (id === null || sentAt === null) return null;
  return {
    id,
    source: row.source === "import" ? "import" : "live",
    senderName: asString(row.sender_name) ?? "Unknown member",
    sentAt,
    body: asString(row.body) ?? "",
    groupName: asString(row.group_name),
    media: asMedia(row.media),
  };
}

export function summaryRowToSummary(
  row: unknown,
  profile: Pick<PersonProfile, "messageCount" | "lastMessageAt">,
): PersonSummary | null {
  if (!isRecord(row)) return null;
  const status = row.status;
  if (
    status !== "pending" &&
    status !== "ready" &&
    status !== "unavailable" &&
    status !== "failed"
  ) {
    return null;
  }
  const cachedCount = typeof row.message_count === "number" ? row.message_count : -1;
  const cachedLast = asString(row.last_message_at);
  const stale =
    cachedCount !== profile.messageCount ||
    (cachedLast !== null && cachedLast !== profile.lastMessageAt);

  return {
    status,
    text: asString(row.summary),
    topics: Array.isArray(row.topics)
      ? row.topics.filter((topic): topic is string => typeof topic === "string")
      : [],
    generatedAt: asString(row.generated_at),
    model: asString(row.model),
    stale,
    error: status === "ready" ? null : asString(row.error),
  };
}

export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value,
  );
}
