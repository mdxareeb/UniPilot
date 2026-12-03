import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";

import { WhatsAppApiError } from "../whatsappGroups/api";
import { isApiConfigured, peopleApi } from "./client";
import type { PersonListItem } from "./types";

/**
 * The People screen's search: recent people when the query is empty, a 250 ms
 * debounce while typing, and stale responses dropped by request id.
 */
export function usePeople() {
  const [query, setQuery] = useState("");
  const [people, setPeople] = useState<PersonListItem[]>([]);
  const [loading, setLoading] = useState(isApiConfigured);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(async (value: string) => {
    if (!isApiConfigured) {
      setLoading(false);
      return;
    }
    const id = ++requestId.current;
    setLoading(true);
    try {
      const next = await peopleApi.getPeople(value);
      if (!mounted.current || id !== requestId.current) return;
      setPeople(next);
      setError(null);
    } catch (caught) {
      if (!mounted.current || id !== requestId.current) return;
      setError(
        caught instanceof WhatsAppApiError
          ? caught.message
          : "Couldn't load people. Try again.",
      );
    } finally {
      if (mounted.current && id === requestId.current) setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (!isApiConfigured) return undefined;
      const delay = query.trim() === "" ? 0 : 250;
      const timer = setTimeout(() => void load(query), delay);
      return () => clearTimeout(timer);
    }, [query, load]),
  );

  const refresh = useCallback(() => load(query), [load, query]);

  return {
    configured: isApiConfigured,
    query,
    setQuery,
    people,
    loading,
    error,
    refresh,
  };
}
