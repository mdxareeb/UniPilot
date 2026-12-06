/**
 * Shared BYOK API handlers for the web (cookie session) and mobile (Bearer)
 * routes. Auth is injected; every response is no-store and only the masked
 * credential status is ever returned.
 */
import { noStoreJson } from "@/lib/auth/apiAuth";
import {
  AiKeyError,
  deleteAiKey,
  getAiKeyStatus,
  saveAiKey,
  setAiKeyEnabled,
} from "./credentials";

export type AiKeyAuthResult =
  | { ok: true; userId: string }
  | { ok: false; response: Response };

export type AiKeyAuthenticate = (
  request: Request,
) => Promise<AiKeyAuthResult>;

function errorResponse(error: unknown): Response {
  if (error instanceof AiKeyError) {
    return noStoreJson({ error: error.message }, error.status);
  }
  return noStoreJson(
    { error: "Something went wrong. Please try again." },
    500,
  );
}

function isJson(request: Request): boolean {
  const contentType = request.headers.get("content-type") ?? "";
  return contentType.toLowerCase().startsWith("application/json");
}

async function readJson(request: Request): Promise<unknown> {
  if (!isJson(request)) {
    throw new AiKeyError(400, "Send a valid AI provider request.");
  }
  try {
    return await request.json();
  } catch {
    throw new AiKeyError(400, "Send a valid AI provider request.");
  }
}

export function createAiKeyHandlers(authenticate: AiKeyAuthenticate) {
  return {
    GET: async (request: Request): Promise<Response> => {
      const auth = await authenticate(request);
      if (!auth.ok) return auth.response;
      try {
        return noStoreJson(await getAiKeyStatus(auth.userId));
      } catch (error) {
        return errorResponse(error);
      }
    },

    POST: async (request: Request): Promise<Response> => {
      const auth = await authenticate(request);
      if (!auth.ok) return auth.response;
      try {
        const body = await readJson(request);
        return noStoreJson(await saveAiKey(auth.userId, body));
      } catch (error) {
        return errorResponse(error);
      }
    },

    PATCH: async (request: Request): Promise<Response> => {
      const auth = await authenticate(request);
      if (!auth.ok) return auth.response;
      try {
        const body = await readJson(request);
        const record =
          typeof body === "object" && body !== null && !Array.isArray(body)
            ? (body as Record<string, unknown>)
            : null;
        if (record === null || typeof record.isEnabled !== "boolean") {
          return noStoreJson(
            { error: "Send an isEnabled true/false value." },
            400,
          );
        }
        const result = await setAiKeyEnabled(auth.userId, record.isEnabled);
        if (result === "not_found") {
          return noStoreJson({ error: "No AI key is configured." }, 404);
        }
        return noStoreJson(await getAiKeyStatus(auth.userId));
      } catch (error) {
        return errorResponse(error);
      }
    },

    DELETE: async (request: Request): Promise<Response> => {
      const auth = await authenticate(request);
      if (!auth.ok) return auth.response;
      try {
        await deleteAiKey(auth.userId);
        return noStoreJson({ configured: false });
      } catch (error) {
        return errorResponse(error);
      }
    },
  };
}
