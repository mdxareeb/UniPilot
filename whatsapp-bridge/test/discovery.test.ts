import assert from "node:assert/strict";
import { describe, it } from "node:test";
import pino from "pino";
import { discoverGroups, isGroupJid } from "../src/groups/discovery.ts";
import { makeReadOnlySocket } from "../src/socket/readOnly.ts";
import { FakeSocket } from "./helpers/fakeSocket.ts";
import { MemoryStore } from "./helpers/memoryStore.ts";

const USER = "11111111-1111-1111-1111-111111111111";
const silent = pino({ level: "silent" });

function socketWith(groups: FakeSocket["groups"]) {
  const fake = new FakeSocket();
  fake.groups = groups;
  return makeReadOnlySocket(fake);
}

describe("group discovery", () => {
  it("recognises only group JIDs", () => {
    assert.equal(isGroupJid("120363@g.us"), true);
    assert.equal(isGroupJid("1555@s.whatsapp.net"), false);
    assert.equal(isGroupJid("status@broadcast"), false);
    assert.equal(isGroupJid("123@newsletter"), false);
    assert.equal(isGroupJid(undefined), false);
  });

  it("records every group as OFF", async () => {
    const store = new MemoryStore();
    const sock = socketWith({
      "1@g.us": { id: "1@g.us", subject: "CS301 Data Structures" },
      "2@g.us": { id: "2@g.us", subject: "Family" },
    });

    const discovery = await discoverGroups(USER, sock, store, silent);
    assert.equal(discovery.count, 2);
    assert.deepEqual(
      [...store.groups.values()].map((g) => [g.name, g.active]),
      [
        ["CS301 Data Structures", false],
        ["Family", false],
      ],
    );
    assert.deepEqual([...(await store.listActiveGroups(USER))], []);
  });

  it("never changes a group the owner already switched on", async () => {
    const store = new MemoryStore();
    store.groups.set(`${USER}|1@g.us`, { jid: "1@g.us", name: "old name", active: true });
    const sock = socketWith({ "1@g.us": { id: "1@g.us", subject: "Renamed" } });

    await discoverGroups(USER, sock, store, silent);

    const row = store.groups.get(`${USER}|1@g.us`)!;
    assert.equal(row.name, "Renamed");
    assert.equal(row.active, true);
    assert.deepEqual([...(await store.listActiveGroups(USER))], ["1@g.us"]);
  });

  it("ignores anything that is not a group", async () => {
    const store = new MemoryStore();
    const sock = socketWith({
      "1@g.us": { id: "1@g.us", subject: "Real group" },
      "x@s.whatsapp.net": { id: "x@s.whatsapp.net", subject: "A person" },
    });
    const discovery = await discoverGroups(USER, sock, store, silent);
    assert.equal(discovery.count, 1);
    assert.equal(store.groups.size, 1);
  });

  it("survives a failed listing without breaking the link", async () => {
    const store = new MemoryStore();
    const fake = new FakeSocket();
    fake.groupFetchAllParticipating = async () => {
      throw new Error("rate-overlimit");
    };
    const sock = makeReadOnlySocket(fake);
    const discovery = await discoverGroups(USER, sock, store, silent);
    assert.equal(discovery.count, 0);
    assert.equal(discovery.directory.size, 0);
    assert.equal(store.groups.size, 0);
  });

  it("handles a group with no subject", async () => {
    const store = new MemoryStore();
    const sock = socketWith({ "1@g.us": { id: "1@g.us" } });
    await discoverGroups(USER, sock, store, silent);
    assert.equal(store.groups.get(`${USER}|1@g.us`)!.name, "");
  });

  it("builds an in-memory participant directory without persisting a JID", async () => {
    const store = new MemoryStore();
    const sock = socketWith({
      "1@g.us": {
        id: "1@g.us",
        subject: "CS301",
        participants: [
          {
            id: "111@s.whatsapp.net",
            lid: "222@lid",
            name: "Alice Smith",
            admin: "admin",
          },
          {
            id: "666@lid",
            phoneNumber: "777@s.whatsapp.net",
            notify: "Carol",
            admin: "superadmin",
          },
          { id: "333@s.whatsapp.net", notify: "Bob", admin: null },
          { id: "444@s.whatsapp.net", verifiedName: "Prof Rao" },
          { id: "555@s.whatsapp.net" },
        ],
      },
    });

    const discovery = await discoverGroups(USER, sock, store, silent);
    const names = discovery.directory.get("1@g.us")!;
    assert.equal(names.get("111@s.whatsapp.net"), "Alice Smith");
    assert.equal(names.get("222@lid"), "Alice Smith");
    assert.equal(names.get("666@lid"), "Carol");
    assert.equal(
      names.get("777@s.whatsapp.net"),
      "Carol",
      "phoneNumber is indexed even when id is a LID",
    );
    assert.equal(names.get("333@s.whatsapp.net"), "Bob");
    assert.equal(names.get("444@s.whatsapp.net"), "Prof Rao");
    assert.equal(names.has("555@s.whatsapp.net"), false);

    // Admins become suggestions as one-way identities; names arrive from
    // their own messages (group metadata no longer carries them).
    assert.equal(discovery.admins.length, 2);
    assert.deepEqual(
      discovery.admins.map((admin) => admin.groupJid),
      ["1@g.us", "1@g.us"],
    );
    assert.ok(discovery.admins.every((admin) => admin.senderKey.length === 64));
    assert.equal(JSON.stringify(discovery.admins).includes("@s.whatsapp.net"), false);
    assert.equal(JSON.stringify(discovery.admins).includes("@lid"), false);

    // The persisted group row still carries only the group name.
    assert.equal(store.groups.get(`${USER}|1@g.us`)!.name, "CS301");
    assert.equal(JSON.stringify(store.groups).includes("@s.whatsapp.net"), false);
    assert.equal(JSON.stringify(store.groups).includes("@lid"), false);
  });
});
