import {
  API_COPY,
  mapFailure,
  WhatsAppApiError,
} from "../whatsappGroups/api";
import {
  isRecord,
  parseImports,
  parsePersonList,
  parsePersonPage,
  parseReserve,
  parseSummaryStatus,
  type ArchiveImportItem,
  type PersonListItem,
  type PersonPage,
  type PersonSummaryStatus,
  type PersonTimelineCursor,
  type ReserveImport,
} from "./types";

export type PeopleApiDeps = {
  /** `EXPO_PUBLIC_API_BASE_URL`, e.g. `https://app.unipilot.com`. */
  baseUrl: string;
  /** The current Supabase access token, or null when signed out. */
  getToken: () => Promise<string | null>;
  fetch?: typeof fetch;
};

export type ReserveImportInput = {
  fileName: string;
  sizeBytes: number;
  mimeType: string | null;
};

export type PeopleApi = {
  getPeople: (query: string, limit?: number) => Promise<PersonListItem[]>;
  getPerson: (
    key: string,
    cursor?: PersonTimelineCursor | null,
    limit?: number,
  ) => Promise<PersonPage>;
  requestSummary: (key: string) => Promise<PersonSummaryStatus>;
  listImports: () => Promise<ArchiveImportItem[]>;
  reserveImport: (input: ReserveImportInput) => Promise<ReserveImport>;
  finalizeImport: (runId: string) => Promise<void>;
  deleteImport: (runId: string) => Promise<void>;
};

const ROOT = "/api/integrations/whatsapp-groups";

export function createPeopleApi(deps: PeopleApiDeps): PeopleApi {
  const base = deps.baseUrl.trim().replace(/\/+$/, "");
  const doFetch = deps.fetch ?? fetch;

  async function call(
    path: string,
    init: { method: "GET" | "POST" | "DELETE"; body?: unknown },
  ): Promise<{ status: number; json: unknown }> {
    if (base === "") {
      throw new WhatsAppApiError("unconfigured", API_COPY.UNCONFIGURED);
    }
    const token = await deps.getToken();
    if (token === null || token === "") {
      throw new WhatsAppApiError("unauthorized", API_COPY.UNAUTHORIZED);
    }
    let response: Response;
    try {
      response = await doFetch(`${base}${ROOT}${path}`, {
        method: init.method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          ...(init.body === undefined
            ? null
            : { "Content-Type": "application/json" }),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      });
    } catch {
      throw new WhatsAppApiError("network", API_COPY.NETWORK);
    }
    let json: unknown = null;
    try {
      json = await response.json();
    } catch {
      json = null;
    }
    if (!response.ok) throw mapFailure(response.status, json);
    return { status: response.status, json };
  }

  function badResponse(): never {
    throw new WhatsAppApiError("server", API_COPY.BAD_RESPONSE);
  }

  return {
    async getPeople(query, limit = 30) {
      const params = new URLSearchParams({ q: query, limit: String(limit) });
      const { json } = await call(`/people?${params.toString()}`, {
        method: "GET",
      });
      const people = isRecord(json) ? parsePersonList(json.people) : null;
      if (people === null) badResponse();
      return people;
    },

    async getPerson(key, cursor = null, limit = 50) {
      const params = new URLSearchParams({ limit: String(limit) });
      if (cursor !== null) {
        params.set("before", cursor.sentAt);
        params.set("beforeId", cursor.messageId);
      }
      const { json } = await call(
        `/people/${encodeURIComponent(key)}?${params.toString()}`,
        { method: "GET" },
      );
      const page = parsePersonPage(json);
      if (page === null) badResponse();
      return page;
    },

    async requestSummary(key) {
      const { json } = await call(
        `/people/${encodeURIComponent(key)}/summary`,
        { method: "POST" },
      );
      const status = parseSummaryStatus(json);
      if (status === null) badResponse();
      return status;
    },

    async listImports() {
      const { json } = await call("/imports", { method: "GET" });
      const imports = isRecord(json) ? parseImports(json.imports) : null;
      if (imports === null) badResponse();
      return imports;
    },

    async reserveImport(input) {
      const { json } = await call("/imports", {
        method: "POST",
        body: input,
      });
      const reserve = parseReserve(json);
      if (reserve === null) badResponse();
      return reserve;
    },

    async finalizeImport(runId) {
      await call(`/imports/${encodeURIComponent(runId)}/finalize`, {
        method: "POST",
      });
    },

    async deleteImport(runId) {
      await call(`/imports/${encodeURIComponent(runId)}`, {
        method: "DELETE",
      });
    },
  };
}
