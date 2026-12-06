import { useCallback, useState } from "react";
import { useFocusEffect } from "expo-router";

import {
  decideCandidate,
  type DecisionOutcome,
} from "@/features/whatsappGroups/reviewActions";
import type {
  GroupCandidateItem,
  LiveReviewMode,
} from "@/features/whatsappGroups/types";
import { WhatsAppApiError } from "@/features/whatsappGroups/api";
import { isApiConfigured, whatsappApi } from "@/features/whatsappGroups/client";

/**
 * The pending live-group suggestions, read through the Bearer API once per
 * focus. Empty (not an error) when the API is not configured or the server is
 * unreachable: the Tasks screen simply has no review queue then.
 */
export function useReviewQueue() {
  const [items, setItems] = useState<GroupCandidateItem[] | null>(null);
  const [reviewMode, setReviewModeState] = useState<LiveReviewMode | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!isApiConfigured) {
      setItems([]);
      setReviewModeState(null);
      setError(null);
      return;
    }
    try {
      const snapshot = await whatsappApi.getSnapshot();
      setItems(snapshot.review);
      setReviewModeState(snapshot.reviewMode);
      setError(null);
    } catch {
      setItems([]);
      setReviewModeState(null);
      setError("Couldn't load WhatsApp suggestions.");
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );

  const decide = useCallback(
    async (id: string, decision: "confirm" | "reject"): Promise<DecisionOutcome> => {
      const current = items ?? [];
      const outcome = await decideCandidate(whatsappApi, current, id, decision);
      setItems(outcome.review);
      return outcome;
    },
    [items],
  );

  const setReviewMode = useCallback(
    async (mode: LiveReviewMode): Promise<{ error: string | null }> => {
      const previous = reviewMode;
      setReviewModeState(mode);
      try {
        await whatsappApi.setReviewMode(mode);
        return { error: null };
      } catch (caught) {
        setReviewModeState(previous);
        return {
          error:
            caught instanceof WhatsAppApiError
              ? caught.message
              : "Couldn't save the review mode. Try again.",
        };
      }
    },
    [reviewMode],
  );

  return {
    items,
    count: items?.length ?? 0,
    error,
    reviewMode,
    setReviewMode,
    refresh,
    decide,
  };
}
