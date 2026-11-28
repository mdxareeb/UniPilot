import {
  isValidRssi,
  medianRssi,
  ProximityTracker,
  PROXIMITY_STALE_MS,
  proximityCopy,
  type ProximityReading,
} from "../bleProximity";

const at = (rssi: number, seconds: number): ProximityReading => ({
  rssi,
  at: seconds * 1000,
});

describe("RSSI helpers", () => {
  it("rejects impossible dBm values", () => {
    expect(isValidRssi(-60)).toBe(true);
    expect(isValidRssi(-20)).toBe(true);
    expect(isValidRssi(-100)).toBe(true);
    expect(isValidRssi(-101)).toBe(false);
    expect(isValidRssi(-10)).toBe(false);
    expect(isValidRssi(Number.NaN)).toBe(false);
  });

  it("takes an even-window median without mutating the input", () => {
    const readings = [at(-80, 4), at(-60, 3), at(-70, 2), at(-50, 1)];
    expect(medianRssi(readings)).toBe(-65);
    expect(readings.map((reading) => reading.rssi)).toEqual([-80, -60, -70, -50]);
    expect(medianRssi([])).toBeNull();
  });
});

describe("ProximityTracker", () => {
  it("stays unknown until it has enough samples", () => {
    const tracker = new ProximityTracker();
    expect(tracker.push(-40, 0)).toBe("unknown");
    expect(tracker.push(-40, 1000)).toBe("unknown");
    expect(tracker.push(-40, 2000)).toBe("near");
  });

  it("needs a sustained weak signal before leaving near", () => {
    const tracker = new ProximityTracker();
    for (let second = 0; second < 3; second += 1) tracker.push(-60, second * 1000);
    expect(tracker.value).toBe("near");

    // One hand blocking the board must not flip the state.
    expect(tracker.push(-85, 3000)).toBe("near");
    expect(tracker.push(-85, 4000)).toBe("near");
    expect(tracker.push(-85, 5000)).toBe("far");
  });

  it("needs a sustained strong signal before returning to near", () => {
    const tracker = new ProximityTracker();
    for (let second = 0; second < 5; second += 1) tracker.push(-90, second * 1000);
    expect(tracker.value).toBe("far");

    tracker.push(-60, 5000);
    tracker.push(-60, 6000);
    expect(tracker.value).toBe("far");
    tracker.push(-60, 7000);
    expect(tracker.value).toBe("near");
  });

  it("expires a verdict instead of keeping a stale near", () => {
    const tracker = new ProximityTracker();
    for (let second = 0; second < 3; second += 1) tracker.push(-55, second * 1000);
    expect(tracker.stateAt(2_000)).toBe("near");
    expect(tracker.stateAt(PROXIMITY_STALE_MS + 3_000)).toBe("unknown");
    expect(tracker.sampleCount).toBe(0);
  });

  it("breaks the window after a long gap", () => {
    const tracker = new ProximityTracker();
    tracker.push(-55, 0);
    tracker.push(-55, 1000);
    tracker.push(-55, 2000);
    expect(tracker.value).toBe("near");

    tracker.push(-55, 30_000);
    expect(tracker.value).toBe("unknown");
    expect(tracker.sampleCount).toBe(1);
  });

  it("ignores invalid samples and resets cleanly", () => {
    const tracker = new ProximityTracker();
    tracker.push(-60, 0);
    tracker.push(0, 1000);
    tracker.push(Number.NaN, 2000);
    expect(tracker.sampleCount).toBe(1);
    tracker.reset();
    expect(tracker.value).toBe("unknown");
    expect(tracker.sampleCount).toBe(0);
  });

  it("has copy for every state", () => {
    expect(proximityCopy("near").label).toBe("At your desk");
    expect(proximityCopy("far").label).toBe("Away");
    expect(proximityCopy("unknown").label).toBe("Not checked");
  });
});
