import { askAiUploadPlan } from "../uploadPlan";

describe("Ask AI upload planning", () => {
  it("accepts the directly supported materials types", () => {
    expect(askAiUploadPlan("notes.pdf", "application/pdf")).toBe("pdf");
    expect(
      askAiUploadPlan(
        "notes.docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      ),
    ).toBe("docx");
    expect(askAiUploadPlan("scan.png", "image/png")).toBe("image");
    expect(askAiUploadPlan("photo.jpg", "image/jpeg")).toBe("image");
  });

  it("uses the existing converter for other saveable files", () => {
    expect(
      askAiUploadPlan(
        "slides.pptx",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      ),
    ).toBe("convert");
    expect(askAiUploadPlan("notes.txt", "text/plain")).toBe("convert");
  });

  it("rejects files the materials pipeline cannot save", () => {
    expect(askAiUploadPlan("archive.zip", "application/zip")).toBeNull();
    expect(askAiUploadPlan("program.exe", "application/octet-stream")).toBeNull();
  });
});
