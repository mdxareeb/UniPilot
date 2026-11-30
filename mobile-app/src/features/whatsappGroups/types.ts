/**
 * The shape of `GET /api/integrations/whatsapp-groups` (see
 * `frontend/lib/data/groupSyncValues.ts` → `GroupSyncSnapshot`). The mobile app
 * never receives the QR (`qr` is always null for a Bearer caller).
 */
export const GROUP_SYNC_STATES = [
  "not_enabled",
  "disconnected",
  "starting",
  "bridge_offline",
  "qr_ready",
  "code_ready",
  "connected",
  "disconnecting",
  "error",
] as const;

export type GroupSyncState = (typeof GROUP_SYNC_STATES)[number];

/**
 * The live sync's review modes (`whatsapp_sessions.review_mode`).
 * `manual` waits on everything; `balanced` adds confident items and reviews
 * the uncertain ones; `automatic` adds every safe item.
 */
export const LIVE_REVIEW_MODES = ["manual", "balanced", "automatic"] as const;
export type LiveReviewMode = (typeof LIVE_REVIEW_MODES)[number];

export const LIVE_REVIEW_MODE_LABELS: Record<LiveReviewMode, string> = {
  manual: "Ask me first",
  balanced: "Review uncertain",
  automatic: "Auto-add",
};

export function parseLiveReviewMode(value: unknown): LiveReviewMode {
  return (LIVE_REVIEW_MODES as readonly string[]).includes(value as string)
    ? (value as LiveReviewMode)
    : "balanced";
}

export type MonitoredGroupItem = {
  id: string;
  name: string;
  active: boolean;
  activatedAt: string | null;
  lastSyncedAt: string | null;
};

export type GroupCandidateItem = {
  id: string;
  title: string;
  kind: "task" | "event";
  typeLabel: string;
  whenLabel: string | null;
  allDay: boolean;
  sender: string;
  messageText: string;
  confidencePercent: number | null;
  subjectName: string | null;
  proposedSubjectName: string | null;
  groupName: string | null;
};

export type GroupSyncSnapshot = {
  state: GroupSyncState;
  lastError: string | null;
  pairing: { code: string; expiresAt: string } | null;
  groups: MonitoredGroupItem[];
  review: GroupCandidateItem[];
  reviewMode: LiveReviewMode;
};

export const EMPTY_SNAPSHOT: GroupSyncSnapshot = {
  state: "disconnected",
  lastError: null,
  pairing: null,
  groups: [],
  review: [],
  reviewMode: "balanced",
};
