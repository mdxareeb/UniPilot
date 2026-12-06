import type { Logger } from "pino";
import { safeError } from "../log.ts";
import type { GroupParticipantInfo, ReadOnlySocket } from "../socket/readOnly.ts";
import type { GroupInfo, SessionStore } from "../store/types.ts";

/** WhatsApp group JIDs end in `@g.us`; DMs, broadcasts and channels do not. */
export function isGroupJid(jid: string | null | undefined): jid is string {
  return typeof jid === "string" && jid.endsWith("@g.us");
}

/**
 * groupJid -> (participant phone JID or LID) -> display name.
 *
 * This is IN-MEMORY ONLY. It is the bridge's answer to "who sent this history
 * message?" when `msg.pushName` is empty; it is never written to the database
 * and never logged. The database stores the display name and a one-way
 * `sender_key` hash, never the JID/LID itself.
 */
export type SenderDirectory = Map<string, Map<string, string>>;

export interface GroupDiscovery {
  count: number;
  directory: SenderDirectory;
}

/**
 * A participant's display name, in the order a student is most likely to
 * recognise it: the saved contact name, then WhatsApp's verified name, then
 * the sender's own push name. Blank values are skipped; the result is capped at
 * the same 100 characters the parser uses.
 */
function participantName(participant: GroupParticipantInfo): string | null {
  for (const value of [participant.name, participant.verifiedName, participant.notify]) {
    const name = (value ?? "").trim().slice(0, 100);
    if (name !== "") return name;
  }
  return null;
}

/**
 * Build the in-memory lookup for one discovery response. Both the phone JID
 * and the LID are indexed when WhatsApp supplies them, so a message addressed
 * by either identifier resolves to the same person.
 */
export function buildSenderDirectory(
  fetched: Record<
    string,
    { id: string; subject?: string; participants?: GroupParticipantInfo[] }
  >,
): SenderDirectory {
  const directory: SenderDirectory = new Map();
  for (const [key, meta] of Object.entries(fetched)) {
    const groupJid = meta.id || key;
    if (!isGroupJid(groupJid)) continue;

    const names = new Map<string, string>();
    for (const participant of meta.participants ?? []) {
      const name = participantName(participant);
      if (name === null) continue;
      // WhatsApp 7.x addresses members by LID or phone JID depending on the
      // group; metadata can carry both plus a separate phoneNumber. Index all
      // of them so a history message resolves whichever id its key uses.
      for (const participantJid of [
        participant.id,
        participant.lid,
        participant.phoneNumber,
      ]) {
        if (typeof participantJid === "string" && participantJid !== "") {
          names.set(participantJid, name);
        }
      }
    }
    if (names.size > 0) directory.set(groupJid, names);
  }
  return directory;
}

/**
 * Called when the link opens: list every group the account participates in and
 * record it so the student can switch the college ones on.
 *
 * Privacy rule: discovery only records that a group EXISTS (its JID and name).
 * New groups start off, an existing group keeps its owner-chosen state, and
 * nothing is read from any group until the owner switches it on. The
 * participant directory returned here is kept in memory only and is used to
 * name history messages whose `pushName` is empty.
 */
export async function discoverGroups(
  userId: string,
  sock: ReadOnlySocket,
  store: SessionStore,
  logger: Logger,
): Promise<GroupDiscovery> {
  let fetched: Record<
    string,
    { id: string; subject?: string; participants?: GroupParticipantInfo[] }
  >;
  try {
    fetched = await sock.groupFetchAllParticipating();
  } catch (error) {
    // A failed listing must not break the link; the next open tries again.
    logger.warn(safeError(error), "group discovery failed");
    return { count: 0, directory: new Map() };
  }

  const groups: GroupInfo[] = [];
  for (const [key, meta] of Object.entries(fetched)) {
    const jid = meta.id || key;
    if (!isGroupJid(jid)) continue;
    groups.push({ jid, name: (meta.subject ?? "").trim() });
  }

  await store.upsertGroups(userId, groups);
  logger.info({ groups: groups.length }, "groups discovered");
  return { count: groups.length, directory: buildSenderDirectory(fetched) };
}
