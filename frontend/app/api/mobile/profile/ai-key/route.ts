/**
 * GET/POST/PATCH/DELETE /api/mobile/profile/ai-key
 *
 * Bearer BYOK management for the mobile More tab. `authenticateBearer` already
 * validates the session and the onboarding gate; every response is no-store.
 */
import { authenticateBearer } from "@/lib/auth/apiAuth";
import { createAiKeyHandlers } from "@/lib/ai/byok/api";

const handlers = createAiKeyHandlers(async (request) => {
  const auth = await authenticateBearer(request);
  if (!auth.ok) return { ok: false, response: auth.response };
  return { ok: true, userId: auth.user.id };
});

export const GET = handlers.GET;
export const POST = handlers.POST;
export const PATCH = handlers.PATCH;
export const DELETE = handlers.DELETE;
