import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";

import { AiProviderApiError } from "./api";
import { aiProviderApi, isAiProviderApiConfigured } from "./client";
import type { AiKeyStatus, SaveAiKeyInput } from "./types";

function messageOf(error: unknown, fallback: string): string {
  return error instanceof AiProviderApiError ? error.message : fallback;
}

export function useAiProvider() {
  const [status, setStatus] = useState<AiKeyStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    return () => {
      mounted.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    if (!isAiProviderApiConfigured) {
      setStatus({ configured: false });
      setLoading(false);
      return;
    }
    try {
      const next = await aiProviderApi.get();
      if (!mounted.current) return;
      setStatus(next);
      setError(null);
    } catch (caught) {
      if (!mounted.current) return;
      setStatus({ configured: false });
      setError(messageOf(caught, "Couldn't load your AI key."));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );

  const save = useCallback(async (input: SaveAiKeyInput): Promise<boolean> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await aiProviderApi.save(input);
      if (!mounted.current) return false;
      setStatus(next);
      setNotice("Key verified and saved.");
      return true;
    } catch (caught) {
      if (mounted.current) {
        setError(messageOf(caught, "Couldn't save your AI key."));
      }
      return false;
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, []);

  const toggle = useCallback(async (enabled: boolean): Promise<void> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await aiProviderApi.setEnabled(enabled);
      if (mounted.current) setStatus(next);
    } catch (caught) {
      if (mounted.current) {
        setError(messageOf(caught, "Couldn't update your AI key."));
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, []);

  const remove = useCallback(async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await aiProviderApi.remove();
      if (!mounted.current) return;
      setStatus(next);
      setNotice("Key removed. Ask AI uses UniPilot's Gemini quota again.");
    } catch (caught) {
      if (mounted.current) {
        setError(messageOf(caught, "Couldn't remove your AI key."));
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, []);

  return {
    configured: isAiProviderApiConfigured,
    status,
    loading,
    busy,
    error,
    notice,
    refresh,
    save,
    toggle,
    remove,
    clearMessages: () => {
      setError(null);
      setNotice(null);
    },
  };
}
