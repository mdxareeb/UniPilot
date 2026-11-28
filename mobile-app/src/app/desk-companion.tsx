import { useCallback, useState } from "react";
import { Pressable, View } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { ChevronLeft, Plus } from "lucide-react-native";

import { AppText } from "@/components/AppText";
import { Notice } from "@/components/Notice";
import { PageHeading } from "@/components/PageHeading";
import { Screen } from "@/components/Screen";
import { AppButton } from "@/components/ui/AppButton";
import { Card } from "@/components/ui/Card";
import { StatusPill } from "@/components/ui/StatusPill";
import { MotionEnter } from "@/motion/MotionEnter";
import { useTheme } from "@/theme/ThemeProvider";

import { DeskDeviceCard } from "@/features/deskCompanion/DeskDeviceCard";
import { PairDeskSheet } from "@/features/deskCompanion/PairDeskSheet";
import {
  bleFailureCopy,
  probeDeskProximity,
  wipeDeskBoard,
} from "@/features/deskCompanion/bleTransport";
import type { ProximityState } from "@/features/deskCompanion/bleProximity";
import { focusTodayLabel } from "@/features/deskCompanion/deskValues";
import type { DeskDevicePatch } from "@/features/deskCompanion/types";
import { useDeskCompanion } from "@/features/deskCompanion/useDeskCompanion";
import { useAuth } from "@/auth/AuthProvider";

type ProbeRow = {
  state: ProximityState;
  rssi: number | null;
  busy: boolean;
  error: string | null;
};

const EMPTY_PROBE: ProbeRow = {
  state: "unknown",
  rssi: null,
  busy: false,
  error: null,
};

/**
 * Desk Companion: the paired board, its owner-editable settings, a manual
 * proximity read, and Bluetooth setup. Pairing is the only place the device
 * token exists, and it goes straight over the encrypted link.
 */
export default function DeskCompanionScreen() {
  const theme = useTheme();
  const router = useRouter();
  const { profile } = useAuth();
  const desk = useDeskCompanion();
  const [pairOpen, setPairOpen] = useState(false);
  const [probes, setProbes] = useState<Record<string, ProbeRow>>({});
  const [now, setNow] = useState(0);
  const [unpairNotice, setUnpairNotice] = useState<string | null>(null);

  useFocusEffect(
    useCallback(() => {
      setNow(Date.now());
    }, []),
  );

  const timeZone = profile?.timezone ?? "UTC";
  const devices = desk.snapshot?.devices ?? [];

  const checkProximity = async (deviceId: string, deviceUid: string) => {
    setProbes((current) => ({
      ...current,
      [deviceId]: { ...(current[deviceId] ?? EMPTY_PROBE), busy: true, error: null },
    }));
    try {
      const result = await probeDeskProximity(deviceUid);
      setProbes((current) => ({
        ...current,
        [deviceId]: {
          state: result.state,
          rssi: result.rssi,
          busy: false,
          error:
            result.state === "unknown"
              ? "The board didn't answer. Make sure it's powered, in range, and Bluetooth is on."
              : null,
        },
      }));
    } catch (caught) {
      setProbes((current) => ({
        ...current,
        [deviceId]: {
          ...(current[deviceId] ?? EMPTY_PROBE),
          busy: false,
          error: bleFailureCopy(caught),
        },
      }));
    }
  };

  const patch = async (id: string, value: DeskDevicePatch): Promise<string | null> => {
    const result = await desk.updateDevice(id, value);
    return result.error;
  };

  const unpairDevice = async (deviceId: string, deviceUid: string): Promise<string | null> => {
    // Clear the board's bond first: revoking the server token alone leaves an
    // old phone able to write setup commands over the still-bonded link.
    const wipe = await wipeDeskBoard(deviceUid);
    const failure = await desk.unpair(deviceId);
    if (failure !== null) return failure;
    if (!wipe.wiped) {
      setUnpairNotice(
        wipe.error ??
          "Desk unpaired. Hold BOOT for 5 seconds to clear the board's Bluetooth bond.",
      );
    } else {
      setUnpairNotice(null);
    }
    return null;
  };

  return (
    <Screen>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Go back"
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
          Back
        </AppText>
      </Pressable>

      <PageHeading
        eyebrow="Hardware"
        title="Desk Companion"
        description="A bare ESP32 focus timer with a physical button, LED and phone-managed DND."
      />

      {!desk.configured ? (
        <MotionEnter index={1}>
          <Notice tone="error">
            This build isn&apos;t connected to the UniPilot server, so the desk
            can&apos;t load.
          </Notice>
        </MotionEnter>
      ) : desk.loading && desk.snapshot === null ? (
        <MotionEnter index={1}>
          <AppText variant="mono" color={theme.colors.mutedForeground}>
            Checking your desk…
          </AppText>
        </MotionEnter>
      ) : desk.snapshot === null ? (
        <MotionEnter index={1}>
          <View style={{ gap: theme.spacing.sm }}>
            <Notice tone="error">
              {desk.error ?? "The desk couldn't load. Try again."}
            </Notice>
            <AppButton
              label="Try again"
              variant="secondary"
              onPress={() => void desk.refresh()}
              style={{ alignSelf: "stretch" }}
            />
          </View>
        </MotionEnter>
      ) : (
        <>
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
                    Focus today
                  </AppText>
                  <AppText variant="headlineLgMobile">
                    {desk.snapshot.todayFocusMinutes}m
                  </AppText>
                </View>
                <StatusPill
                  label={
                    devices.length === 0
                      ? "No board"
                      : devices.length === 1
                        ? "1 paired"
                        : `${devices.length} paired`
                  }
                  tone="outline"
                />
              </View>
              <AppText
                variant="mono"
                color={theme.colors.mutedForeground}
                style={{ marginTop: theme.spacing.sm }}
              >
                {focusTodayLabel(desk.snapshot.todayFocusMinutes)}. Completed sessions
                from the phone and the board count here.
              </AppText>
            </Card>
          </MotionEnter>

          {desk.error !== null ? (
            <Notice tone="error">{desk.error}</Notice>
          ) : null}
          {unpairNotice !== null ? <Notice>{unpairNotice}</Notice> : null}

          {devices.length === 0 ? (
            <MotionEnter index={2}>
              <Card padding={theme.spacing.lg} style={{ gap: theme.spacing.md }}>
                <AppText variant="headlineMd">No desk paired</AppText>
                <AppText variant="bodyMd" color={theme.colors.mutedForeground}>
                  Power the board, hold BOOT for 5 seconds until the LED blinks, then
                  pair it over Bluetooth. You&apos;ll choose its Wi-Fi and the UniPilot
                  address it calls.
                </AppText>
                <AppButton
                  label="Set up your desk"
                  leading={<Plus size={16} color={theme.colors.onPrimary} />}
                  onPress={() => setPairOpen(true)}
                  fullWidth
                />
              </Card>
            </MotionEnter>
          ) : (
            devices.map((device, index) => {
              const probe = probes[device.id] ?? EMPTY_PROBE;
              return (
                <MotionEnter key={device.id} index={index + 2}>
                  <DeskDeviceCard
                    device={device}
                    timeZone={timeZone}
                    now={now}
                    onPatch={(value) => patch(device.id, value)}
                    onUnpair={() => unpairDevice(device.id, device.deviceUid)}
                    onFocus={() => router.push("/tools/focus")}
                    proximity={probe}
                    onCheckProximity={() =>
                      void checkProximity(device.id, device.deviceUid)
                    }
                  />
                </MotionEnter>
              );
            })
          )}

          {devices.length > 0 ? (
            <MotionEnter index={devices.length + 2}>
              <AppButton
                label="Pair another desk"
                variant="secondary"
                leading={<Plus size={16} color={theme.colors.foreground} />}
                onPress={() => setPairOpen(true)}
                fullWidth
              />
            </MotionEnter>
          ) : null}

          <MotionEnter index={devices.length + 3}>
            <AppText variant="mono" color={theme.colors.mutedForeground}>
              Setup writes Wi-Fi and a one-time device token over a bonded Bluetooth
              link. The token is never stored on this phone; unpairing revokes it.
            </AppText>
          </MotionEnter>
        </>
      )}

      {pairOpen ? (
        <PairDeskSheet
          onClose={() => setPairOpen(false)}
          onPaired={() => void desk.refresh({ quiet: true })}
          pairBoard={desk.pairBoard}
        />
      ) : null}
    </Screen>
  );
}
