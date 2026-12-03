/**
 * GET /api/integrations/whatsapp-groups/people/{key}?before=&beforeId=&limit=
 *
 * One person's header, cached summary and a page of the live+archive timeline.
 * The key is the normalized display name; the response's `nextCursor` is the
 * `(sentAt, messageId)` pair to pass back for the next page.
 */
import { authenticateBearer, noStoreJson } from "@/lib/auth/apiAuth";
import { getPersonPage } from "@/lib/data/whatsappPeople";
import { isUuid } from "@/lib/data/whatsappPeopleValues";
import {
  WHATSAPP_GENERIC_ERROR,
  WHATSAPP_PERSON_NOT_FOUND_ERROR,
} from "@/lib/data/integrationErrors";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ key: string }> },
): Promise<Response> {
  const auth = await authenticateBearer(request);
  if (!auth.ok) return auth.response;

  const { key } = await params;
  const url = new URL(request.url);
  const before = url.searchParams.get("before");
  const beforeId = url.searchParams.get("beforeId");
  const rawLimit = Number.parseInt(url.searchParams.get("limit") ?? "", 10);
  const limit = Number.isFinite(rawLimit) ? rawLimit : 50;

  if ((before === null) !== (beforeId === null)) {
    return noStoreJson({ error: WHATSAPP_GENERIC_ERROR }, 400);
  }
  if (before !== null && Number.isNaN(Date.parse(before))) {
    return noStoreJson({ error: WHATSAPP_GENERIC_ERROR }, 400);
  }
  if (beforeId !== null && !isUuid(beforeId)) {
    return noStoreJson({ error: WHATSAPP_GENERIC_ERROR }, 400);
  }

  try {
    const page = await getPersonPage(
      auth.user.id,
      key,
      before === null || beforeId === null
        ? null
        : { sentAt: before, messageId: beforeId },
      limit,
      { client: auth.user.client },
    );
    if (page === null) {
      return noStoreJson({ error: WHATSAPP_PERSON_NOT_FOUND_ERROR }, 404);
    }
    return noStoreJson(page);
  } catch {
    return noStoreJson({ error: WHATSAPP_GENERIC_ERROR }, 500);
  }
}
