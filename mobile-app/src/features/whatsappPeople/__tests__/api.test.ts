import { WhatsAppApiError } from "../../whatsappGroups/api";
import { createPeopleApi } from "../api";

function reply(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

const PERSON = {
  key: "alice smith",
  name: "Alice Smith",
  messageCount: 3,
  materialCount: 1,
  lastMessageAt: "2026-11-18T10:00:00Z",
  groups: ["3rd SEM ISE"],
  liveCount: 2,
  importCount: 1,
  isAdmin: false,
};

function setup(status = 200, body: unknown = { people: [PERSON] }) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const api = createPeopleApi({
    baseUrl: "https://app.test",
    getToken: async () => "token",
    fetch: (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return reply(status, body);
    }) as typeof fetch,
  });
  return { api, calls };
}

describe("people api", () => {
  test("lists people with the bearer token", async () => {
    const { api, calls } = setup();
    await expect(api.getPeople("alice")).resolves.toEqual([PERSON]);
    expect(calls[0].url).toBe(
      "https://app.test/api/integrations/whatsapp-groups/people?q=alice&limit=30",
    );
    expect(
      (calls[0].init?.headers as Record<string, string>).Authorization,
    ).toBe("Bearer token");
  });

  test("loads a person page and sends the composite cursor", async () => {
    const page = {
      profile: { ...PERSON, firstMessageAt: "2026-11-01T10:00:00Z" },
      summary: null,
      messages: [],
      nextCursor: null,
    };
    const { api, calls } = setup(200, page);
    await expect(
      api.getPerson("alice smith", {
        sentAt: "2026-11-18T10:00:00Z",
        messageId: "11111111-1111-4111-8111-111111111111",
      }),
    ).resolves.toEqual(page);
    expect(calls[0].url).toContain("before=2026-11-18T10%3A00%3A00Z");
    expect(calls[0].url).toContain(
      "beforeId=11111111-1111-4111-8111-111111111111",
    );
  });

  test("reserves and parses an import", async () => {
    const reserved = {
      runId: "11111111-1111-4111-8111-111111111111",
      uploadPath: "user/run/import.zip",
      maxBytes: 314572800,
      partCount: 1,
      label: "Class",
    };
    const { api, calls } = setup(201, reserved);
    await expect(
      api.reserveImport({
        fileName: "WhatsApp Chat with Class.zip",
        sizeBytes: 1024,
        mimeType: "application/zip",
      }),
    ).resolves.toEqual(reserved);
    expect(calls[0].init?.method).toBe("POST");
    expect(JSON.parse(calls[0].init?.body as string)).toMatchObject({
      fileName: "WhatsApp Chat with Class.zip",
    });
  });

  test("surfaces the server's plain error copy", async () => {
    const { api } = setup(429, { error: "A chat import is already running." });
    await expect(api.reserveImport({
      fileName: "chat.zip",
      sizeBytes: 1,
      mimeType: "application/zip",
    })).rejects.toMatchObject({
      message: "A chat import is already running.",
    });
  });

  test("rejects a malformed successful body", async () => {
    const { api } = setup(200, { people: [{ nope: true }] });
    await expect(api.getPeople("")).rejects.toBeInstanceOf(WhatsAppApiError);
  });

  test("refuses to call the network without a base URL or token", async () => {
    let called = false;
    const api = createPeopleApi({
      baseUrl: "",
      getToken: async () => "token",
      fetch: (async () => {
        called = true;
        return reply(200, {});
      }) as typeof fetch,
    });
    await expect(api.getPeople("")).rejects.toMatchObject({
      kind: "unconfigured",
    });
    expect(called).toBe(false);

    const signedOut = createPeopleApi({
      baseUrl: "https://app.test",
      getToken: async () => null,
      fetch: (async () => {
        called = true;
        return reply(200, {});
      }) as typeof fetch,
    });
    await expect(signedOut.getPeople("")).rejects.toMatchObject({
      kind: "unauthorized",
    });
  });
});
