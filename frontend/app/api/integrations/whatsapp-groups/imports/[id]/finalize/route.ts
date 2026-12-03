/**
 * POST /api/integrations/whatsapp-groups/imports/{id}/finalize
 *
 * Verify the uploaded export and enqueue the Python archive parser. The run id
 * must belong to the caller and be an archive run; anything else is a 404 with
 * no way to tell which check failed.
 */
import { authenticateBearer, noStoreJson } from "@/lib/auth/apiAuth";
import { isGroupSyncEnabled } from "@/lib/data/groupSync";
import { finalizeArchiveImport } from "@/lib/data/whatsappArchive";
import {
  WHATSAPP_ARCHIVE_NOT_FOUND_ERROR,
  WHATSAPP_ARCHIVE_UPLOAD_ERROR,
  WHATSAPP_GENERIC_ERROR,
  WHATSAPP_GROUPS_DISABLED_ERROR,
} from "@/lib/data/integrationErrors";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await authenticateBearer(request);
  if (!auth.ok) return auth.response;
  if (!isGroupSyncEnabled()) {
    return noStoreJson({ error: WHATSAPP_GROUPS_DISABLED_ERROR }, 404);
  }

  const { id } = await params;
  if (!UUID_PATTERN.test(id)) {
    return noStoreJson({ error: WHATSAPP_ARCHIVE_NOT_FOUND_ERROR }, 404);
  }

  try {
    const result = await finalizeArchiveImport(auth.user.id, id);
    if (result.status === "not-found") {
      return noStoreJson({ error: WHATSAPP_ARCHIVE_NOT_FOUND_ERROR }, 404);
    }
    if (result.status === "rejected") {
      return noStoreJson({ error: WHATSAPP_ARCHIVE_UPLOAD_ERROR }, 400);
    }
    return noStoreJson({ ok: true });
  } catch {
    return noStoreJson({ error: WHATSAPP_GENERIC_ERROR }, 500);
  }
}
