/**
 * Pure archive-import vocabulary: the file contract, the label rule and the
 * list shapes. Kept free of server imports so the mobile-facing route, the
 * client picker and the Playwright proof can share the exact same rules.
 */
import {
  WHATSAPP_ARCHIVE_INVALID_FILE_ERROR,
  WHATSAPP_ARCHIVE_TOO_LARGE_ERROR,
} from "./integrationErrors";

/** 50 MiB — the hosted project's global Storage limit, mirrored by the bucket. */
export const WHATSAPP_ARCHIVE_MAX_BYTES = 50 * 1024 * 1024;
export const WHATSAPP_ARCHIVE_ACTIVE_LIMIT = 1;
export const WHATSAPP_ARCHIVE_DAILY_LIMIT = 10;

const ZIP_MIMES = new Set([
  "application/zip",
  "application/x-zip-compressed",
  "application/octet-stream",
]);
const TEXT_MIMES = new Set(["text/plain", "application/octet-stream"]);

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

export type ArchiveFileInput = {
  fileName: string;
  sizeBytes: number;
  mimeType?: string | null;
};

export type ArchiveFileCheck =
  | { ok: true; extension: "zip" | "txt"; mimeType: string; label: string }
  | { ok: false; error: string };

/** Pure validator, shared by the mobile picker and the reserve route. */
export function validateArchiveFile(input: ArchiveFileInput): ArchiveFileCheck {
  const fileName = input.fileName.trim();
  const lower = fileName.toLowerCase();
  const extension = lower.endsWith(".zip")
    ? "zip"
    : lower.endsWith(".txt")
      ? "txt"
      : null;
  if (fileName === "" || extension === null) {
    return { ok: false, error: WHATSAPP_ARCHIVE_INVALID_FILE_ERROR };
  }
  if (!Number.isSafeInteger(input.sizeBytes) || input.sizeBytes <= 0) {
    return { ok: false, error: WHATSAPP_ARCHIVE_INVALID_FILE_ERROR };
  }
  if (input.sizeBytes > WHATSAPP_ARCHIVE_MAX_BYTES) {
    return { ok: false, error: WHATSAPP_ARCHIVE_TOO_LARGE_ERROR };
  }

  const declared = (input.mimeType ?? "").trim().toLowerCase();
  const accepted = extension === "zip" ? ZIP_MIMES : TEXT_MIMES;
  if (declared !== "" && !accepted.has(declared)) {
    return { ok: false, error: WHATSAPP_ARCHIVE_INVALID_FILE_ERROR };
  }

  return {
    ok: true,
    extension,
    mimeType: extension === "zip" ? "application/zip" : "text/plain",
    label: archiveLabelFromFileName(fileName),
  };
}

/** `WhatsApp Chat with 3rd SEM ISE.zip` -> `3rd SEM ISE`. */
export function archiveLabelFromFileName(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  let label = base.replace(/\.(zip|txt)$/i, "").trim();
  const prefix = "whatsapp chat with ";
  if (label.toLowerCase().startsWith(prefix)) {
    label = label.slice(prefix.length);
  }
  label = label.replace(/\s+/g, " ").trim().slice(0, 200);
  return label || "Imported chat";
}
