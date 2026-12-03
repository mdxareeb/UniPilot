/**
 * DELETE /api/integrations/whatsapp-groups/imports/{id}
 *
 * Delete an archive import: its uploaded zip, the run and its messages.
 * Extracted materials stay in Documents by design; the app says so before the
 * confirmation. Owner-scoped and idempotent from the client's point of view:
 * a run that is already gone is a 404.
 */
import { authenticateBearer, noStoreJson } from "@/lib/auth/apiAuth";
import { isGroupSyncEnabled } from "@/lib/data/groupSync";
import { deleteArchiveImport } from "@/lib/data/whatsappArchive";
import {
  WHATSAPP_ARCHIVE_NOT_FOUND_ERROR,
  WHATSAPP_GENERIC_ERROR,
  WHATSAPP_GROUPS_DISABLED_ERROR,
} from "@/lib/data/integrationErrors";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function DELETE(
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
    const result = await deleteArchiveImport(auth.user.id, id);
    if (result.status === "not-found") {
      return noStoreJson({ error: WHATSAPP_ARCHIVE_NOT_FOUND_ERROR }, 404);
    }
    return noStoreJson({ ok: true });
  } catch {
    return noStoreJson({ error: WHATSAPP_GENERIC_ERROR }, 500);
  }
}
