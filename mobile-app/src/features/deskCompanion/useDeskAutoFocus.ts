import { useEffect, useRef } from "react";
import { AppState } from "react-native";
import { useRouter } from "expo-router";

import { readActiveFocusSession } from "./client";

const POLL_MS = 10_000;

/**
 * Foreground bridge between the board's hotspot auto-start and the phone's
 * Focus screen. The board writes an active `wifi_hotspot` session through the
 * device API; this watcher notices it and opens Focus in resume mode, where the
 * existing timer and Priority-only DND hook take over.
 *
 * Android does not allow an app to open a screen or change DND while it is in
 * the background, so this deliberately runs only while the app is active.
 * The board's device summary and session rows remain authoritative.
 */
export function useDeskAutoFocus() {
  const router = useRouter();
  const handled = useRef<string | null>(null);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setInterval> | null = null;

    const check = async () => {
      if (!alive || AppState.currentState !== "active") return;
      const session = await readActiveFocusSession();
      if (!alive || session === null) return;
      if (session.triggerSource !== "wifi_hotspot") return;
      if (handled.current === session.clientSessionUuid) return;
      try {
        router.navigate({
          pathname: "/tools/focus",
          params: { resume: "1" },
        });
        // Mark handled only after a successful navigation attempt; a router
        // that is not mounted yet must not swallow the board's session.
        handled.current = session.clientSessionUuid;
      } catch {
        // Retry on the next poll.
      }
    };

    const start = () => {
      if (timer !== null) return;
      void check();
      timer = setInterval(() => void check(), POLL_MS);
    };
    const stop = () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };

    // Start regardless of the initial AppState value: Android can report
    // "unknown" before the first change event, and a missed start would leave
    // the watcher idle for the rest of the process lifetime.
    start();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") start();
      else stop();
    });

    return () => {
      alive = false;
      stop();
      subscription.remove();
    };
  }, [router]);
}
