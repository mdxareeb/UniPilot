/**
 * WhatsApp archive imports (mobile, 2026-12): a .zip or .txt chat export is
 * uploaded to the private `whatsapp-exports` bucket, parsed by the Python
 * worker, and stored as `integration_messages` with `retention='archive'` plus
 * ordinary `documents` rows for the supported attachments.
 *
 * The reservation, finalize and delete writes are service-side (the run table
 * and the job queue have no client write policy). Reads run through the
 * caller's own client, so owner RLS applies exactly as on the web.
 *
 * Storage caps each object at 50 MiB on the Free plan, so exports larger than
 * that are uploaded in ≤45 MiB parts (`${storage_path}.partNNN`) and joined by
 * the worker. `part_count` records the layout; 0 is a legacy single object.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import type { Database } from "@/lib/supabase/database.types";
import { WHATSAPP_EXPORT_BUCKET } from "./integrationValues";
import {
  WHATSAPP_ARCHIVE_ACTIVE_LIMIT,
  WHATSAPP_ARCHIVE_DAILY_LIMIT,
  WHATSAPP_ARCHIVE_MAX_BYTES,
  archivePartCount,
  archivePartPath,
  validateArchiveFile,
  type ArchiveFileInput,
  type ArchiveImportItem,
  type ArchiveImportStatus,
} from "./whatsappArchiveValues";

export {
  WHATSAPP_ARCHIVE_ACTIVE_LIMIT,
  WHATSAPP_ARCHIVE_DAILY_LIMIT,
  WHATSAPP_ARCHIVE_MAX_BYTES,
  WHATSAPP_ARCHIVE_PART_BYTES,
  WHATSAPP_ARCHIVE_MAX_PARTS,
  archiveLabelFromFileName,
  archivePartCount,
  archivePartPath,
  validateArchiveFile,
  type ArchiveFileCheck,
  type ArchiveFileInput,
  type ArchiveImportItem,
  type ArchiveImportStatus,
} from "./whatsappArchiveValues";

export type ReserveArchiveResult =
  | {
      status: "ok";
      runId: string;
      uploadPath: string;
      maxBytes: number;
      partCount: number;
      label: string;
    }
  | { status: "active" }
  | { status: "rate" }
  | { status: "invalid"; error: string };

/**
 * Reserve an archive run. The client uploads directly to `uploadPath` with its
 * own session (the bucket's owner-folder policy); finalize verifies the real
 * object before the worker is asked to parse it.
 */
export async function reserveArchiveImport(
  userId: string,
  input: ArchiveFileInput,
): Promise<ReserveArchiveResult> {
  const check = validateArchiveFile(input);
  if (!check.ok) return { status: "invalid", error: check.error };

  const service = createServiceClient();
  const dayAgo = new Date(Date.now() - 86_400_000).toISOString();
  const [active, recent] = await Promise.all([
    service
      .from("integration_runs")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("mode", "archive")
      .in("status", ["queued", "running"]),
    service
      .from("integration_runs")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("mode", "archive")
      .gte("created_at", dayAgo),
  ]);
  if (active.error || recent.error) {
    throw new Error("Failed to read the import usage.");
  }
  if ((active.count ?? 0) >= WHATSAPP_ARCHIVE_ACTIVE_LIMIT) {
    return { status: "active" };
  }
  if ((recent.count ?? 0) >= WHATSAPP_ARCHIVE_DAILY_LIMIT) {
    return { status: "rate" };
  }

  const runId = crypto.randomUUID();
  const uploadPath = `${userId}/${runId}/import.${check.extension}`;
  const partCount = archivePartCount(input.sizeBytes);
  const { error } = await service.from("integration_runs").insert({
    id: runId,
    user_id: userId,
    mode: "archive",
    status: "queued",
    storage_path: uploadPath,
    part_count: partCount,
    archive_label: check.label,
    media_count: 0,
  });
  if (error) throw new Error("Failed to reserve the import.");

  return {
    status: "ok",
    runId,
    uploadPath,
    maxBytes: WHATSAPP_ARCHIVE_MAX_BYTES,
    partCount,
    label: check.label,
  };
}

export type FinalizeArchiveResult =
  | { status: "ok" }
  | { status: "not-found" }
  | { status: "rejected" };

/** Remove the logical object and every part, ignoring missing keys. */
async function removeArchiveObjects(
  service: SupabaseClient<Database>,
  path: string,
  partCount: number,
): Promise<void> {
  const paths = new Set<string>([path]);
  for (let part = 1; part <= partCount; part += 1) {
    paths.add(archivePartPath(path, part));
  }
  await service.storage
    .from(WHATSAPP_EXPORT_BUCKET)
    .remove([...paths])
    .catch(() => undefined);
}

/**
 * Verify the uploaded object, then enqueue the `whatsapp.sync` job. Finalize is
 * idempotent: a second call for a run that is already running/succeeded is a
 * no-op, and a live job for the same run is not duplicated.
 */
export async function finalizeArchiveImport(
  userId: string,
  runId: string,
): Promise<FinalizeArchiveResult> {
  const service = createServiceClient();
  const run = await service
    .from("integration_runs")
    .select("id, storage_path, status, part_count")
    .eq("id", runId)
    .eq("user_id", userId)
    .eq("mode", "archive")
    .maybeSingle();
  if (run.error || !run.data?.storage_path) return { status: "not-found" };
  if (run.data.status !== "queued") return { status: "ok" };

  const path = run.data.storage_path;
  const partCount = run.data.part_count ?? 0;

  let valid = false;
  if (partCount > 0) {
    const folder = path.slice(0, Math.max(0, path.lastIndexOf("/")));
    const listed = await service.storage
      .from(WHATSAPP_EXPORT_BUCKET)
      .list(folder, { limit: 100 });
    const byName = new Map(
      (listed.data ?? []).map((entry) => [entry.name, entry] as const),
    );
    let total = 0;
    let found = 0;
    for (let part = 1; part <= partCount; part += 1) {
      const name = archivePartPath(path, part).split("/").pop() ?? "";
      const entry = byName.get(name);
      if (!entry) continue;
      found += 1;
      total += Number(entry.metadata?.size ?? 0);
    }
    valid =
      !listed.error &&
      found === partCount &&
      total > 0 &&
      total <= WHATSAPP_ARCHIVE_MAX_BYTES;
  } else {
    // Legacy single-object run.
    const info = await service.storage.from(WHATSAPP_EXPORT_BUCKET).info(path);
    const size = info.data?.size ?? 0;
    valid = !info.error && size > 0 && size <= WHATSAPP_ARCHIVE_MAX_BYTES;
  }

  if (!valid) {
    await removeArchiveObjects(service, path, partCount);
    await service
      .from("integration_runs")
      .delete()
      .eq("id", runId)
      .eq("user_id", userId);
    return { status: "rejected" };
  }

  const live = await service
    .from("jobs")
    .select("id, payload")
    .eq("user_id", userId)
    .eq("kind", "whatsapp.sync")
    .in("status", ["queued", "running"])
    .limit(100);
  if (live.error) throw new Error("Failed to read the import job.");
  if (
    (live.data ?? []).some(
      (job) => (job.payload as { runId?: string } | null)?.runId === runId,
    )
  ) {
    return { status: "ok" };
  }

  const { error } = await service.from("jobs").insert({
    user_id: userId,
    kind: "whatsapp.sync",
    payload: { runId },
  });
  if (error) throw new Error("Failed to start the import.");
  return { status: "ok" };
}

function statusOf(value: string): ArchiveImportStatus {
  return value === "queued" ||
    value === "running" ||
    value === "succeeded" ||
    value === "failed"
    ? value
    : "failed";
}

type ArchiveRunRow = {
  id: string;
  archive_label: string | null;
  status: string;
  message_count: number;
  media_count: number;
  error: string | null;
  created_at: string;
  completed_at: string | null;
};

function toItem(row: ArchiveRunRow): ArchiveImportItem {
  return {
    id: row.id,
    label: row.archive_label?.trim() || "Imported chat",
    status: statusOf(row.status),
    messageCount: row.message_count,
    mediaCount: row.media_count,
    error: row.status === "failed" ? row.error : null,
    createdAt: row.created_at,
    completedAt: row.completed_at,
  };
}

/** The owner's archive imports, newest first. Reads through the caller's RLS. */
export async function listArchiveImports(
  userId: string,
  options: { client?: SupabaseClient<Database> } = {},
): Promise<ArchiveImportItem[]> {
  const supabase = options.client ?? (await createClient());
  const { data, error } = await supabase
    .from("integration_runs")
    .select(
      "id, archive_label, status, message_count, media_count, error, created_at, completed_at",
    )
    .eq("user_id", userId)
    .eq("mode", "archive")
    .order("created_at", { ascending: false })
    .limit(20);
  if (error) throw new Error("Failed to load the imports.");
  return (data ?? []).map(toItem);
}

/** One import, owner-scoped, or null. */
export async function getArchiveImport(
  userId: string,
  runId: string,
  options: { client?: SupabaseClient<Database> } = {},
): Promise<ArchiveImportItem | null> {
  const supabase = options.client ?? (await createClient());
  const { data, error } = await supabase
    .from("integration_runs")
    .select(
      "id, archive_label, status, message_count, media_count, error, created_at, completed_at",
    )
    .eq("id", runId)
    .eq("user_id", userId)
    .eq("mode", "archive")
    .maybeSingle();
  if (error) throw new Error("Failed to load the import.");
  return data ? toItem(data) : null;
}

export type DeleteArchiveResult = { status: "ok" } | { status: "not-found" };

/**
 * Delete an import: the uploaded zip, the run, and its messages. Materials stay
 * in Documents by design (the import links are SET NULL on delete); the UI
 * says so. A missing object is not an error — the run is still removed.
 */
export async function deleteArchiveImport(
  userId: string,
  runId: string,
): Promise<DeleteArchiveResult> {
  const service = createServiceClient();
  const run = await service
    .from("integration_runs")
    .select("id, storage_path, part_count")
    .eq("id", runId)
    .eq("user_id", userId)
    .eq("mode", "archive")
    .maybeSingle();
  if (run.error || !run.data) return { status: "not-found" };

  if (run.data.storage_path) {
    await removeArchiveObjects(
      service,
      run.data.storage_path,
      run.data.part_count ?? 0,
    );
  }

  const { error } = await service
    .from("integration_runs")
    .delete()
    .eq("id", runId)
    .eq("user_id", userId);
  if (error) throw new Error("Failed to delete the import.");
  return { status: "ok" };
}
