import { expect, test } from "@playwright/test";

import {
  archiveLabelFromFileName,
  validateArchiveFile,
  WHATSAPP_ARCHIVE_MAX_BYTES,
} from "../../lib/data/whatsappArchiveValues";

/**
 * Pure contract for the mobile archive import: the picker and the reserve
 * route share these rules. No server or browser is needed here.
 */
test.describe("WhatsApp archive file contract", () => {
  test("accepts a zip and a txt at the size boundary", () => {
    expect(
      validateArchiveFile({
        fileName: "WhatsApp Chat with 3rd SEM ISE.zip",
        sizeBytes: 1024,
        mimeType: "application/zip",
      }),
    ).toMatchObject({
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

  test("rejects a missing, wrong or oversized file", () => {
    expect(validateArchiveFile({ fileName: "chat.pdf", sizeBytes: 1 }).ok).toBe(
      false,
    );
    expect(validateArchiveFile({ fileName: "chat.zip", sizeBytes: 0 }).ok).toBe(
      false,
    );
    expect(
      validateArchiveFile({
        fileName: "chat.zip",
        sizeBytes: WHATSAPP_ARCHIVE_MAX_BYTES + 1,
        mimeType: "application/zip",
      }),
    ).toMatchObject({ ok: false, error: expect.stringContaining("300 MB") });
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
    ).toMatchObject({
      ok: true,
      extension: "zip",
      mimeType: "application/zip",
    });
  });

  test("labels the import from the export file name", () => {
    expect(archiveLabelFromFileName("WhatsApp Chat with 3rd SEM ISE.zip")).toBe(
      "3rd SEM ISE",
    );
    expect(archiveLabelFromFileName("C:\\chat\\WhatsApp Chat with Class.txt")).toBe(
      "Class",
    );
    expect(archiveLabelFromFileName(".zip")).toBe("Imported chat");
  });
});
