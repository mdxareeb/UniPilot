/**
 * POST /api/integrations/whatsapp-groups/review-mode   { "mode": "balanced" }
 *
 * Saves the live sync's forward-looking review mode for the signed-in student.
 * Existing pending suggestions are never touched: the mode decides what happens
 * to items extracted from new messages.
 *
 * `manual` waits on everything, `balanced` adds confident items and reviews the
 * uncertain ones, and `automatic` adds every safe item. The session row is
 * service-side by design, so the data layer scopes the write by the Bearer
 * user's id.
 */
import { authenticateBearer, noStoreJson } from "@/lib/auth/apiAuth";
import { isGroupSyncEnabled, setLiveReviewMode } from "@/lib/data/groupSync";
import {
  LIVE_REVIEW_MODES,
  type LiveReviewMode,
} from "@/lib/data/groupSyncValues";
import {
  WHATSAPP_GENERIC_ERROR,
  WHATSAPP_GROUPS_DISABLED_ERROR,
} from "@/lib/data/integrationErrors";

const MAX_BODY_BYTES = 512;
const INVALID_MODE = "Choose a valid review mode.";
const NOT_LINKED = "Link WhatsApp first to choose a review mode.";

export async function POST(request: Request): Promise<Response> {
  const auth = await authenticateBearer(request);
  if (!auth.ok) return auth.response;
  if (!isGroupSyncEnabled()) {
    return noStoreJson({ error: WHATSAPP_GROUPS_DISABLED_ERROR }, 404);
  }

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) {
    return noStoreJson({ error: "That request is too large." }, 413);
  }

  let body: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) {
      return noStoreJson({ error: "That request is too large." }, 413);
    }
    body = JSON.parse(text);
  } catch {
    return noStoreJson({ error: INVALID_MODE }, 400);
  }

  const mode =
    typeof body === "object" && body !== null
      ? (body as { mode?: unknown }).mode
      : undefined;
  if (
    typeof mode !== "string" ||
    !(LIVE_REVIEW_MODES as readonly string[]).includes(mode)
  ) {
    return noStoreJson({ error: INVALID_MODE }, 400);
  }

  try {
    const result = await setLiveReviewMode(auth.user.id, mode as LiveReviewMode);
    if (result.status === "not-found") {
      return noStoreJson({ error: NOT_LINKED }, 409);
    }
    return noStoreJson({ ok: true, reviewMode: mode });
  } catch {
    return noStoreJson({ error: WHATSAPP_GENERIC_ERROR }, 500);
  }
}
