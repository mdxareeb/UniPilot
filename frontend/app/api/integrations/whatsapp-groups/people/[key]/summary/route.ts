/**
 * POST /api/integrations/whatsapp-groups/people/{key}/summary
 *
 * Queue one cached AI summary for a person. A fresh cache is `ready`; an
 * unconfigured server is `unavailable` without a pointless job; a job already
 * queued/running is `queued` and never duplicated. The client polls the person
 * route for the settled summary.
 */
import { authenticateBearer, noStoreJson } from "@/lib/auth/apiAuth";
import { requestPersonSummary } from "@/lib/data/whatsappPeople";
import {
  WHATSAPP_GENERIC_ERROR,
  WHATSAPP_PERSON_NOT_FOUND_ERROR,
} from "@/lib/data/integrationErrors";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ key: string }> },
): Promise<Response> {
  const auth = await authenticateBearer(request);
  if (!auth.ok) return auth.response;

  const { key } = await params;
  try {
    const result = await requestPersonSummary(auth.user.id, key, {
      client: auth.user.client,
    });
    if (result.status === "not-found") {
      return noStoreJson({ error: WHATSAPP_PERSON_NOT_FOUND_ERROR }, 404);
    }
    if (result.status === "queued") {
      return noStoreJson({ status: "queued" }, 202);
    }
    return noStoreJson({ status: result.status });
  } catch {
    return noStoreJson({ error: WHATSAPP_GENERIC_ERROR }, 500);
  }
}
