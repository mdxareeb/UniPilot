# WhatsApp people archive + AI summaries — implementation plan

**Date:** 2026-12-03
**Status:** Plan only. No implementation until approved.
**Goal:** In the mobile app, list the people in the captured college WhatsApp
groups; typing a name opens a person dossier with an AI summary and every
stored message (date, group, text, materials). The dossier combines the
automatic 30-day live capture with full-history chat imports. Imported chats
are stored until the user deletes them. UniPilot stays read-only toward
WhatsApp.

---

## 1. What already exists (verified against the hosted project)

| Area | Current state |
| --- | --- |
| Live capture | `whatsapp-bridge/` ingests active groups into `raw_messages`; media goes to the `documents` bucket with `source='whatsapp_group'`. |
| Hosted data | 47 groups, 2 active (`25-26 ISE Batch-2`, `3rd SEM ISE 2025-2026`), 256 raw messages (Aug 6 – Dec 1), 80 with media, 38 `whatsapp_group` documents, 42 documents total. |
| **Critical blocker** | **All 256 live rows have `sender_name = "Unknown member"`.** `parseGroupMessage` uses only `msg.pushName`, which history sync does not provide. The parser never persists a participant JID, so the rows cannot be repaired retroactively without a re-sync or an import. |
| Live session | `whatsapp_sessions` is disconnected/stale (last heartbeat Dec 1; pairing code expired). A re-link with the spare number is required to verify live capture and replay history. |
| Existing import | Web-only `.txt` upload to the private `whatsapp-exports` bucket; Python `wa_service` parses it, writes `integration_runs`/`integration_messages`/`integration_candidates`, and extracts events. No archive mode, no `.zip`, no media. |
| Storage limits | Hosted global Storage limit: **50 MiB** (`52428800`). `whatsapp-exports`: **25 MiB, `text/plain` only**. `documents`: 25 MiB per file; PDF/DOCX/PPTX/PNG/JPEG. |
| Schema drift | Hosted `integration_runs.mode` accepts `sync`; `review_mode` accepts only `manual|automatic` (the repo migration says `balanced`). New migrations must be idempotent and must preserve `sync`. |
| Reusable pieces | `frontend/lib/data/groupSync.ts`, Bearer route pattern, `frontend/lib/data/integrations.ts` reserve/finalize pattern, mobile `whatsappGroups` feature, `openMaterialFile`, `MotionEnter`, `backend/worker/groupsync/gemini.mjs`, `whatsapp/wa_service`. |

### Why the person feature needs a sender fix first

A person dossier keyed on "Unknown member" is useless. The bridge must resolve
a display name from the group participant directory:

```
msg.pushName
  → group participant name / verifiedName / notify
  → "Unknown member"
```

The bridge already calls `sock.groupFetchAllParticipating()` on open
(`discoverGroups`), and that response contains `participants`. No new
WhatsApp permission or send capability is needed. The raw JID/LID is used only
in memory; the database stores a one-way `sender_key` hash (for rename
continuity) and the display name, never the number.

---

## 2. Decisions from the design Q&A

1. **Person view:** short AI summary at the top, then the full chronological
   timeline with dates, groups and materials.
2. **Live history:** keep the automatic 30-day extraction and purge.
3. **Full history:** a manual **Import chat** action in the mobile app,
   accepting `.zip` (with media) or `.txt`.
4. **Import retention:** imported messages persist until the user deletes the
   import. They are excluded from the 30-day purge.
5. **Import surface:** mobile first; the web gets read-only people search and
   timeline parity. Web import is not required in v1.
6. **Read-only WhatsApp:** the bridge never sends, marks read, or sets
   presence. The import is a file upload, not a WhatsApp action.

### Known v1 limit to accept or override

The hosted project caps any Storage object at **50 MiB**. A WhatsApp export
with media can exceed that. v1 therefore:

- accepts `.txt` up to 50 MiB (message history, no media);
- accepts `.zip` up to 50 MiB (message history + the PDFs/DOCX/PPTX/images
  inside it);
- skips videos/audio and files over 25 MiB inside the zip;
- shows the actual limit in the picker and suggests exporting **without
  media** when the zip is larger.

If typical exports are larger, the follow-up is on-device zip extraction
(phone uploads only the chat text + allowed documents, bypassing the 50 MiB
zip cap). That is a separate, larger task and is **not** in this plan unless
requested.

---

## 3. Architecture

```
WhatsApp (read-only)
   │
   ├─ live bridge ──> raw_messages ──────────────┐
   │                  (30-day retention)          │
   │                                              ├─ SQL person functions
   └─ mobile import ─> integration_messages ──────┤   (search / timeline / profile)
        (.zip/.txt)    (retention='archive')      │
                       + documents                │
                                                  ▼
                                        Bearer API (owner-scoped)
                                                  │
                        ┌─────────────────────────┴──────────────────────┐
                        ▼                                                ▼
                 mobile People screens                         AI summary job
                 (search, dossier, import)                     (Gemini, cached)
```

- **Person key:** normalized display name:
  `lower(trim(collapse whitespace(name)))`, max 100 chars. Exports contain no
  JIDs, so the name is the only key that can join live and imported messages.
  Live also stores `sender_key = sha256(user_id | participant_jid)` to keep a
  renamed person together and to repair "Unknown member" rows.
- **Timeline:** live `raw_messages` + archive `integration_messages`
  (`retention='archive'`), deduped by `(sent_at, body hash, media name)`,
  live preferred.
- **Materials:** `documents` joined by `source_message_id` (live) or
  `source_import_message_id` (archive).
- **Summaries:** `whatsapp_person_summaries`, generated by a worker job using
  the existing `GEMINI_API_KEY` / `GEMINI_MODEL`, cached per person and
  invalidated when the message count or latest message time changes.

---

## 4. Data model

New migration:
`backend/supabase/migrations/20261203120000_whatsapp_people_archive.sql`

All statements must be idempotent (`if not exists`, `do $$` constraint
guards) because the hosted schema has drifted.

### 4.1 `raw_messages`

```sql
alter table public.raw_messages
  add column if not exists sender_key text
    constraint raw_messages_sender_key_check
    check (sender_key is null or length(sender_key) = 64),
  add column if not exists person_key text not null default '';
```

- `sender_key = sha256(user_id | participant_jid)` (hex), computed by the
  bridge. Never the raw JID.
- `person_key = public.whatsapp_person_key(sender_name)` via trigger.
- Backfill `person_key` for existing rows.
- Index: `raw_messages_user_person_sent_idx (user_id, person_key, sent_at desc)`.

### 4.2 `integration_messages`

```sql
alter table public.integration_messages
  add column if not exists person_key text not null default '',
  add column if not exists sender_key text
    constraint integration_messages_sender_key_check
    check (sender_key is null or length(sender_key) = 64),
  add column if not exists content_key text
    constraint integration_messages_content_key_check
    check (content_key is null or length(content_key) = 64),
  add column if not exists retention text not null default 'standard'
    constraint integration_messages_retention_check
    check (retention in ('standard', 'archive')),
  add column if not exists media_type text not null default 'none'
    constraint integration_messages_media_type_check
    check (media_type in ('none', 'pdf', 'pptx', 'docx', 'image')),
  add column if not exists media_name text
    constraint integration_messages_media_name_check
    check (media_name is null or length(media_name) <= 255),
  add column if not exists media_document_id uuid
    references public.documents (id) on delete set null,
  add column if not exists media_error text
    constraint integration_messages_media_error_check
    check (media_error is null or length(media_error) <= 500);
```

- Archive imports write `retention='archive'`; normal event scans keep
  `standard` and remain subject to the 30-day purge.
- `content_key = sha256(normalized_sender | sent_at | normalized_body |
  attachment_name)` for timeline de-duplication.
- Index: `integration_messages_user_person_sent_idx
  (user_id, person_key, sent_at desc)` and
  `integration_messages_user_retention_idx (user_id, retention)`.

### 4.3 `integration_runs`

```sql
alter table public.integration_runs
  add column if not exists archive_label text
    constraint integration_runs_archive_label_check
    check (archive_label is null or length(archive_label) <= 200),
  add column if not exists media_count integer not null default 0
    constraint integration_runs_media_count_check
    check (media_count >= 0);
```

- Widen `mode` to `('export', 'live', 'sync', 'archive')`. Preserve `sync`
  because the hosted project has it. The input check:
  ```sql
  (mode = 'export'  and storage_path is not null and chat_name is null)
  or (mode = 'live' and chat_name is not null and storage_path is null)
  or (mode = 'sync' and storage_path is null and chat_name is null)
  or (mode = 'archive' and storage_path is not null and chat_name is null)
  ```
- `archive_label` is the group/chat label from the file name
  (`WhatsApp Chat with 3rd SEM ISE.zip` → `3rd SEM ISE`).
- `media_count` is set by the Python archive run.

### 4.4 `documents`

```sql
alter table public.documents drop constraint if exists documents_source_check;
alter table public.documents
  add constraint documents_source_check
  check (source in ('upload', 'presentation', 'whatsapp_group', 'whatsapp_import'));

alter table public.documents
  add column if not exists source_import_message_id uuid
    references public.integration_messages (id) on delete set null,
  add column if not exists source_import_run_id uuid
    references public.integration_runs (id) on delete set null;

create index if not exists documents_source_import_message_id_idx
  on public.documents (source_import_message_id);
create index if not exists documents_source_import_run_id_idx
  on public.documents (source_import_run_id);
```

- The provenance trigger must also lock
  `source_import_message_id` / `source_import_run_id` for non-service callers.
- The existing `(user_id, file_sha256)` unique index already prevents duplicate
  files. If an archive attachment matches an existing document, link the
  existing row instead of inserting a second one.

### 4.5 `whatsapp_person_summaries`

```sql
create table if not exists public.whatsapp_person_summaries (
  user_id uuid not null references auth.users (id) on delete cascade,
  person_key text not null,
  display_name text not null,
  summary text,
  topics text[] not null default '{}',
  message_count integer not null default 0
    constraint whatsapp_person_summaries_message_count_check
    check (message_count >= 0),
  material_count integer not null default 0
    constraint whatsapp_person_summaries_material_count_check
    check (material_count >= 0),
  last_message_at timestamptz,
  model text,
  status text not null default 'pending'
    constraint whatsapp_person_summaries_status_check
    check (status in ('pending', 'ready', 'unavailable', 'failed')),
  error text,
  generated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, person_key)
);
```

- RLS: owner `select`; no client insert/update/delete. Service role writes.
- `status='unavailable'` when Gemini is not configured; the UI shows the
  stats and a clear "AI summary isn't configured" line instead of failing.

### 4.6 Normalization and SQL functions

`public.whatsapp_person_key(p_name text) returns text` — immutable, strict:
```sql
select left(
  lower(btrim(regexp_replace(coalesce(p_name, ''), '[[:space:]]+', ' ', 'g'))),
  100
);
```
The TypeScript and Python normalizers must match this exactly. Add shared test
vectors (case, multiple spaces, zero-width marks, max length).

`public.search_whatsapp_people(p_query text, p_limit integer default 30)`
- `security invoker`, `stable`, uses `auth.uid()`.
- Unions live (`raw_messages` + `monitored_groups`) and archive
  (`integration_messages` + `integration_runs` where `retention='archive'`).
- Filters `person_key <> 'unknown member'`.
- `p_query=''` returns recent people; otherwise substring match on
  `person_key` after escaping `%` and `_` in the query.
- Returns: `person_key`, `display_name`, `message_count`, `material_count`,
  `last_message_at`, `groups text[]`, `live_count`, `import_count`.
- Order by `last_message_at desc`, limit 1–50.

`public.whatsapp_person_profile(p_person_key text)`
- Same union, one person; returns the header stats and group list.

`public.whatsapp_person_timeline(p_person_key text, p_before timestamptz,
p_limit integer default 50)`
- `security invoker`, `stable`, uses `auth.uid()`.
- Live branch: `raw_messages` left join `monitored_groups` for `group_name`,
  left join `documents` on `source_message_id`.
- Archive branch: `integration_messages` join `integration_runs` for
  `archive_label`, left join `documents` on `source_import_message_id`.
- Union, then de-duplicate:
  `row_number() over (partition by sent_at, md5(body), coalesce(media_name,'')
  order by source_priority)` with live priority 0, import priority 1.
- Return `message_id`, `source`, `sender_name`, `sent_at`, `body`,
  `group_name`, `media jsonb` (document id/name/mime/size/storage path).
- Cursor `p_before = sent_at of the last returned row`; limit 1–100.

`public.whatsapp_person_summary_input(p_user_id uuid, p_person_key text,
p_limit integer default 300)`
- `security definer`, service-role only; used by the summary worker.
- Returns up to 300 recent messages: sender, sent_at, body, group_name,
  media_name, source. No RLS dependency.

Grants:
- `authenticated`: execute on the three owner-scoped functions.
- `service_role`: everything; execute on the summary-input function.
- `anon`: nothing.

### 4.7 Retention

- Live `raw_messages`: unchanged, 30 days from `created_at`, purged by the
  bridge and the integrations read path.
- Archive `integration_messages`: **not** purged automatically. The existing
  `purgeExpiredWhatsAppMessages` in `frontend/lib/data/integrations.ts` must
  add `.eq("retention", "standard")`.
- Import deletion is explicit (see §7.4).
- Documents: kept until the user deletes them in Documents; deleting an import
  does not silently delete materials that may already be referenced elsewhere.

### 4.8 Storage bucket

Migration:
`backend/supabase/migrations/20261203120100_whatsapp_exports_archive_bucket.sql`

```sql
update storage.buckets
   set file_size_limit = 52428800,
       allowed_mime_types = array[
         'text/plain',
         'application/zip',
         'application/x-zip-compressed'
       ]
 where id = 'whatsapp-exports';
```

- 50 MiB is the hosted project's global maximum. If the operator raises the
  project limit later, this bucket can be raised with it.
- The four owner-folder policies are unchanged.

---

## 5. Bridge sender-identity fix (must land before the UI)

### 5.1 Group participant directory

Files:
- `whatsapp-bridge/src/socket/readOnly.ts` — extend `GroupInfo` with
  `participants?: Array<{ id?: string; lid?: string; name?: string;
  notify?: string; verifiedName?: string }>`.
- `whatsapp-bridge/src/groups/discovery.ts` — build and return an in-memory
  directory:
  ```ts
  export type SenderDirectory = Map<string, Map<string, string>>;
  // groupJid -> (participantJid | lid) -> display name
  ```
  `discoverGroups` returns `{ count, directory }` instead of `number`.
  Keep `upsertGroups` writing only `{ jid, name }`.
- Name order per participant: `name || verifiedName || notify`, trimmed,
  max 100 chars. Index both `id` and `lid`.

### 5.2 Parser resolution

Files:
- `whatsapp-bridge/src/ingest/parse.ts`
- `whatsapp-bridge/src/ingest/ingestor.ts`

Changes:
- `parseGroupMessage(msg, directoryForGroup?)` resolves:
  `msg.pushName` → directory lookup by `msg.key.participant` (and LID) →
  `"Unknown member"`.
- Add `participantJid` to `ParsedMessage` (internal only; never persisted or
  logged).
- `MessageIngestor` holds a per-user `SenderDirectory`; `main.ts` primes it
  from `discoverGroups` in `onOpen`.
- History may arrive before `onOpen` completes: add a per-user
  `directoryReady` promise with a short timeout (15 s). `safeHandle(..., "history")`
  waits for it; live upserts proceed immediately.
- Compute `senderKey = sha256(`${userId}|${participantJid}`)` in the
  ingestor (hex). Pass `senderKey` to the store; do not persist the JID.
- If no participant JID (rare), `senderKey = null`; the name still works.
- Ensure no log line or row contains `@s.whatsapp.net`, `@lid`, or a phone
  number. Extend the existing source-scan test.

### 5.3 Database ingest repair

File:
`backend/supabase/migrations/20261203120200_ingest_sender_keys.sql`

- Add `sender_key` to the `ingest_raw_messages` payload and insert.
- Before the insert, repair existing rows:
  ```sql
  -- 1) Same sender_key: follow a renamed participant across all their
  --    messages so the person dossier stays together.
  update public.raw_messages m
     set sender_name = i.sender_name
    from incoming i
   where m.user_id = p_user_id
     and m.sender_key is not null
     and m.sender_key = i.sender_key
     and i.sender_name <> 'Unknown member'
     and m.sender_name <> i.sender_name;

  -- 2) No key yet (old rows): repair by WhatsApp message id.
  update public.raw_messages m
     set sender_name = i.sender_name,
         sender_key = i.sender_key
    from incoming i
   where m.user_id = p_user_id
     and m.group_jid = i.group_jid
     and m.whatsapp_msg_id = i.whatsapp_msg_id
     and m.sender_name = 'Unknown member'
     and i.sender_name <> 'Unknown member';
  ```
  The `person_key` trigger updates the normalized key.
- Keep `ON CONFLICT DO NOTHING` for the insert; the repairs are separate
  statements before it.
- Tests: re-sending a batch with resolved names updates old rows without
  duplicating; a later rename moves all rows with the same `sender_key`.

### 5.4 Re-link and backfill

1. Commit the existing uncommitted bridge version fix first
   (`whatsapp-bridge/src/socket/waVersion.ts`, `main.ts`, `runner.ts`,
   `factory.ts`) and the modified Bearer route, after `npm run bridge:test`
   and `npm run bridge:typecheck`.
2. Start `npm run dev` and `npm run bridge`.
3. Re-link WhatsApp with the spare number.
4. Turn on the two college groups again.
5. Confirm the history replay repairs the 256 rows (or at least future
   messages). If WhatsApp does not replay history, the import path supplies
   the names; the live rows remain "Unknown member" until then.

---

## 6. Archive import pipeline

### 6.1 Python reader and zip safety

Files:
- `whatsapp/wa_service/models.py` — extend `Message` with
  `attachment_name: str | None`, `media_type: str = "none"`.
- `whatsapp/wa_service/reader.py` — parse attachment placeholders without
  breaking existing tests:
  - `‎<attached: 00000042-Report.pdf>`
  - `00000042-Report.pdf (file attached)`
  - `IMG-20260206-WA0001.jpg (file attached)`
  - A bare filename is accepted only when the archive contains that entry.
  - Strip zero-width marks before matching.
- New `whatsapp/wa_service/archive.py`:
  - `read_archive(data: bytes) -> ArchiveChat` with `chat_text`,
    `chat_name`, `attachments: dict[str, bytes]`.
  - Detect `.zip` by the `PK\x03\x04` magic, not the filename.
  - Reject encrypted zips (`flag_bits & 0x1`).
  - Reject path traversal/absolute paths; use `PurePosixPath(name).name`.
  - Limits: 2,000 entries; 500 MiB uncompressed total; 25 MiB per file;
    25 MiB chat text; compression ratio > 100 on files > 10 MiB is rejected.
  - Read only the chat text and allowed types (PDF/DOCX/PPTX/JPEG/PNG);
    skip videos/audio/other entries without buffering them.
  - Pick the chat file: `_chat.txt` first, otherwise the largest `.txt` that
    looks like a WhatsApp export.
  - Encoding: UTF-8, UTF-16, then latin-1 fallback.
  - Return a sanitized error for missing chat, oversized archive, encrypted
    zip, or no allowed media.
- `whatsapp/wa_service/supabase_client.py` — add
  `upload_object(bucket, path, data, content_type)` using
  `POST /storage/v1/object/{bucket}/{path}` with the service key and
  `x-upsert: false`.

### 6.2 Archive run

File: `whatsapp/wa_service/sync.py`

Add `run_archive(settings, client, run)`:
1. Download the object bytes.
2. If zip: `read_archive`; parse `chat_text` with `parse_chat_text`.
   If txt: parse directly, no attachments.
3. Normalize `person_key` in Python exactly like the SQL function.
4. Build `content_key` from `sender | sent_at | body | attachment_name`.
5. Insert `integration_messages` with `retention='archive'`,
   `person_key`, `content_key`, `media_type`, `media_name`.
6. For each attachment:
   - Skip if > 25 MiB or not an allowed type; set `media_error`.
   - Compute SHA-256; look up an existing `documents` row for the user with
     the same hash. If found, link it; do not insert a duplicate.
   - Otherwise upload to `documents` at
     `{user_id}/{new_document_id}/{sanitized_name}`, then insert a
     `documents` row with:
     `source='whatsapp_import'`, `source_import_message_id`,
     `source_import_run_id`, `file_sha256`, `mime_type`, `size_bytes`,
     `storage_path`, `status='uploaded'`.
   - Update the message's `media_document_id`.
7. **Do not** run the event extractor and **do not** create candidates.
8. Mark the run `succeeded` with `message_count`, `media_count`,
   `archive_label`, `completed_at`. On failure, store sanitized copy and
   `status='failed'`.

`whatsapp/wa_service/__main__.py`:
- `if run["mode"] == "archive": result = sync.run_archive(...)`.
- Preserve `export` and `live` behavior.

`backend/worker/whatsappJobs.mjs`:
- `timeoutFor("sync", "archive")` → 10 minutes (configurable
  `WHATSAPP_ARCHIVE_TIMEOUT`, seconds).
- The existing `cleanupExportObject` deletes the uploaded zip/txt after the
  run settles. That is intentional: the parsed messages and materials are the
  archive; the raw export is not kept.

### 6.3 Tests

- `whatsapp/tests/test_archive.py`:
  - txt import (no media);
  - zip with chat + PDF + JPEG; attachment mapping;
  - missing chat; encrypted zip; path traversal; zip bomb; oversized file;
  - duplicate file hash links the existing document;
  - media-only message and caption-only message;
  - UTF-16 chat.
- `whatsapp/tests/test_sync.py`:
  - archive run writes `retention='archive'`, no candidates, no extractor;
  - `media_count` and `message_count`;
  - sanitized failure.
- `backend/worker/groupsync/test/`:
  - no changes to event extraction; add a test that `mode='archive'` never
    calls the extractor.

---

## 7. People API and import API

### 7.1 Data layer

New file: `frontend/lib/data/whatsappPeople.ts`

Exports:
- `searchPeople(userId, query, limit)` → `PersonListItem[]`
- `getPersonProfile(userId, personKey)` → `PersonProfile | null`
- `getPersonTimeline(userId, personKey, before, limit)` →
  `{ messages, nextCursor }`
- `getPersonSummary(userId, personKey)` → cached summary + `stale` flag
- `requestPersonSummary(userId, personKey)` → enqueue once, return status

Rules:
- Use the caller's Supabase client (owner RLS) for reads.
- Normalize the query with the same `whatsappPersonKey` helper as the trigger.
- Validate `personKey` (length 1–100, no control chars).
- Map rows to serializable camelCase items; never return raw Supabase errors.
- `stale` = cached `message_count`/`last_message_at` differs from the current
  profile.

New file: `frontend/lib/data/whatsappArchive.ts`

Exports:
- `reserveArchiveImport(userId, { fileName, sizeBytes, mimeType })`
- `finalizeArchiveImport(userId, runId)`
- `listArchiveImports(userId)`
- `getArchiveImport(userId, runId)`
- `deleteArchiveImport(userId, runId)`

Rules:
- Reserve creates `integration_runs` with `mode='archive'`,
  `archive_label`, `storage_path = {userId}/{runId}/import.{zip|txt}`,
  `status='queued'`.
- Validate extension/MIME and size ≤ 50 MiB before creating the row.
- Finalize verifies the real object with `storage.info`, then inserts a
  `whatsapp.sync` job with `{ runId }`. Reject empty/oversized objects and
  delete the reservation.
- Reuse the existing one-active-run and 20-per-day guard, or add a separate
  archive guard (3 active imports, 10 per day) to avoid starving event scans.
- Delete removes the run (cascade messages) and the storage object. Materials
  stay in Documents by default; the UI says so. A later "delete materials"
  option can be added.

### 7.2 Bearer routes

Add under `frontend/app/api/integrations/whatsapp-groups/`:

| Route | Method | Purpose |
| --- | --- | --- |
| `people/route.ts` | GET `?q=&limit=` | Search/recent people |
| `people/[key]/route.ts` | GET `?before=&limit=` | Profile + summary + timeline page |
| `people/[key]/summary/route.ts` | POST | Enqueue/refresh AI summary |
| `imports/route.ts` | GET / POST | List imports / reserve an archive run |
| `imports/[id]/finalize/route.ts` | POST | Verify upload + enqueue |
| `imports/[id]/route.ts` | DELETE | Delete an import |

All use `authenticateBearer`, `noStoreJson`, and the same generic error copy.
Every query is scoped by `auth.user.id`; the owner's client is used for reads.
Rate-limit summary requests per person (e.g. one job per 10 minutes) and
imports (existing guard style).

### 7.3 AI summary worker

New file: `backend/worker/groupsync/personSummary.mjs`

- Kind: `whatsapp.person_summary`, payload `{ userId, personKey, displayName }`.
- Read up to 300 recent messages with
  `whatsapp_person_summary_input(p_user_id, p_person_key, 300)` via the
  service-role client.
- Build a bounded prompt (max 40k chars):
  - system: "Summarize only these messages. Do not guess personal traits or
    private facts. Mention recurring topics, deadlines, and materials."
  - parts: dated lines `[date] sender (group): text [material: name]`.
- Use `createGeminiClient` from `backend/worker/groupsync/gemini.mjs`.
- JSON schema: `{ summary: string (max 1200 chars), topics: string[] (max 8) }`.
- Validate with Zod; upsert `whatsapp_person_summaries`:
  - `status='ready'`, `summary`, `topics`, `message_count`,
    `material_count`, `last_message_at`, `model`, `generated_at`.
  - Gemini not configured → `status='unavailable'`,
    `error="AI summaries aren't configured on this server."`
  - blocked/rate-limited → sanitized `error`, retryable status as appropriate.
- Register in `backend/worker/handlers.mjs`.
- Never log the prompt, response, message text, or person names.

### 7.4 Summary invalidation

- The summary API compares the cached row's `message_count` and
  `last_message_at` with `whatsapp_person_profile`.
- If stale, it returns the old summary plus `stale: true`; the client shows
  "Refresh summary" rather than silently calling Gemini on every open.
- The mobile screen requests a summary only when none exists or the user taps
  Refresh.

### 7.5 API tests

- Unit: query normalization, cursor encoding, media mapping, empty query,
  unknown-person 404, stale summary.
- Security/QA: user A cannot read user B's person, timeline, summary, or
  import; unauthenticated requests 401; oversized/zip-slip uploads rejected.
- Worker: fake Gemini success, not configured, empty person, rate limit,
  no prompt logging.

---

## 8. Mobile UI

### 8.1 Feature module

New folder: `mobile-app/src/features/whatsappPeople/`

- `types.ts` — `PersonListItem`, `PersonProfile`, `PersonSummary`,
  `TimelineMessage`, `TimelineMedia`, `ArchiveImport`, parse functions.
- `api.ts` — Bearer client for the routes in §7.2, reusing
  `WhatsAppApiError` / `mapFailure` from `whatsappGroups/api.ts`.
- `client.ts` — wires `EXPO_PUBLIC_API_BASE_URL` and the Supabase session
  token; reuse the existing `isApiConfigured` pattern.
- `usePeople.ts` — 250 ms debounce, abort stale searches, recent list when
  the query is empty, pull-to-refresh.
- `usePerson.ts` — first page, older-page cursor, summary state/polling.
- `useImports.ts` — list, upload, finalize, poll while queued/running, delete.
- Components:
  - `PersonSearch.tsx` (input + clear button, accessible labels)
  - `PersonRow.tsx` (name, message/material counts, groups, last activity)
  - `SummaryCard.tsx` (AI label, summary, topics, generated time, refresh)
  - `TimelineMessage.tsx` (date, group badge, body, material rows)
  - `MaterialRow.tsx` (name/type/size; opens via `openMaterialFile`)
  - `ImportChatCard.tsx` (picker, selected file, size limit, progress,
    status, delete)
  - `PeopleEmptyState.tsx`

### 8.2 Screens

- `mobile-app/src/app/whatsapp-people.tsx`
  - `Screen` + `PageHeading` "People".
  - Search input; list; recent people when empty.
  - "Import a chat" card at the top or bottom.
  - Empty state: "Link WhatsApp or import a chat to see people."
  - Error state with Try again.
- `mobile-app/src/app/whatsapp-person/[key].tsx`
  - Back to People.
  - Header: name, groups, `N messages · M materials · date range`.
  - Summary card (or "Generate summary" button).
  - Timeline list with date separators; infinite scroll for older messages.
  - Each message: time, group badge, body, material chips.
  - A note: "Live capture keeps 30 days; imported chats stay until you
    delete them."
- `mobile-app/src/app/whatsapp-groups.tsx`
  - Add a "People" card/button (visible when configured) and an
    "Import chat" entry. Keep the existing link/review/groups flow intact.
- `mobile-app/src/app/_layout.tsx`
  - Add `<Stack.Screen name="whatsapp-people" />` and
    `<Stack.Screen name="whatsapp-person/[key]" />` inside
    `Stack.Protected guard={status === "signed_in"}`.

### 8.3 Import upload

- Use `expo-document-picker` with
  `type: ["application/zip", "application/x-zip-compressed", "text/plain"]`.
- Validate extension and size locally; show the 50 MiB limit.
- Reserve via the Bearer API, then upload directly to the
  `whatsapp-exports` bucket using `expo-file-system` `createUploadTask`
  (`BINARY_CONTENT`) with:
  - URL: `${EXPO_PUBLIC_SUPABASE_URL}/storage/v1/object/whatsapp-exports/${path}`
  - headers: `Authorization: Bearer <session token>`, `apikey: <anon key>`,
    `x-upsert: false`, `Content-Type`.
  - real progress via the task's progress callback.
- Finalize; poll `GET /imports` every 3 s while queued/running.
- On success: "Imported N messages and M materials" + "View people".
- On failure: sanitized error, Retry/Delete.

### 8.4 Motion and design

- Reuse `MotionEnter` for the search card, list rows, summary, and timeline
  items; preserve reduced-motion behavior.
- No new animation system. Use existing tokens/components (`Screen`,
  `PageHeading`, `Card`, `Surface`, `Notice`, `AppButton`, `StatusPill`,
  `AppText`, `Input`).
- Typography: person names use `headlineMd`; message bodies `bodyMd`; dates
  and counts `mono`/`caps`.

### 8.5 Mobile tests

- `mobile-app/src/features/whatsappPeople/__tests__/api.test.ts` — parsing,
  errors, cursor.
- `.../peopleValues.test.ts` — normalization matches the SQL test vectors,
  counts/date labels, empty states.
- `.../importValues.test.ts` — extension/size validation, sanitized labels.
- Component tests for `PersonRow`, `SummaryCard`, `TimelineMessage`,
  `ImportChatCard`.
- `npm run mobile:typecheck`, `npm run mobile:lint`, `npm run mobile:test`.

---

## 9. Web parity (read-only)

### 9.1 Components

- `frontend/app/(app)/integrations/_components/WhatsAppPeopleCard.tsx`
  - A search input and a compact person list; links to the person page.
  - Visible on the WhatsApp groups card next to the existing live panel.
- `frontend/app/(app)/integrations/whatsapp-people/page.tsx`
  - Server component: reads `searchParams.q` and renders the search + list.
- `frontend/app/(app)/integrations/whatsapp-people/[key]/page.tsx`
  - Server component: profile, summary, timeline (first page); a client
    "load older" component for pagination.
- Reuse `whatsappPeople.ts`; no new API calls from the browser.
- Keep the import action mobile-only; the web can show imported chats and
  delete them if the data layer is already there, but that is optional.

### 9.2 Tests

- Playwright QA with the seeded `qa.unipilot@unipilot.test` fixture:
  - seeded live + archive messages, search, timeline, summary unavailable
    state, owner isolation;
  - browser console has no errors; network responses are 200/401 as expected.
- Screenshots go to `frontend/screenshots/` only.

---

## 10. Task list (TDD, small commits)

### Phase 0 — Commit the existing bridge fix

**Task 0.1 — Commit the WhatsApp version fix and route change**
- Files: `whatsapp-bridge/src/socket/waVersion.ts`,
  `whatsapp-bridge/src/main.ts`, `whatsapp-bridge/src/session/runner.ts`,
  `whatsapp-bridge/src/socket/factory.ts`,
  `frontend/app/api/integrations/whatsapp-groups/route.ts`.
- Steps:
  1. `npm run bridge:typecheck`
  2. `npm run bridge:test` (expected 117+ passing)
  3. `npm run typecheck`
  4. Review the diff for secrets/JIDs.
  5. Commit: `fix(whatsapp): resolve live web version and keep mobile snapshot route`.
- Do not commit `docs/unipilot-presentation.html` (unrelated).

### Phase 1 — Database

**Task 1.1 — People/archive schema migration**
- Create `backend/supabase/migrations/20261203120000_whatsapp_people_archive.sql`.
- Include §4.1–4.6: columns, constraints, triggers, backfill, indexes, RLS,
  functions, grants.
- Add SQL tests or QA assertions for:
  - `whatsapp_person_key` vectors;
  - existing rows backfilled;
  - owner cannot read another user's person/timeline;
  - unknown member excluded from search;
  - archive messages survive the standard purge.
- Run `npm run db:reset`, `npm run db:lint`.
- Commit: `feat(db): add WhatsApp people archive and person search functions`.

**Task 1.2 — Storage bucket for zip archives**
- Create `backend/supabase/migrations/20261203120100_whatsapp_exports_archive_bucket.sql`.
- Update `file_size_limit=52428800` and allowed MIME types.
- Run `npm run db:reset`, `npm run db:lint`.
- Commit: `feat(db): allow 50 MiB zip imports in whatsapp-exports`.

**Task 1.3 — Ingest sender keys and repair**
- Create `backend/supabase/migrations/20261203120200_ingest_sender_keys.sql`.
- Update `ingest_raw_messages` with `sender_key`, rename repair, and unknown
  name repair; keep conflict behavior.
- Test with a SQL/QA fixture: insert unknown row, re-ingest with a name,
  assert it updates and does not duplicate.
- Run `npm run db:reset`, `npm run db:lint`.
- Commit: `feat(db): repair WhatsApp sender names from re-sync`.

**Task 1.4 — Regenerate types and docs**
- `npm run db:types`; verify `backend/supabase/database.types.ts` and
  `frontend/lib/supabase/database.types.ts` (if separate) include the new
  columns/tables/functions.
- Update `backend/DATABASE.md` and `backend/supabase/MIGRATIONS.md` with
  tables, retention, RLS, functions, and the 50 MiB limit.
- Run `npm run db:check-types`.
- Commit: `docs(db): document WhatsApp people archive and retention`.

### Phase 2 — Bridge sender identity

**Task 2.1 — Participant directory types and discovery**
- Update `whatsapp-bridge/src/socket/readOnly.ts` and
  `whatsapp-bridge/src/groups/discovery.ts`.
- Add `test/discovery.test.ts` cases:
  - participant `name`/`verifiedName`/`notify` precedence;
  - `id` and `lid` both indexed;
  - no JID in the store upsert payload;
  - empty names skipped.
- Run `npm run bridge:test`.
- Commit: `feat(bridge): build in-memory group participant directory`.

**Task 2.2 — Resolve sender names and keys**
- Update `whatsapp-bridge/src/ingest/parse.ts`,
  `whatsapp-bridge/src/ingest/ingestor.ts`,
  `whatsapp-bridge/src/store/types.ts`,
  `whatsapp-bridge/src/store/supabaseStore.ts`,
  `whatsapp-bridge/src/main.ts`.
- Add `senderKey` to `IngestRow`; pass it to the RPC.
- History waits for the directory (15 s timeout) but never blocks live
  forever.
- Add `test/parse.test.ts` and `test/ingestor.test.ts` cases:
  - pushName wins;
  - metadata fallback;
  - unknown fallback;
  - stable senderKey across two messages;
  - no raw JID in rows/logs.
- Run `npm run bridge:typecheck`, `npm run bridge:test`.
- Commit: `feat(bridge): resolve sender names from group metadata`.

### Phase 3 — Archive import backend

**Task 3.1 — Attachment-aware reader and zip parser**
- Update `whatsapp/wa_service/models.py` and
  `whatsapp/wa_service/reader.py`.
- Add `whatsapp/wa_service/archive.py`.
- Add `whatsapp/tests/test_archive.py` and extend `test_reader.py`.
- Run `npm run test:whatsapp`.
- Commit: `feat(whatsapp): parse WhatsApp zip exports safely`.

**Task 3.2 — Archive run persistence**
- Update `whatsapp/wa_service/sync.py` and
  `whatsapp/wa_service/__main__.py`; add `upload_object` to
  `whatsapp/wa_service/supabase_client.py`.
- Add `test_sync.py` archive cases; verify no extractor/candidates.
- Run `npm run test:whatsapp`.
- Commit: `feat(whatsapp): persist archive imports with materials`.

**Task 3.3 — Worker dispatch and timeout**
- Update `backend/worker/whatsappJobs.mjs` for `mode='archive'` timeout.
- Add `backend/worker/groupsync/test/` coverage that archive never calls
  `whatsapp.extract`.
- Run `npm run test:groupsync`.
- Commit: `feat(worker): run archive imports without event extraction`.

**Task 3.4 — Import data layer and Bearer routes**
- Add `frontend/lib/data/whatsappArchive.ts`.
- Add `frontend/app/api/integrations/whatsapp-groups/imports/route.ts`,
  `[id]/finalize/route.ts`, `[id]/route.ts`.
- Add route tests/fixtures for reserve/finalize/delete, size/MIME rejection,
  owner scoping, and the run guard.
- Run `npm run typecheck`, `npm run lint`, targeted Playwright.
- Commit: `feat(api): add mobile WhatsApp archive imports`.

### Phase 4 — People API and summaries

**Task 4.1 — People data layer**
- Add `frontend/lib/data/whatsappPeople.ts` with the functions in §7.1.
- Add pure helper `frontend/lib/data/whatsappPeopleValues.ts` for
  normalization/labels if useful.
- Unit tests for normalization, cursor, empty query, unknown person.
- Commit: `feat(api): add WhatsApp people search and timeline data layer`.

**Task 4.2 — Bearer people routes**
- Add `people/route.ts`, `people/[key]/route.ts`,
  `people/[key]/summary/route.ts`.
- Use `authenticateBearer`; validate key/query; generic errors.
- Tests: 401, 404, owner isolation, pagination, stale summary.
- Commit: `feat(api): expose WhatsApp people endpoints for mobile`.

**Task 4.3 — AI summary worker**
- Add `backend/worker/groupsync/personSummary.mjs`; register in
  `handlers.mjs`.
- Add Zod schema and prompt in `prompts.mjs`/`schemas.mjs`.
- Tests with fake Gemini: success, not configured, empty, rate limit,
  stale cache; assert no prompt/response logging.
- Run `npm run test:groupsync`.
- Commit: `feat(worker): generate cached WhatsApp person summaries`.

### Phase 5 — Mobile UI

**Task 5.1 — Feature types and API client**
- Add `mobile-app/src/features/whatsappPeople/types.ts`,
  `api.ts`, `client.ts`, `usePeople.ts`, `usePerson.ts`, `useImports.ts`.
- Reuse the `whatsappGroups/api.ts` error mapping.
- Add `api.test.ts` and `peopleValues.test.ts`.
- Run `npm run mobile:typecheck`, `npm run mobile:test`.
- Commit: `feat(mobile): add WhatsApp people API client`.

**Task 5.2 — People list screen**
- Add `mobile-app/src/app/whatsapp-people.tsx` and components
  `PersonSearch`, `PersonRow`, `PeopleEmptyState`.
- Add the entry on `whatsapp-groups.tsx`.
- Register the route in `_layout.tsx`.
- Add component tests.
- Run `npm run mobile:typecheck`, `npm run mobile:lint`,
  `npm run mobile:test`.
- Commit: `feat(mobile): add searchable WhatsApp people list`.

**Task 5.3 — Person dossier**
- Add `mobile-app/src/app/whatsapp-person/[key].tsx` and components
  `SummaryCard`, `TimelineMessage`, `MaterialRow`.
- Add pagination and `openMaterialFile` integration.
- Register the route in `_layout.tsx`.
- Add component tests.
- Run `npm run mobile:typecheck`, `npm run mobile:lint`,
  `npm run mobile:test`.
- Commit: `feat(mobile): add WhatsApp person timeline and AI summary`.

**Task 5.4 — Import chat UI**
- Add `ImportChatCard.tsx` and `useImports.ts`.
- Picker, local validation, direct upload with progress, finalize, poll,
  delete confirmation, imported-chat list.
- Add validation tests.
- Run `npm run mobile:typecheck`, `npm run mobile:lint`,
  `npm run mobile:test`.
- Commit: `feat(mobile): import WhatsApp chat exports with media`.

### Phase 6 — Web parity

**Task 6.1 — Web people card and pages**
- Add `WhatsAppPeopleCard.tsx`,
  `frontend/app/(app)/integrations/whatsapp-people/page.tsx`,
  `.../[key]/page.tsx`, and a client "load older" component.
- Reuse `whatsappPeople.ts`; no browser-side service key.
- Add to the integrations card/page.
- Run `npm run typecheck`, `npm run lint`, `npm run build`.
- Commit: `feat(web): add WhatsApp people search and timeline`.

**Task 6.2 — Browser QA**
- Start the local stack and dev server.
- Use the Playwright MCP browser per `opencode.json`:
  - `/integrations` → search a seeded person; open the dossier;
  - summary unavailable/ready states;
  - responsive 375/768/1280; console errors; network summary;
  - screenshots in `frontend/screenshots/`.
- Commit fixes only; no secrets in screenshots.

### Phase 7 — Verification and rollout

**Task 7.1 — Full automated matrix**
- `npm run db:reset`
- `npm run db:lint`
- `npm run db:check-types`
- `npm run typecheck`
- `npm run lint`
- `npm run test` (frontend Playwright, local stack)
- `npm run test:whatsapp`
- `npm run test:groupsync`
- `npm run bridge:typecheck`
- `npm run bridge:test`
- `npm run mobile:typecheck`
- `npm run mobile:lint`
- `npm run mobile:test`
- Fix failures before proceeding.

**Task 7.2 — Live WhatsApp verification**
- Ensure the phone and host are on the same LAN and the API base
  (`10.219.63.112` or a rebuilt equivalent) is reachable.
- `npm run dev` and `npm run bridge`.
- Re-link WhatsApp with the spare number (not a personal number).
- Turn on the two college groups.
- Verify:
  - `select sender_name, count(*) from raw_messages group by 1;` shows real
    names, not only "Unknown member";
  - new live messages appear in the person dossier;
  - an imported `.txt` and a `.zip` (with a PDF/JPEG) both complete;
  - person search, timeline, material open, summary generation, stale
    refresh, and import delete all work.
- If history does not replay, import the chat to repair the names and note
  it in the release copy.

**Task 7.3 — Docs and release notes**
- Update `whatsapp/README.md`:
  - archive import, zip limits, no event extraction, cleanup;
- `whatsapp-bridge/README.md`:
  - participant directory, re-link/repair, no JID persistence;
- `backend/DATABASE.md` / `MIGRATIONS.md`;
- `frontend/AGENTS.md`? No (not needed);
- Add a short `docs/` feature note if desired.
- Commit: `docs: document WhatsApp people archive and import limits`.

---

## 11. Risks and open questions (confirm before implementation)

1. **50 MiB zip cap.** Is a typical export for these groups under 50 MiB?
   If not, v1 will accept `.txt` for the full text and `.zip` only for
   smaller media exports. The alternative is on-device zip extraction, which
   is a larger mobile task; say so now if you want it in scope.
2. **Re-link.** The session is disconnected and the 256 existing rows are all
   "Unknown member". We need the spare number and permission to re-link and
   turn the two groups on. Without a history replay, the import path is the
   only way to populate names for old messages.
3. **Gemini on the worker host.** The summary job reuses
   `GEMINI_API_KEY`/`GEMINI_MODEL`. Confirm they are present on the machine
   running `npm run worker`; otherwise the summary will honestly show
   "unavailable".
4. **Import deletion semantics.** The plan keeps materials in Documents when
   an import is deleted (safe default). If you want "delete import = delete
   its materials too", say so; the API will need the additional cleanup.
5. **Web import.** The web gets read-only people search/timeline; importing
   stays mobile-only. Confirm that is acceptable for v1.

---

## 12. Definition of done

- A live or imported message always has a normalized person key; "Unknown
  member" rows are excluded from the people list and repairable by re-sync.
- The mobile app lists people from the two college groups, searches by name,
  and opens a dossier with summary + every stored message + materials.
- `.txt` and `.zip` imports work from the mobile app; `.zip` materials are
  downloadable; imports persist until deleted and are excluded from the
  30-day purge.
- The AI summary is cached, honest when unconfigured, and never logs message
  content.
- Owner isolation holds at the database and API layers; no raw phone numbers,
  JIDs, or LIDs are persisted or logged.
- All automated suites pass; live verification is recorded; the web people
  page passes browser QA.
