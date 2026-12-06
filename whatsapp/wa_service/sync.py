"""Run orchestration: read → parse → extract → persist (spec §8).

Automatic review mode (`integration_runs.review_mode = 'automatic'`) settles
every pending candidate whose fingerprint the run detects: rows this run
created and earlier pending rows from previous runs that the scan re-detects.
Only that pending set gets event rows, so a re-detected fingerprint whose
candidate already reached a terminal status (confirmed or rejected) is never
re-inserted or re-queued. Pending candidates whose fingerprints are not in the
run's detected set (e.g. another chat) stay pending. Manual/no-mode runs keep
every candidate pending.

M1 accepted mixed state (review round 1): the event insert deliberately
precedes the guarded candidate settle, so a candidate rejected mid-run can
leave an orphan event behind; a later insert with the same fingerprint reuses
it through `source_ref`. The settle filters on `status = pending`, so a
terminal rejection is never overwritten and never enqueues a `whatsapp.push`.
"""
import hashlib
import re
from datetime import datetime, timedelta
from pathlib import Path
from uuid import uuid4

import dateparser

from . import extractor, fingerprint
from .archive import ArchiveAttachment, ArchiveChat, ArchiveError, read_archive
from .config import Settings
from .reader import filter_ignored, infer_date_order, parse_chat_text
from .supabase_client import ServiceError
from .timezones import to_utc_rfc3339

# Archive imports are not the 30-day event-scan flow: a full chat may be much
# larger than the 5,000-message scan cap, so it gets its own higher bound.
ARCHIVE_MESSAGE_CAP = 50_000
ARCHIVE_BATCH_SIZE = 500
ARCHIVE_BUCKET = "whatsapp-exports"
DOCUMENTS_BUCKET = "documents"


def _archive_part_path(path: str, part: int) -> str:
    return f"{path}.part{part:03d}"


def download_archive_bytes(client, run: dict) -> bytes:
    """Join a chunked upload back into one export; legacy runs have one object."""
    path = run["storage_path"]
    part_count = int(run.get("part_count") or 0)
    if part_count <= 0:
        return client.download_object(ARCHIVE_BUCKET, path)
    return b"".join(
        client.download_object(ARCHIVE_BUCKET, _archive_part_path(path, part))
        for part in range(1, part_count + 1)
    )


def download_export(settings: Settings, client, run: dict) -> str:
    data = client.download_object("whatsapp-exports", run["storage_path"])
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return data.decode("utf-16")


def _profile_timezone(client, user_id: str, fallback: str) -> str:
    profile = client.select_one("profiles", {"id": f"eq.{user_id}", "select": "timezone"})
    tz = (profile or {}).get("timezone") or fallback
    return tz if isinstance(tz, str) and tz else fallback


def _message_time(message, now: datetime, date_order: str = "DMY") -> datetime:
    parsed = dateparser.parse(
        f"{message.date_str} {message.time_str}",
        settings={"DATE_ORDER": date_order},
    )
    return parsed or now


def mark_run_failed(client, run_id: str, message: str, retryable: bool) -> None:
    client.patch("integration_runs", {"id": f"eq.{run_id}"}, {
        "status": "failed",
        "error": message,
        "completed_at": datetime.now().isoformat(),
    })


def run_export(settings: Settings, client, run: dict) -> dict:
    try:
        chat = download_export(settings, client, run)
        return _run(settings, client, run, chat)
    except ServiceError as error:
        mark_run_failed(client, run["id"], error.message, error.retryable)
        raise


def run_live(settings: Settings, client, run: dict, messages) -> dict:
    # live.py collects Message objects, then shares the exact persistence path.
    try:
        return _run(settings, client, run, None, messages=messages)
    except ServiceError as error:
        mark_run_failed(client, run["id"], error.message, error.retryable)
        raise


def _person_key(name: str) -> str:
    """The SQL whatsapp_person_key contract in Python."""
    return " ".join((name or "").split()).lower()[:100]


def _content_key(sender: str, sent_at: str, body: str, attachment: str | None) -> str:
    parts = [
        _person_key(sender),
        sent_at,
        (body or "").strip(),
        (attachment or "").strip(),
    ]
    return hashlib.sha256("|".join(parts).encode("utf-8")).hexdigest()


def _decode_export(data: bytes) -> str:
    for encoding in ("utf-8", "utf-16"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    return data.decode("latin-1")


def _archive_label(run: dict, archive: ArchiveChat | None) -> str:
    label = (run.get("archive_label") or "").strip()
    if not label and archive is not None and archive.chat_name:
        label = archive.chat_name
    prefix = "whatsapp chat with "
    if label.lower().startswith(prefix):
        label = label[len(prefix):]
    return label[:200].strip() or "Imported chat"


def _safe_file_name(name: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "-", Path(name).name).strip(".-")
    return (cleaned or "file")[:120]


def _find_attachment(
    archive: ArchiveChat | None,
    name: str | None,
) -> ArchiveAttachment | None:
    if archive is None or not name:
        return None
    return archive.attachments.get(name) or archive.attachments.get(Path(name).name)


def _store_attachment(
    client,
    run: dict,
    message_id: str,
    attachment: ArchiveAttachment,
) -> tuple[str, bool]:
    """Return (document id, was newly stored)."""
    digest = hashlib.sha256(attachment.data).hexdigest()
    existing = client.select_one("documents", {
        "user_id": f"eq.{run['user_id']}",
        "file_sha256": f"eq.{digest}",
        "select": "id",
    })
    if existing:
        return existing["id"], False

    document_id = str(uuid4())
    storage_path = (
        f"{run['user_id']}/{document_id}/{_safe_file_name(attachment.name)}"
    )
    client.upload_object(
        DOCUMENTS_BUCKET,
        storage_path,
        attachment.data,
        attachment.mime_type,
    )
    try:
        client.insert("documents", [{
            "id": document_id,
            "user_id": run["user_id"],
            "name": attachment.name[:255],
            "storage_path": storage_path,
            "mime_type": attachment.mime_type,
            "size_bytes": len(attachment.data),
            "status": "uploaded",
            "source": "whatsapp_import",
            "source_import_message_id": message_id,
            "source_import_run_id": run["id"],
            "file_sha256": digest,
        }], prefer="return=minimal")
    except ServiceError:
        # A concurrent writer may have won the (user_id, file_sha256) race.
        existing = client.select_one("documents", {
            "user_id": f"eq.{run['user_id']}",
            "file_sha256": f"eq.{digest}",
            "select": "id",
        })
        if existing:
            client.remove_object(DOCUMENTS_BUCKET, storage_path)
            return existing["id"], False
        client.remove_object(DOCUMENTS_BUCKET, storage_path)
        raise
    return document_id, True


def run_archive(settings: Settings, client, run: dict) -> dict:
    """Parse a .zip or .txt export into archive messages + materials.

    Archive runs do not extract events or enqueue candidates. The zip/text is
    the input; the parsed messages and attachments are the archive.
    """
    try:
        data = download_archive_bytes(client, run)
        if not data:
            raise ServiceError("The export object is empty.", retryable=False)

        archive: ArchiveChat | None = None
        is_zip = data[:4] == b"PK\x03\x04" or str(
            run.get("storage_path", "")
        ).lower().endswith(".zip")
        if is_zip:
            archive = read_archive(data)
            messages = parse_chat_text(
                archive.chat_text,
                known_names=set(archive.attachments),
            )
        else:
            messages = parse_chat_text(_decode_export(data))

        return _persist_archive(settings, client, run, messages, archive)
    except ArchiveError as error:
        mark_run_failed(client, run["id"], error.message, retryable=False)
        raise ServiceError(error.message, retryable=False) from error
    except ServiceError as error:
        mark_run_failed(client, run["id"], error.message, error.retryable)
        raise


def _persist_archive(
    settings: Settings,
    client,
    run: dict,
    messages,
    archive: ArchiveChat | None,
) -> dict:
    capped = len(messages) > ARCHIVE_MESSAGE_CAP
    messages = messages[:ARCHIVE_MESSAGE_CAP]

    tz = _profile_timezone(client, run["user_id"], settings.default_timezone)
    now = datetime.now()
    connection = client.select_one("integration_connections", {
        "user_id": f"eq.{run['user_id']}",
        "provider": "eq.whatsapp",
        "select": "date_order",
    }) or {}
    date_order = connection.get("date_order")
    if date_order not in ("DMY", "MDY"):
        date_order = "DMY"
    envelope_order = infer_date_order(messages) or date_order

    # Make a retry safe: the same run may have partially written last time.
    client.delete("integration_messages", {"run_id": f"eq.{run['id']}"})

    rows = []
    for index, message in enumerate(messages):
        sent_at = _message_time(message, now, envelope_order)
        sent_iso = to_utc_rfc3339(sent_at, tz)
        rows.append({
            "run_id": run["id"],
            "user_id": run["user_id"],
            "position": index,
            "sender": message.sender,
            "sent_at": sent_iso,
            "body": message.text,
            "retention": "archive",
            "person_key": _person_key(message.sender),
            "content_key": _content_key(
                message.sender, sent_iso, message.text, message.attachment_name
            ),
            "media_type": message.media_type,
            "media_name": message.attachment_name,
            "media_error": None,
        })

    id_by_position: dict[int, str] = {}
    for start in range(0, len(rows), ARCHIVE_BATCH_SIZE):
        batch = rows[start:start + ARCHIVE_BATCH_SIZE]
        inserted = client.insert(
            "integration_messages",
            batch,
            prefer="return=representation",
        )
        for row in inserted or []:
            if "id" in row and "position" in row:
                id_by_position[row["position"]] = row["id"]

    # A minimal/empty insert response is possible; fill the gaps in bounded
    # reads. Attachments are usually far fewer than the message cap.
    if len(id_by_position) < len(rows):
        for start in range(0, len(rows), 1_000):
            fetched = client.select("integration_messages", {
                "run_id": f"eq.{run['id']}",
                "position": f"gte.{start}",
                "order": "position.asc",
                "limit": 1_000,
                "select": "id,position",
            })
            for row in fetched or []:
                id_by_position[row["position"]] = row["id"]

    media_count = 0
    for index, message in enumerate(messages):
        if not message.attachment_name:
            continue
        message_id = id_by_position.get(index)
        if not message_id:
            continue

        attachment = _find_attachment(archive, message.attachment_name)
        if attachment is None:
            client.patch(
                "integration_messages",
                {"id": f"eq.{message_id}"},
                {"media_error": "The attached file wasn't in the export."},
            )
            continue

        try:
            document_id, _stored = _store_attachment(
                client, run, message_id, attachment
            )
        except ServiceError:
            client.patch(
                "integration_messages",
                {"id": f"eq.{message_id}"},
                {"media_error": "The attached file couldn't be saved."},
            )
            continue

        client.patch(
            "integration_messages",
            {"id": f"eq.{message_id}"},
            {
                "media_document_id": document_id,
                "media_name": attachment.name[:255],
                "media_type": attachment.media_type,
                "media_error": None,
            },
        )
        media_count += 1

    client.patch("integration_runs", {"id": f"eq.{run['id']}"}, {
        "status": "succeeded",
        "message_count": len(messages),
        "media_count": media_count,
        "archive_label": _archive_label(run, archive),
        "error": (
            "Input capped at the archive message limit; later messages were not imported."
            if capped else None
        ),
        "completed_at": datetime.now().isoformat(),
    })
    return {
        "messages": len(messages),
        "media": media_count,
        "capped": capped,
        "skipped": archive.skipped if archive is not None else 0,
    }


_SELECT_BATCH = 100


def _auto_confirm(settings, client, run, candidate_rows):
    """Automatic review mode: settle every pending candidate the run detects.

    Mirrors the TS confirm mapping (`confirmCandidate` in
    frontend/lib/data/integrations.ts): the event upsert is deduped on
    `(user_id, source, source_ref)`, falls back to the existing row when the
    insert is ignored, and the candidate then settles `confirmed` with that id.

    Scope: every pending candidate for the user whose fingerprint is in this
    run's detected set, whether this run created it or an earlier run left it
    pending. A re-scan whose candidates insert is ignored end to end still
    confirms the earlier pending rows it re-detects; the events insert covers
    exactly that pending set, so a fingerprint whose candidate already reached
    a terminal status (confirmed or rejected) is neither re-inserted nor
    re-queued. Pending candidates from other chats (fingerprints outside the
    detected set) stay pending.

    The settle is guarded on `status = pending`, so a candidate rejected while
    the run was in flight stays rejected and is not queued for Google push (the
    event insert itself is not undone: see the module docstring's M1 note).
    """
    detected_refs = list(dict.fromkeys(row["fingerprint"] for row in candidate_rows))
    if not detected_refs:
        return

    # PostgREST caps `in.()` lists; read the pending candidates in batches.
    pending = []
    for start in range(0, len(detected_refs), _SELECT_BATCH):
        batch = detected_refs[start:start + _SELECT_BATCH]
        pending.extend(client.select("integration_candidates", {
            "user_id": f"eq.{run['user_id']}",
            "status": "eq.pending",
            "fingerprint": f"in.({','.join(batch)})",
            "select": "id,fingerprint",
        }))
    if not pending:
        return

    pending_refs = {row["fingerprint"] for row in pending}
    sources_by_ref = {}
    for source in candidate_rows:
        if source["fingerprint"] in pending_refs:
            sources_by_ref.setdefault(source["fingerprint"], source)
    event_rows = [
        {
            "user_id": run["user_id"],
            "title": source["title"],
            "description": (
                f"From WhatsApp ({source['message_sender']}):\n\n{source['message_text']}"
            ),
            "start_at": source["start_at"],
            "end_at": source["end_at"],
            "all_day": source["all_day"],
            "source": "whatsapp",
            "source_ref": source["fingerprint"],
        }
        for source in sources_by_ref.values()
    ]
    inserted_events = client.insert(
        "events", event_rows,
        prefer="resolution=ignore-duplicates,return=representation",
        params={"on_conflict": "user_id,source,source_ref"},
    )
    event_id_by_ref = {
        row["source_ref"]: row["id"]
        for row in inserted_events
        if row.get("source_ref") and row.get("id")
    }
    ignored_refs = [
        row["source_ref"] for row in event_rows
        if row["source_ref"] not in event_id_by_ref
    ]
    # PostgREST caps `in.()` lists; fetch the pre-existing ids in batches.
    for start in range(0, len(ignored_refs), _SELECT_BATCH):
        batch = ignored_refs[start:start + _SELECT_BATCH]
        existing = client.select("events", {
            "user_id": f"eq.{run['user_id']}",
            "source": "eq.whatsapp",
            "source_ref": f"in.({','.join(batch)})",
            "select": "id,source_ref",
        })
        for row in existing:
            event_id_by_ref.setdefault(row["source_ref"], row["id"])

    confirmed_ids = []
    for pending_row in pending:
        event_id = event_id_by_ref.get(pending_row["fingerprint"])
        if not event_id:
            continue
        settled = client.patch(
            "integration_candidates",
            {
                "id": f"eq.{pending_row['id']}",
                "user_id": f"eq.{run['user_id']}",
                "status": "eq.pending",
            },
            {"status": "confirmed", "event_id": event_id},
            prefer="return=representation",
        )
        if settled:
            confirmed_ids.append(pending_row["id"])
    if not confirmed_ids:
        return

    connection = client.select_one("integration_connections", {
        "user_id": f"eq.{run['user_id']}",
        "provider": "eq.google",
        "select": "status",
    })
    if (connection or {}).get("status") != "connected":
        return
    if not (settings.google_client_id and settings.google_client_secret):
        return
    for candidate_id in confirmed_ids:
        client.insert(
            "jobs",
            [{
                "kind": "whatsapp.push",
                "payload": {"candidateId": candidate_id},
                "user_id": run["user_id"],
            }],
            prefer="return=minimal",
        )


def _run(settings, client, run, chat, messages=None):
    review_mode = run.get("review_mode") or "manual"
    if messages is None:
        messages = filter_ignored(parse_chat_text(chat), settings.ignore_senders)
    capped = len(messages) > settings.message_cap
    messages = messages[: settings.message_cap]

    tz = _profile_timezone(client, run["user_id"], settings.default_timezone)
    now = datetime.now()
    connection = client.select_one("integration_connections", {
        "user_id": f"eq.{run['user_id']}",
        "provider": "eq.whatsapp",
        "select": "date_order,detect_relative_dates",
    }) or {}
    date_order = connection.get("date_order")
    if date_order not in ("DMY", "MDY"):
        date_order = "DMY"
    envelope_order = infer_date_order(messages) or date_order
    events = extractor.extract_events(
        messages,
        now=now,
        date_order=date_order,
        envelope_date_order=envelope_order,
        relative_dates=bool(connection.get("detect_relative_dates")),
        default_duration_minutes=settings.default_event_duration_minutes,
        max_events=settings.candidate_cap,
    )

    message_rows = [
        {
            "run_id": run["id"],
            "user_id": run["user_id"],
            "position": index,
            "sender": message.sender,
            "sent_at": to_utc_rfc3339(_message_time(message, now, envelope_order), tz),
            "body": message.text,
        }
        for index, message in enumerate(messages)
    ]
    client.insert("integration_messages", message_rows, prefer="return=minimal")
    # Ids are read back by position instead of trusting a heavy insert response.
    inserted_messages = client.select(
        "integration_messages",
        {"run_id": f"eq.{run['id']}", "select": "id,position"},
    )
    message_id_by_position = {row["position"]: row["id"] for row in inserted_messages}

    candidate_rows = []
    for event in events:
        position = next(
            (i for i, message in enumerate(messages) if message is event.message),
            None,
        )
        end = event.end
        if event.all_day and end is None:
            # Spec §8: all-day instants are the half-open local-midnight pair.
            end = event.start + timedelta(days=1)
        candidate_rows.append({
            "user_id": run["user_id"],
            "run_id": run["id"],
            "fingerprint": fingerprint.event_fingerprint(
                event.start, event.end, event.message.sender, event.message.text
            ),
            "title": event.title,
            "start_at": to_utc_rfc3339(event.start, tz),
            "end_at": to_utc_rfc3339(end, tz) if end else None,
            "all_day": event.all_day,
            "message_id": message_id_by_position.get(position),
            "message_sender": event.message.sender,
            "message_text": event.message.text,
        })
    created = client.insert(
        "integration_candidates", candidate_rows,
        prefer="resolution=ignore-duplicates,return=representation",
        # PostgREST's ignore-duplicates defaults its conflict target to the
        # primary key; a re-scan conflicts on the fingerprint unique index, so
        # the target must be named or the second upload fails with a 409.
        params={"on_conflict": "user_id,fingerprint"},
    )
    if review_mode == "automatic":
        _auto_confirm(settings, client, run, candidate_rows)

    client.patch("integration_runs", {"id": f"eq.{run['id']}"}, {
        "status": "succeeded",
        "message_count": len(messages),
        "candidate_count": len(created),
        "error": "Input capped at the per-run limit; later messages were not scanned."
            if capped else None,
        "completed_at": datetime.now().isoformat(),
    })
    return {"messages": len(messages), "candidates": len(created), "capped": capped}
