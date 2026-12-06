/**
 * The mobile people/import wire shapes. Parsers reject anything malformed
 * instead of half-rendering a dossier; the server copy is plain English, so
 * the client can show the error body it receives.
 */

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

export type ArchiveImportStatus = "queued" | "running" | "succeeded" | "failed";

export type ArchiveImportItem = {
  id: string;
  label: string;
  status: ArchiveImportStatus;
  messageCount: number;
  mediaCount: number;
  error: string | null;
  createdAt: string;
  completedAt: string | null;
};

export type ReserveImport = {
  runId: string;
  uploadPath: string;
  maxBytes: number;
  partCount: number;
  label: string;
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function groups(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item !== "")
    : [];
}

function parsePerson(value: unknown): PersonListItem | null {
  if (!isRecord(value)) return null;
  const key = str(value.key);
  const name = str(value.name);
  if (key === null || name === null) return null;
  return {
    key,
    name,
    messageCount: num(value.messageCount),
    materialCount: num(value.materialCount),
    lastMessageAt: str(value.lastMessageAt),
    groups: groups(value.groups),
    liveCount: num(value.liveCount),
    importCount: num(value.importCount),
    isAdmin: value.isAdmin === true,
  };
}

export function parsePersonList(value: unknown): PersonListItem[] | null {
  if (!Array.isArray(value)) return null;
  const out: PersonListItem[] = [];
  for (const entry of value) {
    const person = parsePerson(entry);
    if (person === null) return null;
    out.push(person);
  }
  return out;
}

function parseProfile(value: unknown): PersonProfile | null {
  const base = parsePerson(value);
  if (base === null || !isRecord(value)) return null;
  return { ...base, firstMessageAt: str(value.firstMessageAt) };
}

function parseMedia(value: unknown): PersonMedia[] {
  if (!Array.isArray(value)) return [];
  const out: PersonMedia[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const documentId = str(entry.documentId);
    const name = str(entry.name);
    if (documentId === null || name === null) continue;
    out.push({
      documentId,
      name,
      mimeType: str(entry.mimeType),
      sizeBytes: typeof entry.sizeBytes === "number" ? entry.sizeBytes : null,
      storagePath: str(entry.storagePath),
    });
  }
  return out;
}

function parseMessage(value: unknown): PersonTimelineMessage | null {
  if (!isRecord(value)) return null;
  const id = str(value.id);
  const sentAt = str(value.sentAt);
  if (id === null || sentAt === null) return null;
  return {
    id,
    source: value.source === "import" ? "import" : "live",
    senderName: str(value.senderName) ?? "Unknown member",
    sentAt,
    body: str(value.body) ?? "",
    groupName: str(value.groupName),
    media: parseMedia(value.media),
  };
}

function parseSummary(value: unknown): PersonSummary | null {
  if (!isRecord(value)) return null;
  const status = value.status;
  if (
    status !== "pending" &&
    status !== "ready" &&
    status !== "unavailable" &&
    status !== "failed"
  ) {
    return null;
  }
  return {
    status,
    text: str(value.text),
    topics: Array.isArray(value.topics)
      ? value.topics.filter((topic): topic is string => typeof topic === "string")
      : [],
    generatedAt: str(value.generatedAt),
    model: str(value.model),
    stale: value.stale === true,
    error: str(value.error),
  };
}

function parseCursor(value: unknown): PersonTimelineCursor | null {
  if (!isRecord(value)) return null;
  const sentAt = str(value.sentAt);
  const messageId = str(value.messageId);
  if (sentAt === null || messageId === null) return null;
  return { sentAt, messageId };
}

export function parsePersonPage(value: unknown): PersonPage | null {
  if (!isRecord(value)) return null;
  const profile = parseProfile(value.profile);
  if (profile === null || !Array.isArray(value.messages)) return null;
  const messages: PersonTimelineMessage[] = [];
  for (const entry of value.messages) {
    const message = parseMessage(entry);
    if (message === null) return null;
    messages.push(message);
  }
  const summary =
    value.summary === null || value.summary === undefined
      ? null
      : parseSummary(value.summary);
  if (value.summary !== null && value.summary !== undefined && summary === null) {
    return null;
  }
  return {
    profile,
    summary,
    messages,
    nextCursor:
      value.nextCursor === null || value.nextCursor === undefined
        ? null
        : parseCursor(value.nextCursor),
  };
}

function parseImport(value: unknown): ArchiveImportItem | null {
  if (!isRecord(value)) return null;
  const id = str(value.id);
  const label = str(value.label);
  const status = value.status;
  const createdAt = str(value.createdAt);
  if (
    id === null ||
    label === null ||
    createdAt === null ||
    (status !== "queued" &&
      status !== "running" &&
      status !== "succeeded" &&
      status !== "failed")
  ) {
    return null;
  }
  return {
    id,
    label,
    status,
    messageCount: num(value.messageCount),
    mediaCount: num(value.mediaCount),
    error: str(value.error),
    createdAt,
    completedAt: str(value.completedAt),
  };
}

export function parseImports(value: unknown): ArchiveImportItem[] | null {
  if (!Array.isArray(value)) return null;
  const out: ArchiveImportItem[] = [];
  for (const entry of value) {
    const item = parseImport(entry);
    if (item === null) return null;
    out.push(item);
  }
  return out;
}

export function parseReserve(value: unknown): ReserveImport | null {
  if (!isRecord(value)) return null;
  const runId = str(value.runId);
  const uploadPath = str(value.uploadPath);
  const maxBytes = typeof value.maxBytes === "number" ? value.maxBytes : null;
  const partCount =
    typeof value.partCount === "number" && value.partCount > 0
      ? value.partCount
      : null;
  const label = str(value.label);
  if (
    runId === null ||
    uploadPath === null ||
    maxBytes === null ||
    partCount === null ||
    label === null
  ) {
    return null;
  }
  return { runId, uploadPath, maxBytes, partCount, label };
}

export function parseSummaryStatus(value: unknown): PersonSummaryStatus | null {
  if (!isRecord(value)) return null;
  const status = value.status;
  return status === "ready" ||
    status === "queued" ||
    status === "unavailable" ||
    status === "pending" ||
    status === "failed"
    ? status === "queued"
      ? "pending"
      : status
    : null;
}
