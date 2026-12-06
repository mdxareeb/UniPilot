import { useState } from "react";
import { Pressable, View } from "react-native";
import { useRouter } from "expo-router";
import { ChevronLeft, ChevronRight, Users } from "lucide-react-native";

import { AppText } from "@/components/AppText";
import { Card } from "@/components/ui/Card";
import { StatusPill, type StatusTone } from "@/components/ui/StatusPill";
import { AppButton } from "@/components/ui/AppButton";
import { Notice } from "@/components/Notice";
import { PageHeading } from "@/components/PageHeading";
import { Screen } from "@/components/Screen";
import { Surface } from "@/components/Surface";
import { GroupsCard } from "@/features/whatsappGroups/GroupsCard";
import { PairingCodeCard } from "@/features/whatsappGroups/PairingCodeCard";
import { PhoneLinkForm } from "@/features/whatsappGroups/PhoneLinkForm";
import { ReviewCard } from "@/features/whatsappGroups/ReviewCard";
import { ReviewModePicker } from "@/features/whatsappGroups/ReviewModePicker";
import { reviewPreview } from "@/features/whatsappGroups/reviewPreview";
import { effectiveView } from "@/features/whatsappGroups/stateView";
import { useGroupSync } from "@/features/whatsappGroups/useGroupSync";
import { MotionEnter } from "@/motion/MotionEnter";
import { useTheme } from "@/theme/ThemeProvider";

const SECTION_LABEL = { marginBottom: 8 } as const;

/**
 * WhatsApp groups (More → Integrations). Link with a pairing code, switch
 * college groups on, and review suggestions. The phone never needs a QR: the
 * code is typed (or pasted) into WhatsApp > Linked devices > Link with phone
 * number.
 */
export default function WhatsAppGroupsScreen() {
  const theme = useTheme();
  const router = useRouter();
  const sync = useGroupSync();
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);
  const [disconnectBusy, setDisconnectBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [reviewExpanded, setReviewExpanded] = useState(false);

  const snapshot = sync.snapshot;
  const view = snapshot === null ? null : effectiveView(snapshot);
  const reviewItems = snapshot?.review ?? [];
  const visibleReview = reviewPreview(reviewItems, reviewExpanded);

  const stateTone: StatusTone =
    snapshot?.state === "connected"
      ? "solid"
      : snapshot?.state === "error"
        ? "danger"
        : snapshot?.state === "code_ready" ||
            snapshot?.state === "qr_ready" ||
            snapshot?.state === "starting" ||
            snapshot?.state === "disconnecting"
          ? "warning"
          : "outline";

  const onDisconnect = async () => {
    setDisconnectBusy(true);
    setActionError(null);
    const result = await sync.disconnect();
    setDisconnectBusy(false);
    setConfirmingDisconnect(false);
    if (result.error !== null) setActionError(result.error);
    else setNotice(result.notice ?? null);
  };

  return (
    <Screen>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Back to More"
        onPress={() => router.back()}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: theme.spacing.xs,
          alignSelf: "flex-start",
        }}
      >
        <ChevronLeft size={16} color={theme.colors.mutedForeground} />
        <AppText variant="label" color={theme.colors.mutedForeground}>
          More
        </AppText>
      </Pressable>

      <PageHeading
        eyebrow="Integrations"
        title="WhatsApp groups"
        description="Deadlines, exams and files from your college groups, sorted by subject."
      />

      {!sync.configured ? (
        <MotionEnter index={1}>
          <Notice tone="error">
            This build isn&apos;t connected to the UniPilot server (no API address), so
            WhatsApp groups can&apos;t load.
          </Notice>
        </MotionEnter>
      ) : snapshot === null || view === null ? (
        <MotionEnter index={1}>
          {sync.loadError !== null ? (
            <View style={{ gap: theme.spacing.sm }}>
              <Notice tone="error">{sync.loadError}</Notice>
              <AppButton
                label="Try again"
                variant="secondary"
                onPress={() => void sync.refresh()}
                style={{ alignSelf: "stretch" }}
              />
            </View>
          ) : (
            <AppText variant="mono" color={theme.colors.mutedForeground}>
              Loading…
            </AppText>
          )}
        </MotionEnter>
      ) : (
        <>
          <MotionEnter index={1}>
            <Surface
              fill="solid"
              elevation="raised"
              radius="card"
              padding={theme.spacing.xl}
              style={{ gap: theme.spacing.md }}
            >
              <StatusPill label={view.badge} tone={stateTone} dot />
              <AppText variant="headlineMd">{view.title}</AppText>
              <AppText variant="bodyMd" color={theme.colors.mutedForeground}>
                {view.body}
              </AppText>
              {view.showPhoneForm ? (
                <PhoneLinkForm onSubmit={sync.link} lastError={snapshot.lastError} />
              ) : null}
              {view.showDisconnect ? (
                confirmingDisconnect ? (
                  <View style={{ gap: theme.spacing.sm }}>
                    <AppText variant="bodyMd">
                      {snapshot.state === "connected"
                        ? "Disconnect WhatsApp? Captured message text is deleted. Tasks, events and files already saved stay."
                        : "Cancel this link?"}
                    </AppText>
                    <View style={{ flexDirection: "row", gap: theme.spacing.sm }}>
                      <AppButton
                        label={disconnectBusy ? "Working…" : view.disconnectLabel}
                        variant="destructive"
                        size="sm"
                        disabled={disconnectBusy}
                        onPress={() => void onDisconnect()}
                      />
                      <AppButton
                        label="Keep"
                        variant="secondary"
                        size="sm"
                        disabled={disconnectBusy}
                        onPress={() => setConfirmingDisconnect(false)}
                      />
                    </View>
                  </View>
                ) : (
                  <AppButton
                    label={view.disconnectLabel}
                    variant="secondary"
                    onPress={() => setConfirmingDisconnect(true)}
                    style={{ alignSelf: "stretch" }}
                  />
                )
              ) : null}
            </Surface>
          </MotionEnter>

          {snapshot.state !== "not_enabled" ? (
            <MotionEnter index={2}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Open people"
                onPress={() => router.push("/whatsapp-people")}
              >
                <Surface
                  fill="solid"
                  elevation="raised"
                  radius="card"
                  padding={theme.spacing.lg}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: theme.spacing.md,
                  }}
                >
                  <View
                    style={{
                      width: 42,
                      height: 42,
                      borderRadius: 21,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: theme.colors.muted,
                      borderWidth: 1,
                      borderColor: theme.colors.border,
                    }}
                  >
                    <Users size={20} color={theme.colors.foreground} />
                  </View>
                  <View style={{ flex: 1, gap: theme.spacing.xxs }}>
                    <AppText variant="headlineMd">People</AppText>
                    <AppText
                      variant="bodyMd"
                      color={theme.colors.mutedForeground}
                    >
                      Search a classmate and see everything they posted, with
                      dates and materials.
                    </AppText>
                  </View>
                  <ChevronRight
                    size={18}
                    color={theme.colors.mutedForeground}
                  />
                </Surface>
              </Pressable>
            </MotionEnter>
          ) : null}

          {view.showCode && snapshot.pairing !== null ? (
            <MotionEnter index={3}>
              <PairingCodeCard pairing={snapshot.pairing} />
            </MotionEnter>
          ) : null}

          {actionError !== null ? <Notice tone="error">{actionError}</Notice> : null}
          {notice !== null ? <Notice>{notice}</Notice> : null}
          {sync.loadError !== null ? <Notice tone="error">{sync.loadError}</Notice> : null}

          {view.showGroups ? (
            <MotionEnter index={3}>
              <Card padding={theme.spacing.lg}>
                <ReviewModePicker
                  mode={snapshot.reviewMode}
                  onChange={sync.setReviewMode}
                />
              </Card>
            </MotionEnter>
          ) : null}

          {view.showReview && (reviewItems.length > 0 || view.showGroups) ? (
            <MotionEnter index={4}>
              <AppText
                variant="caps"
                color={theme.colors.mutedForeground}
                style={SECTION_LABEL}
              >
                Needs your review
              </AppText>
              <View style={{ gap: theme.spacing.sm }}>
                <ReviewCard items={visibleReview} onDecide={sync.decide} />
                {reviewItems.length > 2 ? (
                  <AppButton
                    label={
                      reviewExpanded
                        ? "Show less"
                        : `Show more (${reviewItems.length - 2})`
                    }
                    variant="secondary"
                    fullWidth
                    onPress={() => setReviewExpanded((expanded) => !expanded)}
                  />
                ) : null}
              </View>
            </MotionEnter>
          ) : null}

          {view.showGroups ? (
            <MotionEnter index={5}>
              <AppText
                variant="caps"
                color={theme.colors.mutedForeground}
                style={SECTION_LABEL}
              >
                Groups
              </AppText>
              <GroupsCard groups={snapshot.groups} onToggle={sync.setGroup} />
            </MotionEnter>
          ) : null}
        </>
      )}
    </Screen>
  );
}
