import { reviewPreview } from "../reviewPreview";

describe("reviewPreview", () => {
  it("shows only the top two until expanded", () => {
    const all = ["a", "b", "c", "d"];
    expect(reviewPreview(all, false)).toEqual(["a", "b"]);
    expect(reviewPreview(all, true)).toEqual(all);
    expect(reviewPreview(["a"], false)).toEqual(["a"]);
    expect(reviewPreview([], false)).toEqual([]);
  });
});
