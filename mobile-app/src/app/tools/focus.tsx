import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, BackHandler, Pressable, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  BellOff,
  ChevronLeft,
  Pause,
  Play,
  RotateCcw,
  Square,
} from "lucide-react-native";

import { AppText } from "@/components/AppText";
import { Notice } from "@/components/Notice";
import { PageHeading } from "@/components/PageHeading";
import { Screen } from "@/components/Screen";
import { AppButton } from "@/components/ui/AppButton";
import { Card } from "@/components/ui/Card";
import { FilterChip } from "@/components/ui/FilterChip";
import { StatusPill } from "@/components/ui/StatusPill";
import { formatClock } from "@/features/deskCompanion/focusTimer";
import { focusTodayLabel } from "@/features/deskCompanion/deskValues";
import {
  useDeskCompanion,
  type DeskController,
} from "@/features/deskCompanion/useDeskCompanion";
import { useFocusSession } from "@/features/deskCompanion/useFocusSession";
import { usePriorityDnd } from "@/features/deskCompanion/usePriorityDnd";
import { MotionEnter } from "@/motion/MotionEnter";
import { useTheme } from "@/theme/ThemeProvider";

const FOCUS_CHOICES = [15, 25, 45, 60] as const;

function BackLink({ onPress }: { onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Go back"
      onPress={onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: theme.spacing.xs,
        alignSelf: "flex-start",
      }}
    >
      <ChevronLeft size={16} color={theme.colors.mutedForeground} />
      <AppText variant="label" color={theme.colors.mutedForeground}>
        Back
      </AppText>
    </Pressable>
  );
}

/**
 * Focus: a wall-clock Pomodoro that writes real focus sessions, applies
 * Priority-only DND when the paired desk asks for it, and links back to the
 * board. A session is written `active` first and settled with the same
 * idempotency key, so a retry cannot double-count it.
 *
 * The session panel mounts only once the desk read has settled, so the timer
 * starts with the board's configured focus length instead of a guessed default.
 */
export default function FocusScreen() {
  const theme = useTheme();
  const router = useRouter();
  const desk = useDeskCompanion();
  const ready = !desk.loading || desk.snapshot !== null;

  return (
    <Screen>
      {ready ? (
        <FocusWorkspace desk={desk} />
      ) : (
        <>
          <BackLink onPress={() => router.back()} />
          <PageHeading
            eyebrow="Study Tools"
            title="Focus"
            description="One block at a time. Completed sessions count toward your daily focus total."
          />
          <MotionEnter index={1}>
            <AppText variant="mono" color={theme.colors.mutedForeground}>
              Checking your desk…
            </AppText>
          </MotionEnter>
        </>
      )}
    </Screen>
  );
}

function FocusWorkspace({ desk }: { desk: DeskController }) {
  const theme = useTheme();
  const router = useRouter();
  const device = desk.snapshot?.devices[0] ?? null;
  const refreshDeskSource = desk.refresh;
  const refreshDesk = useCallback(() => {
    void refreshDeskSource({ quiet: true });
  }, [refreshDeskSource]);
  const session = useFocusSession({
    initialFocusMinutes: device?.focusMinutes ?? 25,
    initialBreakMinutes: device?.breakMinutes ?? 5,
    deviceId: device?.id ?? null,
    onSaved: refreshDesk,
  });
  const params = useLocalSearchParams<{ resume?: string }>();
  const resumeApplied = useRef(false);
  const activeSession = session.session;
  const recoverActive = session.recoverActive;
  useEffect(() => {
    if (resumeApplied.current || params.resume !== "1") return;
    if (activeSession !== null) return;
    resumeApplied.current = true;
    void recoverActive();
  }, [params.resume, activeSession, recoverActive]);
  const dnd = usePriorityDnd(
    device?.dndEnabled === true &&
      (session.timer.status === "running" || session.timer.status === "paused"),
  );
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const hasSession = session.session !== null;
  const sessionMode = session.mode;
  const abandonSession = session.abandon;
  const running =
    session.timer.status === "running" || session.timer.status === "paused";

  const leave = useCallback(() => {
    if (sessionMode === "focus" && hasSession) {
      Alert.alert(
        "Focus in progress",
        "Leaving discards this unfinished session so it doesn't lock your next focus block.",
        [
          { text: "Stay", style: "cancel" },
          {
            text: "Discard and leave",
            style: "destructive",
            onPress: () => {
              void abandonSession().then(() => router.back());
            },
          },
        ],
      );
      return;
    }
    router.back();
  }, [abandonSession, hasSession, router, sessionMode]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (sessionMode === "focus" && hasSession) {
        leave();
        return true;
      }
      return false;
    });
    return () => subscription.remove();
  }, [hasSession, leave, sessionMode]);

  const statusLabel =
    session.timer.status === "finished"
      ? session.mode === "break"
        ? "Break over"
        : hasSession
          ? "Finishing"
          : "Saved"
      : session.timer.status === "paused"
        ? "Paused"
        : session.timer.status === "running"
          ? session.mode === "break"
            ? "On a break"
            : "Focusing"
          : session.mode === "break"
            ? "Ready for a break"
            : "Ready";

  const statusTone =
    session.timer.status === "running"
      ? "solid"
      : session.timer.status === "paused"
        ? "warning"
        : "outline";

  const focusChoices =
    FOCUS_CHOICES.includes(session.selectedFocus as (typeof FOCUS_CHOICES)[number])
      ? FOCUS_CHOICES
      : [...FOCUS_CHOICES, session.selectedFocus];

  return (
    <>
      <BackLink onPress={leave} />

      <PageHeading
        eyebrow="Study Tools"
        title="Focus"
        description="One block at a time. Completed sessions count toward your daily focus total."
      />

      <MotionEnter index={1}>
        <Card padding={theme.spacing.lg}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "flex-start",
              justifyContent: "space-between",
              gap: theme.spacing.md,
            }}
          >
            <View style={{ gap: theme.spacing.xxs }}>
              <AppText variant="caps" color={theme.colors.mutedForeground}>
                Today
              </AppText>
              <AppText variant="headlineMd">
                {desk.snapshot === null
                  ? "—"
                  : `${desk.snapshot.todayFocusMinutes}m`}
              </AppText>
            </View>
            <StatusPill
              label={
                device === null
                  ? "No desk"
                  : device.connected
                    ? "Desk online"
                    : "Desk offline"
              }
              tone={device?.connected === true ? "solid" : "outline"}
              dot={device !== null}
            />
          </View>
          <AppText
            variant="mono"
            color={theme.colors.mutedForeground}
            style={{ marginTop: theme.spacing.sm }}
          >
            {desk.snapshot === null
              ? "Focus minutes load with your desk."
              : focusTodayLabel(desk.snapshot.todayFocusMinutes)}
          </AppText>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Open Desk Companion"
            onPress={() => router.push("/desk-companion")}
            style={{ marginTop: theme.spacing.sm }}
          >
            <AppText variant="label">Desk settings</AppText>
          </Pressable>
        </Card>
      </MotionEnter>

      <MotionEnter index={2}>
        <Card padding={theme.spacing.lg} style={{ gap: theme.spacing.lg }}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: theme.spacing.md,
            }}
          >
            <StatusPill label={statusLabel} tone={statusTone} dot={running} />
            <AppText variant="mono" color={theme.colors.mutedForeground}>
              {session.mode === "focus" ? "Focus block" : "Break"}
            </AppText>
          </View>

          <AppText
            variant="headlineLg"
            style={{ fontVariant: ["tabular-nums"] }}
            accessibilityLabel={`${Math.floor(session.remainingSec / 60)} minutes ${session.remainingSec % 60} seconds remaining`}
          >
            {formatClock(session.remainingSec)}
          </AppText>

          <View
            accessibilityRole="progressbar"
            accessibilityValue={{ min: 0, max: 100, now: Math.round(session.progress * 100) }}
            style={{
              height: 4,
              borderRadius: 2,
              backgroundColor: theme.colors.border,
              overflow: "hidden",
            }}
          >
            <View
              style={{
                height: 4,
                width: `${Math.round(session.progress * 100)}%`,
                backgroundColor: theme.colors.foreground,
              }}
            />
          </View>

          {session.timer.status === "idle" && session.mode === "focus" ? (
            <View style={{ gap: theme.spacing.sm }}>
              <AppText variant="caps" color={theme.colors.mutedForeground}>
                Length
              </AppText>
              <View
                style={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  gap: theme.spacing.sm,
                }}
              >
                {focusChoices.map((minutes) => (
                  <FilterChip
                    key={minutes}
                    label={`${minutes}m`}
                    active={session.selectedFocus === minutes}
                    onPress={() => session.chooseFocusMinutes(minutes)}
                    disabled={session.busy}
                  />
                ))}
              </View>
            </View>
          ) : null}

          {session.timer.status === "idle" ? (
            <AppButton
              label={session.mode === "focus" ? "Start focus" : "Start break"}
              leading={<Play size={16} color={theme.colors.onPrimary} />}
              loading={session.busy}
              disabled={session.busy}
              onPress={() => void session.start()}
              fullWidth
            />
          ) : null}

          {session.timer.status === "running" ? (
            <View style={{ gap: theme.spacing.sm }}>
              <AppButton
                label="Pause"
                variant="secondary"
                leading={<Pause size={16} color={theme.colors.foreground} />}
                onPress={session.pause}
                fullWidth
              />
              <AppButton
                label="Finish early"
                variant="ghost"
                leading={<Square size={14} color={theme.colors.foreground} />}
                disabled={session.busy || session.mode === "break"}
                onPress={() => void session.complete()}
                fullWidth
              />
            </View>
          ) : null}

          {session.timer.status === "paused" ? (
            <View style={{ gap: theme.spacing.sm }}>
              <AppButton
                label="Resume"
                leading={<Play size={16} color={theme.colors.onPrimary} />}
                onPress={session.resume}
                fullWidth
              />
              <AppButton
                label="Finish early"
                variant="secondary"
                disabled={session.busy}
                onPress={() => void session.complete()}
                fullWidth
              />
            </View>
          ) : null}

          {session.timer.status === "finished" ? (
            <View style={{ gap: theme.spacing.sm }}>
              {session.mode === "focus" && hasSession ? (
                <AppButton
                  label={session.busy ? "Saving…" : "Save session"}
                  loading={session.busy}
                  onPress={() => void session.complete()}
                  fullWidth
                />
              ) : null}
              {session.mode === "break" ? (
                <AppButton
                  label="Back to focus"
                  leading={<RotateCcw size={16} color={theme.colors.onPrimary} />}
                  onPress={session.reset}
                  fullWidth
                />
              ) : (
                <View style={{ gap: theme.spacing.sm }}>
                  <AppButton
                    label="Take a break"
                    variant="secondary"
                    disabled={hasSession}
                    onPress={session.startBreak}
                    fullWidth
                  />
                  <AppButton
                    label="New focus block"
                    variant="ghost"
                    disabled={hasSession}
                    onPress={session.reset}
                    fullWidth
                  />
                </View>
              )}
            </View>
          ) : null}

          {session.timer.status !== "idle" && session.mode === "focus" ? (
            confirmDiscard ? (
              <View style={{ gap: theme.spacing.sm }}>
                <AppText variant="bodyMd">
                  Discard this session? It won&apos;t count toward today&apos;s focus.
                </AppText>
                <View style={{ flexDirection: "row", gap: theme.spacing.sm }}>
                  <AppButton
                    label="Discard"
                    variant="destructive"
                    size="sm"
                    disabled={session.busy}
                    onPress={() => {
                      setConfirmDiscard(false);
                      void session.abandon();
                    }}
                  />
                  <AppButton
                    label="Keep going"
                    variant="secondary"
                    size="sm"
                    onPress={() => setConfirmDiscard(false)}
                  />
                </View>
              </View>
            ) : (
              <AppButton
                label="Discard session"
                variant="ghost"
                size="sm"
                disabled={session.busy}
                onPress={() => setConfirmDiscard(true)}
                fullWidth
              />
            )
          ) : null}

          {session.canResume ? (
            <AppButton
              label="Resume the running session"
              variant="secondary"
              onPress={() => void session.recoverActive()}
              fullWidth
            />
          ) : null}

          {session.error !== null ? <Notice tone="error">{session.error}</Notice> : null}
          {session.notice !== null ? <Notice>{session.notice}</Notice> : null}
        </Card>
      </MotionEnter>

      {device?.dndEnabled === true ? (
        <MotionEnter index={3}>
          <Card padding={theme.spacing.lg} style={{ gap: theme.spacing.md }}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "flex-start",
                gap: theme.spacing.md,
              }}
            >
              <BellOff size={18} color={theme.colors.foreground} />
              <View style={{ flex: 1, gap: theme.spacing.xxs }}>
                <AppText variant="bodyMd">Priority-only DND</AppText>
                <AppText variant="mono" color={theme.colors.mutedForeground}>
                  {dnd.available === false
                    ? "This build doesn't include the Android DND module."
                    : dnd.hasAccess
                      ? "Turns on while a focus block is running and restores your previous mode after."
                      : "Allow Notification Policy Access so UniPilot can switch DND during focus."}
                </AppText>
              </View>
              <StatusPill
                label={
                  dnd.available === false
                    ? "Unavailable"
                    : dnd.hasAccess
                      ? "Allowed"
                      : "Access needed"
                }
                tone={dnd.hasAccess ? "solid" : "outline"}
              />
            </View>
            {dnd.available === true && !dnd.hasAccess ? (
              <AppButton
                label="Allow DND access"
                variant="secondary"
                size="sm"
                onPress={() => void dnd.requestAccess()}
                fullWidth
              />
            ) : null}
            {dnd.error !== null ? <Notice tone="error">{dnd.error}</Notice> : null}
          </Card>
        </MotionEnter>
      ) : (
        <MotionEnter index={3}>
          <Notice>
            {device === null
              ? "Pair a Desk Companion to mirror this session on hardware and apply DND."
              : "Turn on Priority-only DND in the desk settings to silence non-priority notifications during focus."}
          </Notice>
        </MotionEnter>
      )}
    </>
  );
}
