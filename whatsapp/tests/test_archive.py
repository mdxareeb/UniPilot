import io
import zipfile

import pytest

from wa_service import archive
from wa_service.archive import ArchiveError, read_archive

PDF = b"%PDF-1.7\nnotes\n%%EOF\n"
JPEG = b"\xff\xd8\xff\xe0JFIF-photo"


def make_zip(
    entries: dict[str, bytes],
    compression: int = zipfile.ZIP_DEFLATED,
) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression) as handle:
        for name, data in entries.items():
            handle.writestr(name, data)
    return buffer.getvalue()


def test_reads_chat_text_and_supported_attachments():
    data = make_zip({
        "_chat.txt": (
            "[06/09/2026, 20:15:22] Priya: <attached: 00000042-notes.pdf>\n"
            "[06/09/2026, 20:16:05] Rahul: hello\n"
            "[06/09/2026, 20:17:00] Priya: 00000043-photo.jpg (file attached)\n"
        ).encode("utf-8"),
        "00000042-notes.pdf": PDF,
        "00000043-photo.jpg": JPEG,
        "video.mp4": b"not a material",
    })

    chat = read_archive(data)

    assert chat.chat_name == "_chat"
    assert chat.skipped == 0
    assert "Rahul: hello" in chat.chat_text
    assert set(chat.attachments) == {"00000042-notes.pdf", "00000043-photo.jpg"}
    assert chat.attachments["00000042-notes.pdf"].media_type == "pdf"
    assert chat.attachments["00000042-notes.pdf"].mime_type == "application/pdf"
    assert chat.attachments["00000043-photo.jpg"].media_type == "image"
    assert chat.attachments["00000043-photo.jpg"].mime_type == "image/jpeg"


def test_accepts_a_zip_without_media():
    data = make_zip({"_chat.txt": b"[06/09/2026, 20:15:22] Priya: hello from a media-free export\n"})
    chat = read_archive(data)
    assert "hello from a media-free export" in chat.chat_text
    assert chat.attachments == {}


def test_rejects_a_zip_without_a_chat_text():
    data = make_zip({"notes.pdf": PDF})
    with pytest.raises(ArchiveError, match="doesn't contain a WhatsApp chat export"):
        read_archive(data)


def test_rejects_path_traversal():
    data = make_zip({"../evil.txt": b"hello", "_chat.txt": b"chat"})
    with pytest.raises(ArchiveError, match="unsafe file path"):
        read_archive(data)


def test_rejects_an_encrypted_entry(monkeypatch):
    # zipfile clears flag_bits when writing, so take a real entry and present
    # it as encrypted through a tiny fake ZipFile.
    real = zipfile.ZipFile(io.BytesIO(make_zip({"_chat.txt": b"chat"})))
    infos = real.infolist()
    infos[0].flag_bits |= 0x1

    class FakeZip:
        def infolist(self):
            return infos

        def close(self):
            return None

    monkeypatch.setattr(archive.zipfile, "ZipFile", lambda _data: FakeZip())
    with pytest.raises(ArchiveError, match="Password-protected"):
        read_archive(b"anything")


def test_skips_media_over_the_per_file_limit(monkeypatch):
    monkeypatch.setattr(archive, "MAX_MEDIA_BYTES", 10)
    data = make_zip({
        "_chat.txt": b"[06/09/2026, 20:15:22] Priya: <attached: big.pdf>\n",
        "big.pdf": PDF,
    })
    chat = read_archive(data)
    assert chat.skipped == 1
    assert chat.attachments == {}


def test_rejects_a_high_compression_ratio(monkeypatch):
    monkeypatch.setattr(archive, "_RATIO_CHECK_BYTES", 10)
    monkeypatch.setattr(archive, "MAX_COMPRESSION_RATIO", 2)
    data = make_zip({
        "_chat.txt": b"chat",
        "notes.pdf": b"a" * 1000,
    })
    with pytest.raises(ArchiveError, match="unsafe to unpack"):
        read_archive(data)


def test_rejects_too_many_entries(monkeypatch):
    monkeypatch.setattr(archive, "MAX_ENTRIES", 2)
    data = make_zip({
        "_chat.txt": b"chat",
        "a.pdf": PDF,
        "b.pdf": PDF,
    })
    with pytest.raises(ArchiveError, match="too many files"):
        read_archive(data)


def test_decodes_a_utf16_chat():
    data = make_zip({
        "WhatsApp Chat with Class.txt": (
            "[06/09/2026, 20:15:22] Priya: hello\n"
        ).encode("utf-16"),
    })
    chat = read_archive(data)
    assert "Priya: hello" in chat.chat_text
    assert chat.chat_name == "WhatsApp Chat with Class"


def test_rejects_a_non_zip_payload():
    with pytest.raises(ArchiveError, match="valid WhatsApp export zip"):
        read_archive(b"not a zip")

