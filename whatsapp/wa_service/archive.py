"""Safe reader for WhatsApp's "Export chat" zip.

The zip is untrusted input. It is never extracted to disk: entries are checked
and read into bounded buffers, and only the chat text plus the document/image
types the `documents` bucket accepts are kept. Videos, audio, stickers and
other files are skipped without being buffered.

Limits (large uploads arrive as <50 MiB parts and are joined first):
  * 300 MiB archive
  * 1 GiB total uncompressed
  * 2,000 entries
  * 25 MiB per supported attachment
  * 25 MiB chat text
  * compression ratio > 100 on a file above 10 MiB is rejected
"""
from __future__ import annotations

import io
import zipfile
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath

from .reader import media_type_of

MAX_ARCHIVE_BYTES = 300 * 1024 * 1024
MAX_UNCOMPRESSED_BYTES = 1024 * 1024 * 1024
MAX_ENTRIES = 2_000
MAX_MEDIA_BYTES = 25 * 1024 * 1024
MAX_CHAT_BYTES = 25 * 1024 * 1024
MAX_COMPRESSION_RATIO = 100
_RATIO_CHECK_BYTES = 10 * 1024 * 1024


class ArchiveError(Exception):
    """A sanitized, user-facing archive error."""

    def __init__(self, message: str, *, retryable: bool = False):
        super().__init__(message)
        self.message = message
        self.retryable = retryable


@dataclass(frozen=True)
class ArchiveAttachment:
    name: str
    data: bytes
    media_type: str
    mime_type: str


@dataclass
class ArchiveChat:
    chat_text: str
    chat_name: str | None
    attachments: dict[str, ArchiveAttachment] = field(default_factory=dict)
    skipped: int = 0


_MIME_BY_EXTENSION = {
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
}


def _mime_type(name: str) -> str:
    return _MIME_BY_EXTENSION.get(Path(name).suffix.lower(), "application/octet-stream")


def _decode_chat(data: bytes) -> str:
    for encoding in ("utf-8", "utf-16", "latin-1"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    # latin-1 decodes any byte sequence; this is only a defensive fallback.
    return data.decode("latin-1", errors="replace")


def _safe_basename(info: zipfile.ZipInfo) -> str:
    path = PurePosixPath(info.filename)
    if path.is_absolute() or ".." in path.parts:
        raise ArchiveError("That export contains an unsafe file path.")
    return path.name


def _check_ratio(info: zipfile.ZipInfo) -> None:
    if (
        info.file_size > _RATIO_CHECK_BYTES
        and info.compress_size > 0
        and info.file_size / info.compress_size > MAX_COMPRESSION_RATIO
    ):
        raise ArchiveError("That export looks unsafe to unpack.")


def read_archive(data: bytes) -> ArchiveChat:
    """Read a WhatsApp export zip into bounded chat text + attachments."""
    if len(data) > MAX_ARCHIVE_BYTES:
        raise ArchiveError("This export is larger than the 300 MB import limit.")

    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as error:
        raise ArchiveError("That file isn't a valid WhatsApp export zip.") from error

    skipped = 0
    try:
        infos = archive.infolist()
        if len(infos) > MAX_ENTRIES:
            raise ArchiveError("That export contains too many files to import.")

        total = 0
        chat_infos: list[zipfile.ZipInfo] = []
        media_infos: dict[str, zipfile.ZipInfo] = {}

        for info in infos:
            if info.is_dir():
                continue
            try:
                basename = _safe_basename(info)
            except ArchiveError:
                raise
            if basename == "":
                continue
            if info.flag_bits & 0x1:
                raise ArchiveError("Password-protected exports aren't supported.")

            total += info.file_size
            if total > MAX_UNCOMPRESSED_BYTES:
                raise ArchiveError("This export is too large to import.")
            _check_ratio(info)

            if basename.lower().endswith(".txt"):
                chat_infos.append(info)
                continue

            if media_type_of(basename) == "none":
                # Videos, audio, stickers, etc. are not materials.
                continue
            if info.file_size > MAX_MEDIA_BYTES:
                skipped += 1
                continue
            media_infos[basename] = info

        if not chat_infos:
            raise ArchiveError("That zip doesn't contain a WhatsApp chat export.")

        chat_info = next(
            (
                info
                for info in chat_infos
                if Path(info.filename).name.lower() == "_chat.txt"
            ),
            None,
        )
        if chat_info is None:
            chat_info = max(chat_infos, key=lambda info: info.file_size)
        if chat_info.file_size > MAX_CHAT_BYTES:
            raise ArchiveError("That chat export's text is too large to import.")

        with archive.open(chat_info) as handle:
            chat_bytes = handle.read(MAX_CHAT_BYTES + 1)
        if len(chat_bytes) > MAX_CHAT_BYTES:
            raise ArchiveError("That chat export's text is too large to import.")
        chat_text = _decode_chat(chat_bytes)

        attachments: dict[str, ArchiveAttachment] = {}
        for basename, info in media_infos.items():
            with archive.open(info) as handle:
                raw = handle.read(MAX_MEDIA_BYTES + 1)
            if len(raw) > MAX_MEDIA_BYTES:
                raise ArchiveError("An attachment in that export is larger than 25 MB.")
            attachments[basename] = ArchiveAttachment(
                name=basename,
                data=raw,
                media_type=media_type_of(basename),
                mime_type=_mime_type(basename),
            )

        return ArchiveChat(
            chat_text=chat_text,
            chat_name=Path(chat_info.filename).stem,
            attachments=attachments,
            skipped=skipped,
        )
    except zipfile.BadZipFile as error:
        raise ArchiveError("That file isn't a valid WhatsApp export zip.") from error
    finally:
        archive.close()
