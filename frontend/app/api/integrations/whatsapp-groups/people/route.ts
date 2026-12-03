/**
 * GET /api/integrations/whatsapp-groups/people?q=&limit=
 *
 * The mobile People list: recent people when `q` is empty, otherwise a
 * normalized name match. Reads through the caller's own JWT, so the SQL
 * functions see `auth.uid()` and owner RLS applies.
 */
import { authenticateBearer, noStoreJson } from "@/lib/auth/apiAuth";
import { searchPeople } from "@/lib/data/whatsappPeople";
import { WHATSAPP_GENERIC_ERROR } from "@/lib/data/integrationErrors";

export async function GET(request: Request): Promise<Response> {
  const auth = await authenticateBearer(request);
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const query = (url.searchParams.get("q") ?? "").slice(0, 100);
  const rawLimit = Number.parseInt(url.searchParams.get("limit") ?? "", 10);
  const limit = Number.isFinite(rawLimit) ? rawLimit : 30;

  try {
    const people = await searchPeople(auth.user.id, query, limit, {
      client: auth.user.client,
    });
    return noStoreJson({ people });
  } catch {
    return noStoreJson({ error: WHATSAPP_GENERIC_ERROR }, 500);
  }
}
