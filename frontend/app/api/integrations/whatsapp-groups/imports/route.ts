/**
 * GET  /api/integrations/whatsapp-groups/imports
 * POST /api/integrations/whatsapp-groups/imports
 *
 * The mobile app's archive-import channel. GET lists the owner's imports (the
 * caller's JWT, so owner RLS applies). POST reserves a run and returns the
 * owner-folder path the app uploads to directly; `finalize` verifies the real
 * object before the worker parses it.
 */
import { authenticateBearer, noStoreJson } from "@/lib/auth/apiAuth";
import { isGroupSyncEnabled } from "@/lib/data/groupSync";
import {
  listArchiveImports,
  reserveArchiveImport,
  validateArchiveFile,
  type ArchiveFileInput,
} from "@/lib/data/whatsappArchive";
import {
  WHATSAPP_ARCHIVE_ACTIVE_ERROR,
  WHATSAPP_ARCHIVE_RATE_ERROR,
  WHATSAPP_GENERIC_ERROR,
  WHATSAPP_GROUPS_DISABLED_ERROR,
} from "@/lib/data/integrationErrors";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readInput(body: unknown): ArchiveFileInput | null {
  if (!isRecord(body)) return null;
  const { fileName, sizeBytes, mimeType } = body;
  if (typeof fileName !== "string" || typeof sizeBytes !== "number") {
    return null;
  }
  if (mimeType !== undefined && mimeType !== null && typeof mimeType !== "string") {
    return null;
  }
  return {
    fileName,
    sizeBytes,
    mimeType: typeof mimeType === "string" ? mimeType : null,
  };
}

export async function GET(request: Request): Promise<Response> {
  const auth = await authenticateBearer(request);
  if (!auth.ok) return auth.response;
  if (!isGroupSyncEnabled()) {
    return noStoreJson({ error: WHATSAPP_GROUPS_DISABLED_ERROR }, 404);
  }

  try {
    const imports = await listArchiveImports(auth.user.id, {
      client: auth.user.client,
    });
    return noStoreJson({ imports });
  } catch {
    return noStoreJson({ error: WHATSAPP_GENERIC_ERROR }, 500);
  }
}

export async function POST(request: Request): Promise<Response> {
  const auth = await authenticateBearer(request);
  if (!auth.ok) return auth.response;
  if (!isGroupSyncEnabled()) {
    return noStoreJson({ error: WHATSAPP_GROUPS_DISABLED_ERROR }, 404);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return noStoreJson({ error: WHATSAPP_GENERIC_ERROR }, 400);
  }

  const input = readInput(body);
  if (input === null) {
    return noStoreJson(
      { error: "Choose a WhatsApp chat export to import." },
      400,
    );
  }

  const check = validateArchiveFile(input);
  if (!check.ok) return noStoreJson({ error: check.error }, 400);

  try {
    const result = await reserveArchiveImport(auth.user.id, input);
    if (result.status === "invalid") {
      return noStoreJson({ error: result.error }, 400);
    }
    if (result.status === "active") {
      return noStoreJson({ error: WHATSAPP_ARCHIVE_ACTIVE_ERROR }, 429);
    }
    if (result.status === "rate") {
      return noStoreJson({ error: WHATSAPP_ARCHIVE_RATE_ERROR }, 429);
    }
    return noStoreJson(
      {
        runId: result.runId,
        uploadPath: result.uploadPath,
        maxBytes: result.maxBytes,
        partCount: result.partCount,
        label: result.label,
      },
      201,
    );
  } catch {
    return noStoreJson({ error: WHATSAPP_GENERIC_ERROR }, 500);
  }
}
