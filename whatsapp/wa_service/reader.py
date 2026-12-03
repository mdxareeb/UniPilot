"""Read and parse exported WhatsApp chat files (.txt).

Supports both 12-hour and 24-hour export formats, e.g.:
    [06/02/2026, 21:14:33] Alice: message text
    2/6/26, 9:14 PM - Alice: message text

Archive imports also need the attachment placeholders WhatsApp writes into
the text export:
    ‎<attached: 00000042-Report.pdf>
    00000042-Report.pdf (file attached)
A bare filename is treated as an attachment only when the caller supplies the
zip's known entry names, so ordinary text that happens to end in ".pdf" is not
misclassified.
"""
import re
from pathlib import Path

from .models import Message

# [dd/mm/yyyy, hh:mm(:ss)] or m/d/yy, h:mm AM/PM
# The sender runs up to the first colon; colon-less system lines carry no
# sender and their full remainder becomes the text.
LINE_RE = re.compile(
    r"^\[?(?P<date>\d{1,2}[/.]\d{1,2}[/.]\d{2,4})[, ]+"
    r"(?P<time>\d{1,2}:\d{2}(?::\d{2})?\s*(?:[AaPp][Mm])?)\]?\s*[-–]?\s*"
    r"(?:(?P<sender>[^:]+):\s?(?P<text>.*)|(?P<system_text>.*))$"
)

_ZERO_WIDTH_RE = re.compile(r"[\u200b-\u200f\u202a-\u202e\ufeff]")
_ATTACHED_RE = re.compile(r"<attached:\s*(?P<name>.+?)\s*>", re.IGNORECASE)
_FILE_ATTACHED_RE = re.compile(
    r"^(?P<name>.+?\.(?:pdf|docx|pptx|jpe?g|png))\s*\(file attached\)$",
    re.IGNORECASE,
)
_BARE_FILE_RE = re.compile(
    r"^(?P<name>.+?\.(?:pdf|docx|pptx|jpe?g|png))$",
    re.IGNORECASE,
)

MEDIA_BY_EXTENSION = {
    ".pdf": "pdf",
    ".docx": "docx",
    ".pptx": "pptx",
    ".jpg": "image",
    ".jpeg": "image",
    ".png": "image",
}


def _clean(line: str) -> str:
    return _ZERO_WIDTH_RE.sub("", line).strip()


def media_type_of(name: str) -> str:
    return MEDIA_BY_EXTENSION.get(Path(name).suffix.lower(), "none")


def _split_attachment(
    text: str,
    known_names: set[str] | None,
) -> tuple[str, str | None, str]:
    """Return (display text, attachment name, media type)."""
    attached = _ATTACHED_RE.search(text)
    if attached:
        name = attached.group("name").strip()
        cleaned = _ATTACHED_RE.sub("", text).strip()
        return cleaned, name, media_type_of(name)

    file_attached = _FILE_ATTACHED_RE.match(text)
    if file_attached:
        name = file_attached.group("name").strip()
        return "", name, media_type_of(name)

    bare = _BARE_FILE_RE.match(text)
    if bare:
        name = bare.group("name").strip()
        if known_names is not None and Path(name).name in known_names:
            return "", name, media_type_of(name)

    return text, None, "none"


def parse_chat_text(
    text: str,
    known_names: set[str] | None = None,
) -> list[Message]:
    """Parse exported chat text into a list of Message objects."""
    messages = []
    current = None
    for raw in text.splitlines():
        line = _clean(raw)
        m = LINE_RE.match(line)
        if m:
            sender = m.group("sender")
            if sender is None:
                sender, body = "", m.group("system_text")
            else:
                body = m.group("text")
            body, attachment, media_type = _split_attachment(
                body.strip(), known_names
            )
            current = Message(
                m.group("date"),
                m.group("time"),
                sender.strip(),
                body,
                attachment_name=attachment,
                media_type=media_type,
            )
            messages.append(current)
        elif current and line:
            # multi-line message: append to previous
            current.text = (current.text + "\n" + line).strip()
    return messages


def parse_chat_file(
    path: Path | str,
    known_names: set[str] | None = None,
) -> list[Message]:
    """Parse one exported chat file into a list of Message objects."""
    path = Path(path)
    # WhatsApp exports are usually UTF-8; fall back to UTF-16.
    try:
        text = path.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        text = path.read_text(encoding="utf-16")
    return parse_chat_text(text, known_names=known_names)


def infer_date_order(messages: list[Message]) -> str | None:
    """Infer the export envelope's date order from unambiguous lines.

    A first component above 12 can only be a day (day-first signal); a second
    component above 12 can only be a month (month-first signal). Returns
    "MDY" when month-first signals win, "DMY" when day-first signals win,
    and None when tied (including no signals at all).

    Only 1-2 digit components count; year-first/ISO envelopes (e.g.
    "2026-09-12") and any other component longer than two digits carry no
    day/month-order signal and are skipped. Live WhatsApp Web DOM envelopes
    are numeric day/month pairs, so this is a documented gap only for
    year-first exports.
    """
    day_first = month_first = 0
    for message in messages:
        parts = re.split(r"[/.\-]", message.date_str)
        if len(parts) < 2:
            continue
        first, second = parts[0].strip(), parts[1].strip()
        if not (first.isdigit() and second.isdigit()):
            continue
        if len(first) > 2 or len(second) > 2:
            continue
        if int(first) > 12:
            day_first += 1
        if int(second) > 12:
            month_first += 1
    if month_first > day_first:
        return "MDY"
    if day_first > month_first:
        return "DMY"
    return None


def filter_ignored(messages: list[Message], ignore_senders: tuple[str, ...]) -> list[Message]:
    """Drop messages whose sender contains any ignored name (case-insensitive)."""
    if ignore_senders:
        messages = [m for m in messages
                    if not any(ign.lower() in m.sender.lower()
                               for ign in ignore_senders)]
    return messages
