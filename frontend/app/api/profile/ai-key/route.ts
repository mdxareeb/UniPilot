/**
 * GET/POST/PATCH/DELETE /api/profile/ai-key
 *
 * Cookie-session BYOK management for the web settings page. The same-origin
 * check is deliberate: this route writes a secret and must not accept a
 * cross-site request. Every response is no-store and masked.
 */
import { noStoreJson } from "@/lib/auth/apiAuth";
import { isSameOriginRequest } from "@/lib/auth/sameOrigin";
import { sessionUser } from "@/lib/auth/session";
import { createAiKeyHandlers } from "@/lib/ai/byok/api";
import { getOnboardingState } from "@/lib/data/onboarding";

const handlers = createAiKeyHandlers(async (request) => {
  const { user } = await sessionUser();
  if (!user) {
    return {
      ok: false,
      response: noStoreJson({ error: "Sign in to manage your AI key." }, 401),
    };
  }
  if (!(await isSameOriginRequest(request))) {
    return {
      ok: false,
      response: noStoreJson({ error: "Cross-site requests are not allowed." }, 403),
    };
  }
  const state = await getOnboardingState(user.id);
  if (!state.completed) {
    return {
      ok: false,
      response: noStoreJson({ error: "Finish onboarding first." }, 403),
    };
  }
  return { ok: true, userId: user.id };
});

export const GET = handlers.GET;
export const POST = handlers.POST;
export const PATCH = handlers.PATCH;
export const DELETE = handlers.DELETE;
