/**
 * Which files Ask AI can ingest through the existing Course Materials
 * pipeline. The capability matrix is shared with File Studio, so a file that
 * can be saved/indexed there is accepted here too.
 */
import { fileCapabilitiesFor } from "@/features/fileTools/fileCapabilities";

export type AskAiUploadPlan = "pdf" | "docx" | "image" | "convert";

export const ASK_AI_UPLOAD_COPY = {
  UNSUPPORTED:
    "Choose a PDF, Word document, presentation, text file or image.",
  FAILED: "That file couldn't be uploaded for Ask AI. Try again.",
  UPLOADING: "Uploading for Ask AI…",
  INDEXING: "Indexing the file so Ask AI can read it…",
} as const;

export function askAiUploadPlan(
  name: string,
  mimeType: string | null,
): AskAiUploadPlan | null {
  const capabilities = fileCapabilitiesFor(name, mimeType);
  if (!capabilities.canSaveToMaterials) return null;
  switch (capabilities.saveStrategy) {
    case "direct-pdf":
      return "pdf";
    case "direct-docx":
      return "docx";
    case "direct-image":
      return "image";
    case "convert-to-pdf":
      return "convert";
    default:
      return null;
  }
}
