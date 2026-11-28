/**
 * Phone-side desk proximity.
 *
 * The ESP32 advertises; the phone reads RSSI. Raw RSSI is noisy (a hand, a
 * chair, a body between phone and board), so the tracker uses a median window
 * and a two-threshold hysteresis band: it turns "near" at -65 dBm and only
 * turns "far" again below -78 dBm. That stops a notification from flapping
 * when the signal sits on one boundary.
 *
 * Pure and clock-injected; the transport supplies scan samples.
 */

export type ProximityState = "unknown" | "near" | "far";

export type ProximityReading = { rssi: number; at: number };

export const PROXIMITY_NEAR_RSSI = -65;
export const PROXIMITY_FAR_RSSI = -78;
export const PROXIMITY_WINDOW = 5;
export const PROXIMITY_MIN_SAMPLES = 3;
/** No sample for this long means "we don't know", never a stale "near". */
export const PROXIMITY_STALE_MS = 15_000;

export function isValidRssi(rssi: number): boolean {
  return Number.isFinite(rssi) && rssi <= -20 && rssi >= -100;
}

export function medianRssi(readings: readonly ProximityReading[]): number | null {
  const values = readings
    .map((reading) => reading.rssi)
    .filter(isValidRssi)
    .sort((a, b) => a - b);
  if (values.length === 0) return null;
  const middle = Math.floor(values.length / 2);
  return values.length % 2 === 1
    ? values[middle]
    : (values[middle - 1] + values[middle]) / 2;
}

export class ProximityTracker {
  private readings: ProximityReading[] = [];
  private state: ProximityState = "unknown";

  get value(): ProximityState {
    return this.state;
  }

  get sampleCount(): number {
    return this.readings.length;
  }

  /** The latest valid RSSI, for display only. */
  get lastRssi(): number | null {
    return this.readings.length === 0
      ? null
      : this.readings[this.readings.length - 1].rssi;
  }

  push(rssi: number, at: number): ProximityState {
    if (!isValidRssi(rssi) || !Number.isFinite(at)) return this.stateAt(at);

    // A long gap breaks the window: old samples must not keep "near" alive.
    if (
      this.readings.length > 0 &&
      at - this.readings[this.readings.length - 1].at > PROXIMITY_STALE_MS
    ) {
      this.readings = [];
      this.state = "unknown";
    }

    this.readings.push({ rssi, at });
    if (this.readings.length > PROXIMITY_WINDOW) this.readings.shift();

    const median = medianRssi(this.readings);
    if (median === null || this.readings.length < PROXIMITY_MIN_SAMPLES) {
      return (this.state = "unknown");
    }

    if (this.state === "near") {
      if (median <= PROXIMITY_FAR_RSSI) this.state = "far";
    } else if (this.state === "far") {
      if (median >= PROXIMITY_NEAR_RSSI) this.state = "near";
    } else if (median >= PROXIMITY_NEAR_RSSI) {
      this.state = "near";
    } else if (median <= PROXIMITY_FAR_RSSI) {
      this.state = "far";
    }
    return this.state;
  }

  /** Expire a verdict when the last reading is old. */
  stateAt(now: number): ProximityState {
    const last = this.readings[this.readings.length - 1];
    if (last === undefined || now - last.at > PROXIMITY_STALE_MS) {
      this.readings = [];
      this.state = "unknown";
    }
    return this.state;
  }

  reset(): void {
    this.readings = [];
    this.state = "unknown";
  }
}

/** Short, honest labels for the desk screen. */
export function proximityCopy(state: ProximityState): {
  label: string;
  description: string;
} {
  switch (state) {
    case "near":
      return {
        label: "At your desk",
        description: "The board's signal is strong. You can start a focus block here.",
      };
    case "far":
      return {
        label: "Away",
        description: "The board is in range but too far away to count as at your desk.",
      };
    default:
      return {
        label: "Not checked",
        description: "Check the board's signal strength while you sit down.",
      };
  }
}
