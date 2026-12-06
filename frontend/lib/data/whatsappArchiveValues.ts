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
export const WHATSAPP_ARCHIVE_MAX_BYTES = 300 * 1024 * 1024;
export const WHATSAPP_ARCHIVE_PART_BYTES = 45 * 1024 * 1024;
export const WHATSAPP_ARCHIVE_MAX_PARTS = 8;
export const WHATSAPP_ARCHIVE_ACTIVE_LIMIT = 1;
export const WHATSAPP_ARCHIVE_DAILY_LIMIT = 10;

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
  // The extension is authoritative. Phone providers report zips with several
  // MIME values (and sometimes a generic one); rejecting on that guess dropped
  // valid exports. The worker validates the actual zip/text contents.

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
