import {
  parseAiKeyStatus,
  type AiKeyStatus,
  type SaveAiKeyInput,
} from "./types";

export class AiProviderApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "AiProviderApiError";
    this.status = status;
  }
}

export type AiProviderApiDeps = {
  baseUrl: string;
  getToken: () => Promise<string | null>;
  fetch?: typeof fetch;
};

const ROOT = "/api/mobile/profile/ai-key";

export type AiProviderApi = {
  get: () => Promise<AiKeyStatus>;
  save: (input: SaveAiKeyInput) => Promise<AiKeyStatus>;
  setEnabled: (isEnabled: boolean) => Promise<AiKeyStatus>;
  remove: () => Promise<AiKeyStatus>;
};

export function createAiProviderApi(deps: AiProviderApiDeps): AiProviderApi {
  const base = deps.baseUrl.trim().replace(/\/+$/, "");
  const doFetch = deps.fetch ?? fetch;

  async function call(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    body?: unknown,
  ): Promise<AiKeyStatus> {
    if (base === "") {
      throw new AiProviderApiError(
        0,
        "This build isn't connected to the UniPilot server.",
      );
    }
    const token = await deps.getToken();
    if (token === null) {
      throw new AiProviderApiError(401, "Sign in again to manage your AI key.");
    }
    let response: Response;
    try {
      response = await doFetch(`${base}${ROOT}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new AiProviderApiError(0, "Couldn't reach the UniPilot server.");
    }
    const json = (await response.json().catch(() => null)) as unknown;
    if (!response.ok) {
      const message =
        typeof json === "object" &&
        json !== null &&
        typeof (json as { error?: unknown }).error === "string"
          ? (json as { error: string }).error
          : "Couldn't update your AI key.";
      throw new AiProviderApiError(response.status, message);
    }
    const status = parseAiKeyStatus(json);
    if (status === null) {
      throw new AiProviderApiError(0, "The server returned an unusable response.");
    }
    return status;
  }

  return {
    get: () => call("GET"),
    save: (input) => call("POST", input),
    setEnabled: (isEnabled) => call("PATCH", { isEnabled }),
    remove: () => call("DELETE"),
  };
}
