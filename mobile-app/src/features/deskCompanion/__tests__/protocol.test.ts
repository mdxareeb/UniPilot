import {
  base64ToBytes,
  bytesToBase64,
  decodeProvisionFrame,
  encodeProvisionFrames,
  PROVISION_CHUNK_BYTES,
  PROVISION_FRAME_VERSION,
  utf8Decode,
  utf8Encode,
} from "../protocol";

function joinFrames(frames: Uint8Array[]): Uint8Array {
  const total = frames.reduce(
    (sum, frame) => sum + decodeProvisionFrame(frame)!.chunk.length,
    0,
  );
  const out = new Uint8Array(total);
  let offset = 0;
  for (const frame of frames) {
    const parsed = decodeProvisionFrame(frame)!;
    out.set(parsed.chunk, offset);
    offset += parsed.chunk.length;
  }
  return out;
}

describe("UTF-8 helpers", () => {
  it("round-trips ASCII, accents, CJK and emoji", () => {
    const text = "Café ☕ 東京 🚀 – desk";
    expect(utf8Decode(utf8Encode(text))).toBe(text);
    expect(utf8Encode("é")).toHaveLength(2);
    expect(utf8Encode("東")).toHaveLength(3);
    expect(utf8Encode("🚀")).toHaveLength(4);
  });

  it("degrades malformed bytes to the replacement character", () => {
    expect(utf8Decode(new Uint8Array([0xff, 0x41]))).toBe("�A");
  });
});

describe("provisioning frames", () => {
  it("splits the document with a sequence and the total length", () => {
    const payload = new Uint8Array(400).map((_, index) => index % 251);
    const frames = encodeProvisionFrames(payload, PROVISION_CHUNK_BYTES);
    expect(frames).toHaveLength(3);
    frames.forEach((frame, index) => {
      const parsed = decodeProvisionFrame(frame);
      expect(parsed).not.toBeNull();
      expect(parsed!.sequence).toBe(index);
      expect(parsed!.totalBytes).toBe(400);
      expect(frame[0]).toBe(PROVISION_FRAME_VERSION);
      expect(frame[2] | (frame[3] << 8)).toBe(400);
      expect(parsed!.chunk.length).toBeLessThanOrEqual(PROVISION_CHUNK_BYTES);
    });
    expect(joinFrames(frames)).toEqual(payload);
  });

  it("uses one frame for a short document", () => {
    const frames = encodeProvisionFrames(utf8Encode("hello"));
    expect(frames).toHaveLength(1);
    expect(utf8Decode(joinFrames(frames))).toBe("hello");
  });

  it("rejects empty, oversized and invalid chunk sizes", () => {
    expect(() => encodeProvisionFrames(new Uint8Array(0))).toThrow();
    expect(() => encodeProvisionFrames(new Uint8Array(4097))).toThrow();
    expect(() => encodeProvisionFrames(new Uint8Array(10), 0)).toThrow();
    expect(() => encodeProvisionFrames(new Uint8Array(10), 181)).toThrow();
  });

  it("ignores frames with the wrong magic or no chunk", () => {
    const frame = encodeProvisionFrames(new Uint8Array([1, 2, 3]))[0];
    const wrong = frame.slice();
    wrong[0] = 0x02;
    expect(decodeProvisionFrame(wrong)).toBeNull();
    expect(decodeProvisionFrame(frame.slice(0, 5))).toBeNull();
  });

  it("does not overflow the uint16 total length", () => {
    const frames = encodeProvisionFrames(new Uint8Array(4096), 180);
    expect(decodeProvisionFrame(frames[0])!.totalBytes).toBe(4096);
  });
});

describe("base64 helpers", () => {
  it("round-trips every byte value with correct padding", () => {
    for (const length of [0, 1, 2, 3, 4, 5, 180, 255]) {
      const bytes = new Uint8Array(length).map((_, index) => (index * 37) % 256);
      const encoded = bytesToBase64(bytes);
      expect(encoded.length % 4).toBe(0);
      expect(base64ToBytes(encoded)).toEqual(bytes);
    }
  });

  it("rejects malformed input instead of guessing", () => {
    expect(base64ToBytes("not base64!")).toEqual(new Uint8Array(0));
    expect(base64ToBytes("abc")).toEqual(new Uint8Array(0));
  });
});
