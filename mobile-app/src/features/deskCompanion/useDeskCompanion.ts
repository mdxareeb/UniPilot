import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";

import { DeskApiError, DESK_API_COPY } from "./api";
import { deskApi, isDeskApiConfigured } from "./client";
import type {
  DeskDevice,
  DeskDevicePatch,
  DeskSnapshot,
  FocusSessionDraft,
  PairBoardResult,
  RecordSessionResult,
} from "./types";

export type DeskController = {
  snapshot: DeskSnapshot | null;
  loading: boolean;
  refreshing: boolean;
  /** Why the list is unavailable; null when the last read succeeded. */
  error: string | null;
  configured: boolean;
  refresh: (options?: { quiet?: boolean }) => Promise<void>;
  pairBoard: (input: {
    deviceUid: string;
    name: string;
    firmwareVersion: string | null;
  }) => Promise<{ result: PairBoardResult | null; error: string | null }>;
  updateDevice: (
    id: string,
    patch: DeskDevicePatch,
  ) => Promise<{ device: DeskDevice | null; error: string | null }>;
  unpair: (id: string) => Promise<string | null>;
  recordSession: (draft: FocusSessionDraft) => Promise<{
    result: RecordSessionResult | null;
    error: string | null;
    activeSessionId: string | null;
  }>;
};

function copyFor(error: unknown): string {
  if (error instanceof DeskApiError) return error.message;
  return DESK_API_COPY.SERVER;
}

/**
 * One Desk read for both screens: refreshed on focus, updated in place after a
 * settings write or unpair, and honest about an unconfigured build.
 */
export function useDeskCompanion(): DeskController {
  const [snapshot, setSnapshot] = useState<DeskSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  const hasSnapshot = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refresh = useCallback(async (options: { quiet?: boolean } = {}) => {
    if (!isDeskApiConfigured) {
      setSnapshot(null);
      setLoading(false);
      setError(DESK_API_COPY.UNCONFIGURED);
      return;
    }
    if (options.quiet !== true) setLoading(true);
    setRefreshing(true);
    try {
      const next = await deskApi.getSnapshot();
      if (!mounted.current) return;
      hasSnapshot.current = true;
      setSnapshot(next);
      setError(null);
    } catch (caught) {
      if (!mounted.current) return;
      setError(copyFor(caught));
    } finally {
      if (mounted.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void refresh({ quiet: hasSnapshot.current });
    }, [refresh]),
  );

  const pairBoard = useCallback<DeskController["pairBoard"]>(async (input) => {
    if (!isDeskApiConfigured) {
      return { result: null, error: DESK_API_COPY.UNCONFIGURED };
    }
    try {
      const result = await deskApi.pairBoard(input);
      return { result, error: null };
    } catch (caught) {
      return { result: null, error: copyFor(caught) };
    }
  }, []);

  const updateDevice = useCallback<DeskController["updateDevice"]>(async (id, patch) => {
    try {
      const device = await deskApi.updateDevice(id, patch);
      if (mounted.current) {
        setSnapshot((current) =>
          current === null
            ? current
            : {
                ...current,
                devices: current.devices.map((row) =>
                  row.id === id
                    ? {
                        ...device,
                        // The PATCH view doesn't join token state; preserve the
                        // prefix the last full read showed.
                        tokenPrefix: device.tokenPrefix ?? row.tokenPrefix,
                        lastTokenUsedAt:
                          device.lastTokenUsedAt ?? row.lastTokenUsedAt,
                      }
                    : row,
                ),
              },
        );
      }
      return { device, error: null };
    } catch (caught) {
      return { device: null, error: copyFor(caught) };
    }
  }, []);

  const unpair = useCallback(async (id: string): Promise<string | null> => {
    try {
      await deskApi.deleteDevice(id);
      if (mounted.current) {
        setSnapshot((current) =>
          current === null
            ? current
            : {
                ...current,
                devices: current.devices.filter((row) => row.id !== id),
              },
        );
      }
      return null;
    } catch (caught) {
      return copyFor(caught);
    }
  }, []);

  const recordSession = useCallback<DeskController["recordSession"]>(async (draft) => {
    try {
      const result = await deskApi.recordSession(draft);
      return { result, error: null, activeSessionId: null };
    } catch (caught) {
      return {
        result: null,
        error: copyFor(caught),
        activeSessionId: caught instanceof DeskApiError ? caught.activeSessionId : null,
      };
    }
  }, []);

  return {
    snapshot,
    loading,
    refreshing,
    error,
    configured: isDeskApiConfigured,
    refresh,
    pairBoard,
    updateDevice,
    unpair,
    recordSession,
  };
}
