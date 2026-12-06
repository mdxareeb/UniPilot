import {
  ARCHIVE_INVALID_FILE,
  ARCHIVE_TOO_LARGE,
  WHATSAPP_ARCHIVE_MAX_BYTES,
  WHATSAPP_ARCHIVE_MAX_PARTS,
  WHATSAPP_ARCHIVE_PART_BYTES,
  archiveLabelFromFileName,
  archivePartCount,
  archivePartPath,
  formatByteSize,
  importStatusLabel,
  importSummary,
  personInitials,
  validateArchiveFile,
  whatsappPersonKey,
} from "../values";

describe("whatsapp people values", () => {
  test("normalizes the display name like the SQL contract", () => {
    expect(whatsappPersonKey("  Alice   SMITH ")).toBe("alice smith");
    expect(whatsappPersonKey("   ")).toBe("");
    expect(whatsappPersonKey("A".repeat(120))).toHaveLength(100);
  });

  test("accepts a zip and a txt at the size boundary", () => {
    expect(
      validateArchiveFile({
        fileName: "WhatsApp Chat with 3rd SEM ISE.zip",
        sizeBytes: 1024,
        mimeType: "application/zip",
      }),
    ).toEqual({
      ok: true,
      extension: "zip",
      mimeType: "application/zip",
      label: "3rd SEM ISE",
    });
    expect(
      validateArchiveFile({
        fileName: "chat.TXT",
        sizeBytes: WHATSAPP_ARCHIVE_MAX_BYTES,
        mimeType: null,
      }),
    ).toMatchObject({ ok: true, extension: "txt", mimeType: "text/plain" });
  });

  test("rejects missing, wrong and oversized exports", () => {
    expect(validateArchiveFile({ fileName: "chat.pdf", sizeBytes: 1 })).toEqual({
      ok: false,
      error: ARCHIVE_INVALID_FILE,
    });
    expect(validateArchiveFile({ fileName: "chat.zip", sizeBytes: 0 }).ok).toBe(
      false,
    );
    expect(
      validateArchiveFile({
        fileName: "chat.zip",
        sizeBytes: WHATSAPP_ARCHIVE_MAX_BYTES + 1,
        mimeType: "application/zip",
      }),
    ).toEqual({ ok: false, error: ARCHIVE_TOO_LARGE });
    expect(
      validateArchiveFile({
        fileName: "chat.zip",
        sizeBytes: 1,
        mimeType: "text/plain",
      }).ok,
    ).toBe(true);
    expect(
      validateArchiveFile({
        fileName: "WhatsApp Chat with Class.zip",
        sizeBytes: 1024,
        mimeType: "application/x-zip",
      }),
    ).toMatchObject({ ok: true, extension: "zip", mimeType: "application/zip" });
  });

  test("splits large exports into part keys", () => {
    expect(archivePartCount(1024)).toBe(1);
    expect(archivePartCount(WHATSAPP_ARCHIVE_PART_BYTES)).toBe(1);
    expect(archivePartCount(WHATSAPP_ARCHIVE_PART_BYTES + 1)).toBe(2);
    expect(archivePartCount(WHATSAPP_ARCHIVE_MAX_BYTES)).toBe(7);
    expect(WHATSAPP_ARCHIVE_MAX_PARTS).toBeGreaterThanOrEqual(7);
    expect(archivePartPath("user/run/import.zip", 1)).toBe(
      "user/run/import.zip.part001",
    );
    expect(archivePartPath("user/run/import.zip", 12)).toBe(
      "user/run/import.zip.part012",
    );
  });

  test("labels and formats imports", () => {
    expect(archiveLabelFromFileName("WhatsApp Chat with Class.zip")).toBe("Class");
    expect(archiveLabelFromFileName(".zip")).toBe("Imported chat");
    expect(importStatusLabel("running")).toBe("Reading chat");
    expect(importSummary({ messageCount: 2, mediaCount: 1 })).toBe(
      "2 messages · 1 material",
    );
    expect(importSummary({ messageCount: 1, materialCount: 2 })).toBe(
      "1 message · 2 materials",
    );
  });

  test("formats small display values", () => {
    expect(formatByteSize(512)).toBe("512 B");
    expect(formatByteSize(2048)).toBe("2 KB");
    expect(formatByteSize(3 * 1024 * 1024)).toBe("3.0 MB");
    expect(personInitials("Alice Smith")).toBe("AS");
    expect(personInitials("Priya")).toBe("PR");
    expect(personInitials("")).toBe("?");
  });
});
