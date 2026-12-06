import * as DocumentPicker from "expo-document-picker";
import { File, FileMode, Paths } from "expo-file-system";
import * as FileSystem from "expo-file-system/legacy";
import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";

import { WhatsAppApiError } from "../whatsappGroups/api";
import { getWhatsAppAccessToken } from "../whatsappGroups/client";
import { isApiConfigured, peopleApi } from "./client";
import type { ArchiveImportItem } from "./types";
import {
  ARCHIVE_UPLOAD_FAILED,
  ARCHIVE_INVALID_FILE,
  WHATSAPP_ARCHIVE_PART_BYTES,
  archivePartPath,
  validateArchiveFile,
} from "./values";

const SUPABASE_URL = (process.env.EXPO_PUBLIC_SUPABASE_URL ?? "").trim();
const SUPABASE_ANON_KEY = (
  process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? ""
).trim();

/** Native read size: only this much of the export enters JS memory at once. */
const READ_CHUNK_BYTES = 8 * 1024 * 1024;

export type ImportPhase = "idle" | "uploading" | "processing";

function encodePath(path: string): string {
  return path
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
}

async function uploadArchiveFile(options: {
  uri: string;
  uploadPath: string;
  mimeType: string;
  onProgress: (percent: number) => void;
}): Promise<void> {
  if (SUPABASE_URL === "" || SUPABASE_ANON_KEY === "") {
    throw new WhatsAppApiError(
      "unconfigured",
      "This build isn't connected to UniPilot.",
    );
  }
  const token = await getWhatsAppAccessToken();
  if (token === null) {
    throw new WhatsAppApiError("unauthorized", "Sign in again to continue.");
  }

  const task = FileSystem.createUploadTask(
    `${SUPABASE_URL}/storage/v1/object/whatsapp-exports/${encodePath(options.uploadPath)}`,
    options.uri,
    {
      httpMethod: "POST",
      uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
        "x-upsert": "false",
        "cache-control": "3600",
        "Content-Type": options.mimeType,
      },
    },
    ({ totalBytesSent, totalBytesExpectedToSend }) => {
      if (totalBytesExpectedToSend > 0) {
        options.onProgress(
          Math.round((totalBytesSent / totalBytesExpectedToSend) * 100),
        );
      }
    },
  );

  const result = await task.uploadAsync();
  if (result === null || result === undefined) {
    throw new WhatsAppApiError("server", ARCHIVE_UPLOAD_FAILED);
  }
  if (result.status < 200 || result.status >= 300) {
    throw new WhatsAppApiError("server", ARCHIVE_UPLOAD_FAILED);
  }
}

/**
 * Split the export into <50 MiB cache files and upload each to
 * `${uploadPath}.partNNN`. Storage caps every object at 50 MiB on the Free
 * plan, so this is what lets a 130 MB export through; the worker joins the
 * parts in memory before parsing.
 *
 * The source is read through a native `FileHandle`, one part at a time.
 * `File.slice()` looks convenient but reads the *whole* file into JS memory
 * synchronously (`bytesSync()`) before slicing — on a 130 MB export that is a
 * 130 MB allocation per part, which freezes or OOM-kills the app.
 */
async function uploadArchiveParts(options: {
  uri: string;
  totalBytes: number;
  uploadPath: string;
  partCount: number;
  mimeType: string;
  onPart: (part: number) => void;
  onProgress: (percent: number) => void;
}): Promise<void> {
  const source = new File(options.uri);
  const handle = source.open(FileMode.ReadOnly);
  try {
    for (let index = 0; index < options.partCount; index += 1) {
      const start = index * WHATSAPP_ARCHIVE_PART_BYTES;
      const end = Math.min(
        options.totalBytes,
        start + WHATSAPP_ARCHIVE_PART_BYTES,
      );
      const expected = end - start;
      options.onPart(index + 1);
      const part = new File(
        Paths.cache,
        `unipilot-import-${Date.now()}-${index}.part`,
      );
      try {
        part.create({ overwrite: true });
        // Copy the part in small native reads so the JS heap never holds a
        // whole 45 MiB part (let alone the whole export).
        for (let offset = start; offset < end; offset += READ_CHUNK_BYTES) {
          const length = Math.min(READ_CHUNK_BYTES, end - offset);
          handle.offset = offset;
          const bytes = handle.readBytes(length);
          if (bytes.byteLength !== length) {
            throw new WhatsAppApiError("server", ARCHIVE_UPLOAD_FAILED);
          }
          part.write(bytes, { append: offset > start });
        }
        await uploadArchiveFile({
          uri: part.uri,
          uploadPath: archivePartPath(options.uploadPath, index + 1),
          mimeType: options.mimeType,
          onProgress: (percent) =>
            options.onProgress(
              Math.round(((index + percent / 100) / options.partCount) * 100),
            ),
        });
      } finally {
        try {
          part.delete();
        } catch {
          // Best-effort cache cleanup.
        }
      }
    }
  } finally {
    handle.close();
  }
}

/**
 * The mobile import surface: pick a .zip/.txt, reserve a run, upload directly
 * to the owner's Storage folder with real progress, finalize, then poll until
 * the worker settles. The picked export is deleted after the worker parses it;
 * messages and materials remain.
 */
export function useImports() {
  const [imports, setImports] = useState<ArchiveImportItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<ImportPhase>("idle");
  const [progress, setProgress] = useState(0);
  const [stage, setStage] = useState<string | null>(null);
  const [pendingName, setPendingName] = useState<string | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    return () => {
      mounted.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    if (!isApiConfigured) {
      setLoading(false);
      return;
    }
    try {
      const next = await peopleApi.listImports();
      if (!mounted.current) return;
      setImports(next);
      setError(null);
    } catch (caught) {
      if (!mounted.current) return;
      setError(
        caught instanceof WhatsAppApiError
          ? caught.message
          : "Couldn't load your imports. Try again.",
      );
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );

  const hasActive = imports.some(
    (item) => item.status === "queued" || item.status === "running",
  );
  useEffect(() => {
    if (!hasActive) return undefined;
    const timer = setInterval(() => void refresh(), 3_000);
    return () => clearInterval(timer);
  }, [hasActive, refresh]);

  const pickAndImport = useCallback(async () => {
    if (busy) return;
    setNotice(null);
    setError(null);

    let picked: DocumentPicker.DocumentPickerResult;
    try {
      picked = await DocumentPicker.getDocumentAsync({
        type: [
          "application/zip",
          "application/x-zip-compressed",
          "text/plain",
        ],
        copyToCacheDirectory: true,
        multiple: false,
      });
    } catch {
      setError("Couldn't open the file picker. Try again.");
      return;
    }
    if (picked.canceled) return;

    const asset = picked.assets[0];
    if (asset === undefined) return;

    let size = asset.size ?? 0;
    if (size <= 0) {
      try {
        const info = await FileSystem.getInfoAsync(asset.uri);
        if (info.exists && typeof info.size === "number") {
          size = info.size;
        }
      } catch {
        // The validator below answers honestly when the size is unknown.
      }
    }

    const check = validateArchiveFile({
      fileName: asset.name,
      sizeBytes: size,
      mimeType: asset.mimeType,
    });
    if (!check.ok) {
      setError(check.error);
      return;
    }

    let runId: string | null = null;
    setBusy(true);
    setPhase("uploading");
    setProgress(0);
    setStage("Preparing your export…");
    setPendingName(asset.name);
    try {
      const reserved = await peopleApi.reserveImport({
        fileName: asset.name,
        sizeBytes: size,
        mimeType: asset.mimeType ?? null,
      });
      runId = reserved.runId;
      await uploadArchiveParts({
        uri: asset.uri,
        totalBytes: size,
        uploadPath: reserved.uploadPath,
        partCount: reserved.partCount,
        mimeType: check.mimeType,
        onPart: (part) => {
          if (mounted.current) {
            setStage(`Uploading part ${part} of ${reserved.partCount}…`);
          }
        },
        onProgress: (percent) => {
          if (mounted.current) setProgress(percent);
        },
      });
      if (!mounted.current) return;
      setPhase("processing");
      setStage("Starting the import…");
      await peopleApi.finalizeImport(reserved.runId);
      if (!mounted.current) return;
      setNotice("Import started. Messages will appear as they are read.");
      await refresh();
    } catch (caught) {
      if (runId !== null) {
        await peopleApi.deleteImport(runId).catch(() => undefined);
      }
      if (!mounted.current) return;
      setError(
        caught instanceof WhatsAppApiError
          ? caught.message
          : "Couldn't import that chat. Try again.",
      );
    } finally {
      if (mounted.current) {
        setBusy(false);
        setPhase("idle");
        setProgress(0);
        setStage(null);
        setPendingName(null);
      }
      // The picker copied the export into the app cache; remove that copy so
      // repeated attempts don't fill the cache with hundreds of megabytes.
      try {
        const picked = new File(asset.uri);
        if (picked.exists) picked.delete();
      } catch {
        // Content URIs and already-deleted picks are fine to ignore.
      }
    }
  }, [busy, refresh]);

  const remove = useCallback(
    async (runId: string): Promise<string | null> => {
      setNotice(null);
      setError(null);
      try {
        await peopleApi.deleteImport(runId);
        await refresh();
        if (mounted.current) {
          setNotice("Import deleted. Its materials stay in Documents.");
        }
        return null;
      } catch (caught) {
        const message =
          caught instanceof WhatsAppApiError
            ? caught.message
            : "Couldn't delete that import. Try again.";
        if (mounted.current) setError(message);
        return message;
      }
    },
    [refresh],
  );

  return {
    configured: isApiConfigured,
    imports,
    loading,
    error,
    notice,
    busy,
    phase,
    progress,
    stage,
    pendingName,
    refresh,
    pickAndImport,
    remove,
    clearMessages: () => {
      setError(null);
      setNotice(null);
    },
    invalidFileCopy: ARCHIVE_INVALID_FILE,
  };
}
