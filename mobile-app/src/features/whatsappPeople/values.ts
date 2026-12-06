/**
 * Pure people/import values: normalization, file validation and display
 * formatting. No React or Supabase imports, so the Jest proofs can exercise
 * them directly.
 */

export const WHATSAPP_ARCHIVE_MAX_BYTES = 300 * 1024 * 1024;
export const WHATSAPP_ARCHIVE_PART_BYTES = 45 * 1024 * 1024;
export const WHATSAPP_ARCHIVE_MAX_PARTS = 8;

export const ARCHIVE_INVALID_FILE =
  "Choose a WhatsApp chat export: a .zip or .txt, up to 300 MB.";
export const ARCHIVE_TOO_LARGE =
  "That export is larger than the 300 MB import limit. Export without media, or use a smaller chat.";

/** Number of `${uploadPath}.partNNN` objects for an export of `sizeBytes`. */
export function archivePartCount(sizeBytes: number): number {
  return Math.max(
    1,
    Math.min(
      WHATSAPP_ARCHIVE_MAX_PARTS,
      Math.ceil(sizeBytes / WHATSAPP_ARCHIVE_PART_BYTES),
    ),
  );
}

/** The storage key of one part (1-based, zero-padded to three digits). */
export function archivePartPath(uploadPath: string, part: number): string {
  return `${uploadPath}.part${String(part).padStart(3, "0")}`;
}
export const ARCHIVE_ACTIVE =
  "A chat import is already running. Wait for it to finish.";
export const ARCHIVE_RATE =
  "You've started 10 chat imports in the last 24 hours. Try again tomorrow.";
export const ARCHIVE_UPLOAD_FAILED =
  "The export didn't finish uploading. Please try again.";

export type ArchiveFileInput = {
  fileName: string;
  sizeBytes: number;
  mimeType?: string | null;
};

export type ArchiveFileCheck =
  | { ok: true; extension: "zip" | "txt"; mimeType: string; label: string }
  | { ok: false; error: string };

/** Mirrors the SQL/TS normalization contract (lower, collapse, max 100). */
export function whatsappPersonKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase().slice(0, 100);
}

export function archiveLabelFromFileName(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  let label = base.replace(/\.(zip|txt)$/i, "").trim();
  const prefix = "whatsapp chat with ";
  if (label.toLowerCase().startsWith(prefix)) {
    label = label.slice(prefix.length);
  }
  return label.replace(/\s+/g, " ").trim().slice(0, 200) || "Imported chat";
}

export function validateArchiveFile(input: ArchiveFileInput): ArchiveFileCheck {
  const fileName = input.fileName.trim();
  const lower = fileName.toLowerCase();
  const extension = lower.endsWith(".zip")
    ? "zip"
    : lower.endsWith(".txt")
      ? "txt"
      : null;
  if (fileName === "" || extension === null) {
    return { ok: false, error: ARCHIVE_INVALID_FILE };
  }
  if (!Number.isSafeInteger(input.sizeBytes) || input.sizeBytes <= 0) {
    return { ok: false, error: ARCHIVE_INVALID_FILE };
  }
  if (input.sizeBytes > WHATSAPP_ARCHIVE_MAX_BYTES) {
    return { ok: false, error: ARCHIVE_TOO_LARGE };
  }
  // The extension is authoritative: Android/iOS providers report zips as
  // application/zip, x-zip-compressed, octet-stream or sometimes something
  // arbitrary. The worker validates the real contents; a MIME guess here only
  // rejected valid exports.
  return {
    ok: true,
    extension,
    mimeType: extension === "zip" ? "application/zip" : "text/plain",
    label: archiveLabelFromFileName(fileName),
  };
}

function validDate(iso: string | null | undefined): Date | null {
  if (iso === null || iso === undefined || iso === "") return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatPersonDate(iso: string | null | undefined): string {
  const date = validDate(iso);
  if (date === null) return "";
  return new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
  }).format(date);
}

export function formatMessageDay(iso: string | null | undefined): string {
  const date = validDate(iso);
  if (date === null) return "";
  return new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

export function formatMessageTime(iso: string | null | undefined): string {
  const date = validDate(iso);
  if (date === null) return "";
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function formatByteSize(bytes: number | null): string {
  if (bytes === null || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function personInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function importStatusLabel(status: string): string {
  switch (status) {
    case "queued":
      return "Queued";
    case "running":
      return "Reading chat";
    case "succeeded":
      return "Imported";
    case "failed":
      return "Failed";
    default:
      return "Import";
  }
}

export function importSummary(item: {
  messageCount: number;
  mediaCount?: number;
  materialCount?: number;
}): string {
  const materials = item.mediaCount ?? item.materialCount ?? 0;
  const messages = `${item.messageCount} message${item.messageCount === 1 ? "" : "s"}`;
  if (materials === 0) return messages;
  return `${messages} · ${materials} material${materials === 1 ? "" : "s"}`;
}
