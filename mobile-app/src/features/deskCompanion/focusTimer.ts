/**
 * The focus timer, as pure arithmetic.
 *
 * A running timer is anchored to a wall-clock start, not decremented once per
 * interval. Android throttles JS timers when the screen is off, so a decrement
 * loop drifts and can lose whole minutes; `remainingMsAt` always recomputes
 * from the anchor and is therefore correct after any pause in ticks.
 */

export type FocusTimerPhase = "focus" | "break";
export type FocusTimerStatus = "idle" | "running" | "paused" | "finished";

export type FocusTimer = {
  phase: FocusTimerPhase;
  status: FocusTimerStatus;
  plannedMs: number;
  /** The remaining duration when the current run segment started. */
  remainingMs: number;
  elapsedMs: number;
  /** Wall clock when this run segment began; null unless running. */
  runStartedAt: number | null;
};

export const FOCUS_MINUTES_MIN = 5;
export const FOCUS_MINUTES_MAX = 180;
export const BREAK_MINUTES_MIN = 1;
export const BREAK_MINUTES_MAX = 60;
export const DEFAULT_FOCUS_MINUTES = 25;
export const DEFAULT_BREAK_MINUTES = 5;

export function clampFocusMinutes(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_FOCUS_MINUTES;
  return Math.min(
    FOCUS_MINUTES_MAX,
    Math.max(FOCUS_MINUTES_MIN, Math.round(value)),
  );
}

export function clampBreakMinutes(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_BREAK_MINUTES;
  return Math.min(BREAK_MINUTES_MAX, Math.max(BREAK_MINUTES_MIN, Math.round(value)));
}

function minutesToMs(minutes: number): number {
  return Math.round(minutes) * 60_000;
}

export function createTimer(
  phase: FocusTimerPhase,
  minutes: number,
): FocusTimer {
  const plannedMs = minutesToMs(
    phase === "focus" ? clampFocusMinutes(minutes) : clampBreakMinutes(minutes),
  );
  return {
    phase,
    status: "idle",
    plannedMs,
    remainingMs: plannedMs,
    elapsedMs: 0,
    runStartedAt: null,
  };
}

export function remainingMsAt(timer: FocusTimer, now: number): number {
  if (timer.status !== "running" || timer.runStartedAt === null) {
    return Math.max(0, timer.remainingMs);
  }
  return Math.max(0, timer.remainingMs - (now - timer.runStartedAt));
}

export function elapsedMsAt(timer: FocusTimer, now: number): number {
  if (timer.status === "running") {
    return Math.min(timer.plannedMs, timer.plannedMs - remainingMsAt(timer, now));
  }
  return Math.min(timer.plannedMs, Math.max(0, timer.elapsedMs));
}

export function startTimer(timer: FocusTimer, now: number): FocusTimer {
  if (timer.status === "running" || timer.status === "finished") return timer;
  return {
    ...timer,
    status: "running",
    remainingMs: Math.max(0, timer.remainingMs),
    runStartedAt: now,
  };
}

export function pauseTimer(timer: FocusTimer, now: number): FocusTimer {
  if (timer.status !== "running") return timer;
  const remainingMs = remainingMsAt(timer, now);
  return {
    ...timer,
    status: remainingMs === 0 ? "finished" : "paused",
    remainingMs,
    elapsedMs: timer.plannedMs - remainingMs,
    runStartedAt: null,
  };
}

/** Settle the state after a tick; completion is observed, never assumed. */
export function tickTimer(timer: FocusTimer, now: number): FocusTimer {
  if (timer.status !== "running") return timer;
  const remainingMs = remainingMsAt(timer, now);
  if (remainingMs > 0) return timer;
  return {
    ...timer,
    status: "finished",
    remainingMs: 0,
    elapsedMs: timer.plannedMs,
    runStartedAt: null,
  };
}

export function finishTimer(timer: FocusTimer, now: number): FocusTimer {
  return {
    ...timer,
    status: "finished",
    remainingMs: 0,
    elapsedMs: Math.min(timer.plannedMs, Math.max(0, elapsedMsAt(timer, now))),
    runStartedAt: null,
  };
}

export function resetTimer(
  timer: FocusTimer,
  phase: FocusTimerPhase,
  minutes: number,
): FocusTimer {
  return createTimer(phase, minutes);
}

export function timerProgress(timer: FocusTimer, now: number): number {
  if (timer.plannedMs <= 0) return 0;
  return Math.min(1, Math.max(0, elapsedMsAt(timer, now) / timer.plannedMs));
}

/** Whole seconds left, rounded up: a 0.2 s remainder still reads "00:01". */
export function remainingSeconds(timer: FocusTimer, now: number): number {
  return Math.ceil(remainingMsAt(timer, now) / 1000);
}

export function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function formatRemaining(timer: FocusTimer, now: number): string {
  return formatClock(remainingSeconds(timer, now));
}

/** Rounded minutes for the server's `actualMinutes`; never above 240. */
export function actualMinutesForElapsedMs(elapsedMs: number): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return 0;
  return Math.min(240, Math.round(elapsedMs / 60_000));
}
