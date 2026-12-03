import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";

import { WhatsAppApiError } from "../whatsappGroups/api";
import { isApiConfigured, peopleApi } from "./client";
import type { PersonPage } from "./types";

const SUMMARY_POLL_MS = 3_000;
const SUMMARY_POLLS = 10;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * One person's dossier: first page, older pages, and the on-demand summary.
 * A missing summary is requested once; a queued job is polled for a short,
 * bounded window instead of pretending to be live.
 */
export function usePerson(key: string) {
  const [page, setPage] = useState<PersonPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summaryBusy, setSummaryBusy] = useState(false);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const requestId = useRef(0);
  const mounted = useRef(true);
  const autoRequested = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(
    async (targetKey: string) => {
      if (!isApiConfigured) {
        setLoading(false);
        return;
      }
      const id = ++requestId.current;
      setLoading(true);
      try {
        const next = await peopleApi.getPerson(targetKey);
        if (!mounted.current || id !== requestId.current) return;
        setPage(next);
        setError(null);
      } catch (caught) {
        if (!mounted.current || id !== requestId.current) return;
        setError(
          caught instanceof WhatsAppApiError
            ? caught.message
            : "Couldn't load that person. Try again.",
        );
      } finally {
        if (mounted.current && id === requestId.current) setLoading(false);
      }
    },
    [],
  );

  useFocusEffect(
    useCallback(() => {
      if (key === "") return;
      void load(key);
    }, [key, load]),
  );

  const refresh = useCallback(() => load(key), [key, load]);

  const loadMore = useCallback(async () => {
    const current = page;
    if (current === null || current.nextCursor === null || loadingMore) return;
    setLoadingMore(true);
    try {
      const next = await peopleApi.getPerson(key, current.nextCursor);
      if (!mounted.current) return;
      setPage({
        ...current,
        profile: next.profile,
        summary: next.summary ?? current.summary,
        messages: [...current.messages, ...next.messages],
        nextCursor: next.nextCursor,
      });
    } catch (caught) {
      if (!mounted.current) return;
      setError(
        caught instanceof WhatsAppApiError
          ? caught.message
          : "Couldn't load older messages. Try again.",
      );
    } finally {
      if (mounted.current) setLoadingMore(false);
    }
  }, [key, loadingMore, page]);

  const requestSummary = useCallback(async () => {
    if (!isApiConfigured || summaryBusy || key === "") return;
    setSummaryBusy(true);
    setSummaryError(null);
    try {
      const status = await peopleApi.requestSummary(key);
      if (!mounted.current) return;
      if (status === "ready" || status === "unavailable") {
        await refresh();
        return;
      }
      for (let attempt = 0; attempt < SUMMARY_POLLS; attempt += 1) {
        await delay(SUMMARY_POLL_MS);
        if (!mounted.current) return;
        const next = await peopleApi.getPerson(key);
        if (!mounted.current) return;
        setPage(next);
        if (next.summary !== null && next.summary.status !== "pending") return;
      }
      if (mounted.current) {
        setSummaryError(
          "The summary is taking longer than usual. Refresh in a moment.",
        );
      }
    } catch (caught) {
      if (!mounted.current) return;
      setSummaryError(
        caught instanceof WhatsAppApiError
          ? caught.message
          : "Couldn't generate the summary. Try again.",
      );
    } finally {
      if (mounted.current) setSummaryBusy(false);
    }
  }, [key, refresh, summaryBusy]);

  useEffect(() => {
    if (page === null || page.summary !== null) return;
    if (autoRequested.current === key) return;
    autoRequested.current = key;
    void requestSummary();
  }, [key, page, requestSummary]);

  return {
    configured: isApiConfigured,
    page,
    loading,
    loadingMore,
    error,
    summaryBusy,
    summaryError,
    refresh,
    loadMore,
    requestSummary,
  };
}
