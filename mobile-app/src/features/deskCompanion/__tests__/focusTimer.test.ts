import {
  actualMinutesForElapsedMs,
  clampBreakMinutes,
  clampFocusMinutes,
  createTimer,
  elapsedMsAt,
  finishTimer,
  formatClock,
  formatRemaining,
  pauseTimer,
  remainingMsAt,
  remainingSeconds,
  resetTimer,
  startTimer,
  tickTimer,
  timerProgress,
} from "../focusTimer";

describe("focus timer", () => {
  it("anchors a running timer to the clock", () => {
    const timer = startTimer(createTimer("focus", 25), 1_000);
    expect(remainingMsAt(timer, 1_000)).toBe(25 * 60_000);
    expect(remainingMsAt(timer, 61_000)).toBe(24 * 60_000);
    expect(remainingSeconds(timer, 61_000)).toBe(1_440);
    expect(formatRemaining(timer, 61_000)).toBe("24:00");
    expect(progressOf(timer, 61_000)).toBeCloseTo(1 / 25);
  });

  it("does not drift when ticks are missed", () => {
    const timer = startTimer(createTimer("focus", 5), 0);
    // No ticks between 0 and 120 s: the remaining time is still exact.
    expect(formatRemaining(timer, 120_000)).toBe("03:00");
    expect(remainingSeconds(timer, 120_500)).toBe(180);
  });

  it("pauses without losing or gaining time", () => {
    const running = startTimer(createTimer("focus", 25), 0);
    const paused = pauseTimer(running, 90_000);
    expect(paused.status).toBe("paused");
    expect(paused.remainingMs).toBe(23.5 * 60_000);
    expect(elapsedMsAt(paused, 999_999)).toBe(90_000);
    expect(tickTimer(paused, 999_999)).toBe(paused);

    const resumed = startTimer(paused, 200_000);
    expect(formatRemaining(resumed, 260_000)).toBe("22:30");
  });

  it("finishes only when the clock says so", () => {
    const timer = startTimer(createTimer("focus", 5), 0);
    expect(tickTimer(timer, 299_999).status).toBe("running");
    const finished = tickTimer(timer, 300_000);
    expect(finished.status).toBe("finished");
    expect(finished.remainingMs).toBe(0);
    expect(finished.elapsedMs).toBe(300_000);
    expect(progressOf(finished, 500_000)).toBe(1);
    // A finished timer cannot be restarted by a stray tick.
    expect(startTimer(finished, 500_000)).toBe(finished);
  });

  it("finishes early with the elapsed time, not the full plan", () => {
    const timer = startTimer(createTimer("focus", 25), 0);
    const finished = finishTimer(timer, 10 * 60_000);
    expect(finished.status).toBe("finished");
    expect(finished.elapsedMs).toBe(10 * 60_000);
    expect(finished.remainingMs).toBe(0);
  });

  it("resets between phases and clamps durations", () => {
    const timer = resetTimer(createTimer("focus", 25), "break", 5);
    expect(timer.phase).toBe("break");
    expect(timer.status).toBe("idle");
    expect(timer.plannedMs).toBe(5 * 60_000);
    expect(clampFocusMinutes(1)).toBe(5);
    expect(clampFocusMinutes(999)).toBe(180);
    expect(clampBreakMinutes(0)).toBe(1);
    expect(clampBreakMinutes(120)).toBe(60);
    expect(clampFocusMinutes(Number.NaN)).toBe(25);
  });
});

describe("clock formatting", () => {
  it("renders mm:ss and long sessions", () => {
    expect(formatClock(0)).toBe("00:00");
    expect(formatClock(59)).toBe("00:59");
    expect(formatClock(1_500)).toBe("25:00");
    expect(formatClock(3_661)).toBe("61:01");
    expect(formatClock(-10)).toBe("00:00");
  });

  it("rounds whole seconds up so the last second is visible", () => {
    const timer = startTimer(createTimer("focus", 5), 0);
    expect(remainingSeconds(timer, 299_100)).toBe(1);
    expect(formatRemaining(timer, 299_900)).toBe("00:01");
  });
});

describe("actual minutes", () => {
  it("rounds to the nearest minute and caps at 240", () => {
    expect(actualMinutesForElapsedMs(0)).toBe(0);
    expect(actualMinutesForElapsedMs(-50)).toBe(0);
    expect(actualMinutesForElapsedMs(29_000)).toBe(0);
    expect(actualMinutesForElapsedMs(30_000)).toBe(1);
    expect(actualMinutesForElapsedMs(25 * 60_000)).toBe(25);
    expect(actualMinutesForElapsedMs(24 * 60_000 + 31_000)).toBe(25);
    expect(actualMinutesForElapsedMs(999 * 60_000)).toBe(240);
  });
});

function progressOf(
  timer: ReturnType<typeof createTimer>,
  now: number,
): number {
  return timerProgress(timer, now);
}
