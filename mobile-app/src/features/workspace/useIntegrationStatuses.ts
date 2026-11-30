import { useCallback, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";

import { isGcalApiConfigured, gcalApi } from "@/features/googleCalendar/gcalClient";
import { isApiConfigured, whatsappApi } from "@/features/whatsappGroups/client";
import { WhatsAppApiError } from "@/features/whatsappGroups/api";
import { decideCandidate } from "@/features/whatsappGroups/reviewActions";
import type { DecisionOutcome } from "@/features/whatsappGroups/reviewActions";
import type {
  GroupCandidateItem,
  LiveReviewMode,
} from "@/features/whatsappGroups/types";
import { deskApi, isDeskApiConfigured } from "@/features/deskCompanion/client";
import {
  deskIntegrationStatus,
  type DeskIntegrationStatus,
} from "@/features/deskCompanion/deskValues";
import type {
  GoogleStatus,
  WhatsAppStatus,
} from "@/features/workspace/registries";

export type IntegrationStatuses = {
  whatsapp: WhatsAppStatus | null;
  google: GoogleStatus | null;
  desk: DeskIntegrationStatus | null;
  /** Pending WhatsApp suggestions, ready for the Home review card. */
  review: GroupCandidateItem[];
  /** The live sync's saved mode, or null until the snapshot loads. */
  reviewMode: LiveReviewMode | null;
  /** One clock for every relative timestamp on the screen. */
  checkedAt: number;
  decideReview: (
    id: string,
    decision: "confirm" | "reject",
  ) => Promise<DecisionOutcome>;
  setReviewMode: (mode: LiveReviewMode) => Promise<{ error: string | null }>;
};

/**
 * The shared Home/More integration read: WhatsApp and Google Calendar are
 * fetched on focus, each independently, and a failed read becomes the honest
 * unknown state rather than a stale Connected badge.
 */
export function useIntegrationStatuses(): IntegrationStatuses {
  const [whatsapp, setWhatsapp] = useState<WhatsAppStatus | null>(null);
  const [google, setGoogle] = useState<GoogleStatus | null>(null);
  const [desk, setDesk] = useState<DeskIntegrationStatus | null>(null);
  const [checkedAt, setCheckedAt] = useState(0);
  const [review, setReview] = useState<GroupCandidateItem[]>([]);
  const [reviewMode, setReviewModeState] = useState<LiveReviewMode | null>(null);
  const reviewRef = useRef<GroupCandidateItem[]>([]);
  const modeRef = useRef<LiveReviewMode | null>(null);

  const applyReview = useCallback((next: GroupCandidateItem[]) => {
    reviewRef.current = next;
    setReview(next);
    setWhatsapp((current) =>
      current === null ? current : { ...current, pending: next.length },
    );
  }, []);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      const now = Date.now();
      setCheckedAt(now);

      if (!isApiConfigured) {
        setWhatsapp({
          configured: false,
          state: "unknown",
          pending: 0,
          lastSyncedAt: null,
          checkedAt: now,
        });
        applyReview([]);
        modeRef.current = null;
        setReviewModeState(null);
      } else {
        void whatsappApi
          .getSnapshot()
          .then((snapshot) => {
            if (!active) return;
            const stamps = snapshot.groups
              .map((group) => group.lastSyncedAt)
              .filter((value): value is string => value !== null)
              .sort();
            setWhatsapp({
              configured: true,
              state: snapshot.state,
              pending: snapshot.review.length,
              lastSyncedAt: stamps.length > 0 ? stamps[stamps.length - 1] : null,
              checkedAt: now,
            });
            applyReview(snapshot.review);
            modeRef.current = snapshot.reviewMode;
            setReviewModeState(snapshot.reviewMode);
          })
          .catch(() => {
            if (!active) return;
            setWhatsapp({
              configured: true,
              state: "unknown",
              pending: 0,
              lastSyncedAt: null,
              checkedAt: now,
            });
            applyReview([]);
            modeRef.current = null;
            setReviewModeState(null);
          });
      }

      if (!isGcalApiConfigured) {
        setGoogle({ configured: false, status: "not_configured", lastSyncedAt: null });
      } else {
        void gcalApi
          .getSnapshot()
          .then((snapshot) => {
            if (!active) return;
            setGoogle({
              configured: snapshot.configured,
              status: snapshot.status,
              lastSyncedAt: snapshot.lastSyncedAt,
            });
          })
          .catch(() => {
            if (!active) return;
            setGoogle({ configured: true, status: "unknown", lastSyncedAt: null });
          });
      }

      if (!isDeskApiConfigured) {
        setDesk(deskIntegrationStatus(null, { configured: false }));
      } else {
        void deskApi
          .getSnapshot()
          .then((snapshot) => {
            if (!active) return;
            setDesk(deskIntegrationStatus(snapshot, { configured: true }));
          })
          .catch(() => {
            if (!active) return;
            setDesk(
              deskIntegrationStatus(null, { configured: true, error: true }),
            );
          });
      }

      return () => {
        active = false;
      };
    }, [applyReview]),
  );

  const decideReview = useCallback(
    async (
      id: string,
      decision: "confirm" | "reject",
    ): Promise<DecisionOutcome> => {
      const outcome = await decideCandidate(
        whatsappApi,
        reviewRef.current,
        id,
        decision,
      );
      applyReview(outcome.review);
      return outcome;
    },
    [applyReview],
  );

  const setReviewMode = useCallback(
    async (mode: LiveReviewMode): Promise<{ error: string | null }> => {
      const previous = modeRef.current;
      modeRef.current = mode;
      setReviewModeState(mode);
      try {
        await whatsappApi.setReviewMode(mode);
        return { error: null };
      } catch (error) {
        modeRef.current = previous;
        setReviewModeState(previous);
        return {
          error:
            error instanceof WhatsAppApiError
              ? error.message
              : "Couldn't save the review mode. Try again.",
        };
      }
    },
    [],
  );

  return {
    whatsapp,
    google,
    desk,
    review,
    reviewMode,
    checkedAt,
    decideReview,
    setReviewMode,
  };
}
