import { useCallback, useEffect, useState } from "react";
import { AppState } from "react-native";

import { dndControl } from "@unipilot/dnd-control";

/**
 * Priority-only Do Not Disturb for the duration of a focus session.
 *
 * The native module saves the previous interruption filter before switching,
 * so this hook only has to decide when to enable/restore and tell the truth
 * when Notification Policy Access is missing. It never fakes success: without
 * access the focus timer still runs and the screen offers the Android settings
 * link.
 */
export function usePriorityDnd(active: boolean) {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [hasAccess, setHasAccess] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const checkAccess = useCallback(async () => {
    if (dndControl === null) {
      setAvailable(false);
      setHasAccess(false);
      return;
    }
    setAvailable(true);
    try {
      setHasAccess(await dndControl.hasPolicyAccess());
    } catch {
      setAvailable(false);
      setHasAccess(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      void checkAccess();
    }, 0);
    return () => clearTimeout(timer);
  }, [checkAccess]);

  /**
   * Clear a filter left behind by a process death during an earlier session.
   * `restoreDnd` only acts when a saved previous filter exists, so a normal
   * launch is a no-op.
   */
  useEffect(() => {
    const timer = setTimeout(() => {
      if (dndControl !== null) {
        void dndControl.restoreDnd().catch(() => undefined);
      }
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void checkAccess();
    });
    return () => subscription.remove();
  }, [checkAccess]);

  useEffect(() => {
    if (!active || available !== true || !hasAccess || dndControl === null) {
      return;
    }
    let cancelled = false;
    void dndControl
      .enablePriorityDnd()
      .then(async (enabled) => {
        if (cancelled) {
          await dndControl?.restoreDnd().catch(() => undefined);
          return;
        }
        if (!enabled) {
          setHasAccess(false);
          setError(
            "Android didn't allow Priority-only DND. Allow Notification Policy Access, then try again.",
          );
        } else {
          setError(null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError("Android didn't allow Priority-only DND for this session.");
        }
      });

    return () => {
      cancelled = true;
      // restoreDnd is a no-op unless enablePriorityDnd saved a filter.
      void dndControl?.restoreDnd().catch(() => undefined);
    };
  }, [active, available, hasAccess]);

  const requestAccess = useCallback(async () => {
    if (dndControl === null) return;
    try {
      await dndControl.openPolicyAccessSettings();
    } catch {
      setError("Couldn't open Android's DND settings. Open Settings → Apps → Special access.");
    }
  }, []);

  return {
    /** null while the native module is being checked. */
    available,
    hasAccess,
    error,
    requestAccess,
    recheck: checkAccess,
  };
}
