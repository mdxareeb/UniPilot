import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import * as Crypto from "expo-crypto";

import { DeskApiError, DESK_API_COPY } from "./api";
import { deskApi, isDeskApiConfigured, readActiveFocusSession } from "./client";
import {
  actualMinutesForElapsedMs,
  clampBreakMinutes,
  clampFocusMinutes,
  createTimer,
  elapsedMsAt,
  finishTimer,
  pauseTimer,
  remainingSeconds,
  resetTimer,
  startTimer,
  tickTimer,
  timerProgress,
  type FocusTimer,
  type FocusTimerPhase,
} from "./focusTimer";
import type { ActiveFocusSession } from "./types";

type SessionIdentity = {
  clientSessionUuid: string;
  plannedMinutes: number;
  startedAt: string;
};

function copyFor(error: unknown): string {
  if (error instanceof DeskApiError) return error.message;
  return DESK_API_COPY.SERVER;
}

/**
 * The focus session controller.
 *
 * A focus block writes `active` before the countdown starts, then settles the
 * same `clientSessionUuid` as completed/abandoned. The timer is wall-clock
 * anchored, so Android's throttled ticks cannot shorten a session. If the app
 * is killed, the server's one-active row is recoverable through the owner RLS
 * read and the same idempotency key.
 */
export function useFocusSession(options: {
  initialFocusMinutes: number;
  initialBreakMinutes: number;
  deviceId: string | null;
  /** Called after a session settles successfully (refresh today's minutes). */
  onSaved?: () => void;
}) {
  const { initialFocusMinutes, initialBreakMinutes, deviceId, onSaved } = options;
  const [mode, setMode] = useState<FocusTimerPhase>("focus");
  const [selectedFocus, setSelectedFocus] = useState(() =>
    clampFocusMinutes(initialFocusMinutes),
  );
  const [timer, setTimer] = useState<FocusTimer>(() =>
    createTimer("focus", initialFocusMinutes),
  );
  const [now, setNow] = useState(() => Date.now());
  const [session, setSession] = useState<SessionIdentity | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [canResume, setCanResume] = useState(false);
  const settling = useRef(false);

  useEffect(() => {
    if (timer.status !== "running") return;
    const interval = setInterval(() => {
      const at = Date.now();
      setNow(at);
      setTimer((current) => tickTimer(current, at));
    }, 500);
    return () => clearInterval(interval);
  }, [timer.status]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      const at = Date.now();
      setNow(at);
      setTimer((current) => tickTimer(current, at));
    });
    return () => subscription.remove();
  }, []);

  const start = useCallback(async () => {
    if (busy || timer.status === "running" || timer.status === "finished") return;
    setError(null);
    setNotice(null);
    setCanResume(false);

    if (mode === "break") {
      setTimer((current) => startTimer(current, Date.now()));
      setNow(Date.now());
      return;
    }

    if (timer.status === "paused") {
      setTimer((current) => startTimer(current, Date.now()));
      setNow(Date.now());
      return;
    }

    if (!isDeskApiConfigured) {
      setError(DESK_API_COPY.UNCONFIGURED);
      return;
    }

    setBusy(true);
    const startedAtMs = Date.now();
    const draftUuid = Crypto.randomUUID();
    const startedAt = new Date(startedAtMs).toISOString();
    try {
      await deskApi.recordSession({
        clientSessionUuid: draftUuid,
        plannedMinutes: selectedFocus,
        status: "active",
        startedAt,
        endedAt: null,
        actualMinutes: null,
        deviceId: deviceId,
      });
      setSession({
        clientSessionUuid: draftUuid,
        plannedMinutes: selectedFocus,
        startedAt,
      });
      setTimer((current) => startTimer(current, startedAtMs));
      setNow(startedAtMs);
    } catch (caught) {
      setError(copyFor(caught));
      if (caught instanceof DeskApiError && caught.kind === "active_conflict") {
        setCanResume(true);
      }
    } finally {
      setBusy(false);
    }
  }, [busy, mode, deviceId, selectedFocus, timer.status]);

  const pause = useCallback(() => {
    const at = Date.now();
    setNow(at);
    setTimer((current) => pauseTimer(current, at));
  }, []);

  const resume = useCallback(() => {
    const at = Date.now();
    setNow(at);
    setTimer((current) => startTimer(current, at));
  }, []);

  const settle = useCallback(
    async (finalStatus: "completed" | "abandoned") => {
      if (settling.current) return;
      if (session === null) {
        setTimer((current) => resetTimer(current, "focus", selectedFocus));
        setMode("focus");
        return;
      }

      settling.current = true;
      setBusy(true);
      setError(null);
      const at = Date.now();
      const base = finalStatus === "completed" ? finishTimer(timer, at) : timer;
      const actualMinutes = actualMinutesForElapsedMs(elapsedMsAt(base, at));
      try {
        await deskApi.recordSession({
          clientSessionUuid: session.clientSessionUuid,
          plannedMinutes: session.plannedMinutes,
          status: finalStatus,
          startedAt: session.startedAt,
          endedAt: new Date(at).toISOString(),
          actualMinutes,
          // Never re-assert device ownership while settling: the active row
          // already carries it, and an unpair mid-session must not strand the
          // session as active forever.
          deviceId: null,
        });
        setSession(null);
        setNotice(
          finalStatus === "completed"
            ? "Focus session saved."
            : "Session discarded; it doesn't count toward today's focus.",
        );
        onSaved?.();
        if (finalStatus === "completed") {
          setTimer((current) => finishTimer(current, at));
        } else {
          setMode("focus");
          setTimer(resetTimer(timer, "focus", selectedFocus));
        }
      } catch (caught) {
        setError(copyFor(caught));
      } finally {
        settling.current = false;
        setBusy(false);
      }
    },
    [onSaved, selectedFocus, session, timer],
  );

  /**
   * Complete a finished focus timer exactly once. The effect is keyed on the
   * finished state, and `settling` guards the overlapping render that follows
   * the first save.
   */
  useEffect(() => {
    if (
      timer.status === "finished" &&
      mode === "focus" &&
      session !== null &&
      !settling.current
    ) {
      void settle("completed");
    }
  }, [mode, session, settle, timer.status]);

  const complete = useCallback(async () => {
    if (mode === "break") {
      setTimer((current) => finishTimer(current, Date.now()));
      setNotice("Break over. Start another focus block when you're ready.");
      return;
    }
    if (session === null) {
      setError("That session isn't saved yet. Start a focus block first.");
      return;
    }
    if (timer.status !== "finished") {
      const at = Date.now();
      setTimer((current) => finishTimer(current, at));
      setNow(at);
      return;
    }
    // A previous save failed; the finished timer is still holding the session.
    await settle("completed");
  }, [mode, session, settle, timer.status]);

  const abandon = useCallback(async () => {
    if (mode === "break") {
      setMode("focus");
      setTimer(createTimer("focus", selectedFocus));
      setNotice(null);
      return;
    }
    await settle("abandoned");
  }, [mode, selectedFocus, settle]);

  const reset = useCallback(() => {
    if (session !== null) return;
    setMode("focus");
    setTimer(createTimer("focus", selectedFocus));
    setNow(Date.now());
    setNotice(null);
    setError(null);
  }, [selectedFocus, session]);

  const startBreak = useCallback(() => {
    if (session !== null) return;
    const minutes = clampBreakMinutes(initialBreakMinutes);
    setMode("break");
    setTimer((current) =>
      startTimer(resetTimer(current, "break", minutes), Date.now()),
    );
    setNow(Date.now());
    setNotice(null);
    setError(null);
  }, [initialBreakMinutes, session]);

  const chooseFocusMinutes = useCallback(
    (minutes: number) => {
      if (mode !== "focus" || timer.status !== "idle") return;
      const value = clampFocusMinutes(minutes);
      setSelectedFocus(value);
      setTimer(createTimer("focus", value));
      setNow(Date.now());
    },
    [mode, timer.status],
  );

  const recoverActive = useCallback(async (): Promise<boolean> => {
    const active: ActiveFocusSession | null = await readActiveFocusSession();
    if (active === null) {
      setError("No running session was found. Start a new one.");
      setCanResume(false);
      return false;
    }
    const startedAtMs = Date.parse(active.startedAt);
    const elapsed = Math.max(0, Date.now() - startedAtMs);
    const plannedMs = active.plannedMinutes * 60_000;
    const remaining = Math.max(0, plannedMs - elapsed);
    setMode("focus");
    setSelectedFocus(clampFocusMinutes(active.plannedMinutes));
    setSession({
      clientSessionUuid: active.clientSessionUuid,
      plannedMinutes: active.plannedMinutes,
      startedAt: active.startedAt,
    });
    setTimer({
      ...createTimer("focus", active.plannedMinutes),
      status: remaining > 0 ? "running" : "finished",
      remainingMs: remaining,
      elapsedMs: Math.min(plannedMs, elapsed),
      runStartedAt: remaining > 0 ? Date.now() : null,
    });
    setNow(Date.now());
    setError(null);
    setCanResume(false);
    setNotice(
      remaining > 0
        ? "Resumed the session that was already running."
        : "That session's time was already up; saving it now.",
    );
    return true;
  }, []);

  return {
    mode,
    timer,
    now,
    session,
    busy,
    error,
    notice,
    canResume,
    selectedFocus,
    remainingSec: remainingSeconds(timer, now),
    elapsedSec: Math.floor(elapsedMsAt(timer, now) / 1000),
    progress: timerProgress(timer, now),
    start,
    pause,
    resume,
    complete,
    abandon,
    reset,
    startBreak,
    chooseFocusMinutes,
    recoverActive,
  };
}
