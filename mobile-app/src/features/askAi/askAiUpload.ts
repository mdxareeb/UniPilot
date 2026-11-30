import {
  fileToolsApi,
  saveFileToMaterials,
  savePdfWithAutoMode,
  type SaveToMaterialsResult,
} from "@/features/fileTools/fileToolsApi";
import {
  prepareOcrImage,
  readStudioBytes,
  type StudioFile,
} from "@/features/fileTools/fileStudio";

import { askAiUploadPlan } from "./uploadPlan";

/**
 * Send one picked file through the same reserve → upload → finalize pipeline
 * as Course Materials and File Studio. The returned document id is what the
 * caller polls before opening a document-scoped Ask AI chat.
 */
export async function saveAskAiUpload(
  file: StudioFile,
  subjectId: string | null,
): Promise<SaveToMaterialsResult> {
  const plan = askAiUploadPlan(file.name, file.mimeType);
  if (plan === null) {
    return {
      status: "error",
      error: "That file type can't be used with Ask AI.",
      documentId: null,
    };
  }

  try {
    if (plan === "pdf") {
      const bytes = await readStudioBytes(file.uri);
      const saved = await savePdfWithAutoMode(fileToolsApi, {
        uri: file.uri,
        bytes,
        name: file.name,
        mimeType: file.mimeType,
        subjectId,
      });
      return saved.result;
    }

    if (plan === "docx") {
      const bytes = await readStudioBytes(file.uri);
      return await saveFileToMaterials(fileToolsApi, {
        bytes,
        name: file.name,
        mimeType:
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        subjectId,
        mode: "process",
      });
    }

    if (plan === "image") {
      const prepared = await prepareOcrImage(
        file.uri,
        file.name,
        file.mimeType,
      );
      if (prepared.image === null) {
        return {
          status: "error",
          error: prepared.error ?? "That image couldn't be prepared for OCR.",
          documentId: null,
        };
      }
      const bytes = await readStudioBytes(prepared.image.uri);
      return await saveFileToMaterials(fileToolsApi, {
        bytes,
        name: prepared.image.name,
        mimeType: prepared.image.mimeType,
        subjectId,
        mode: "ocr",
        pages: [
          {
            uri: prepared.image.uri,
            name: prepared.image.name,
            type: prepared.image.mimeType,
          },
        ],
      });
    }

    const converted = await fileToolsApi.convert({
      uri: file.uri,
      name: file.name,
      mimeType: file.mimeType,
      targetFormat: "pdf",
    });
    return await saveFileToMaterials(fileToolsApi, {
      bytes: converted.bytes,
      name: converted.name,
      mimeType: "application/pdf",
      subjectId,
      mode: "process",
    });
  } catch (error) {
    return {
      status: "error",
      error:
        error instanceof Error && error.message !== ""
          ? error.message
          : "That file couldn't be uploaded for Ask AI. Try again.",
      documentId: null,
    };
  }
}
