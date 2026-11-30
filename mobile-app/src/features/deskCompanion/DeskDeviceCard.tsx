import { useState } from "react";
import { View } from "react-native";

import { AppText } from "@/components/AppText";
import { Divider } from "@/components/Divider";
import { Notice } from "@/components/Notice";
import { Switch } from "@/components/Switch";
import { AppButton } from "@/components/ui/AppButton";
import { Card, CardHeader } from "@/components/ui/Card";
import { FilterChip } from "@/components/ui/FilterChip";
import { StatusPill } from "@/components/ui/StatusPill";
import { relativeTime } from "@/features/workspace/registries";
import { useTheme } from "@/theme/ThemeProvider";

import { proximityCopy, type ProximityState } from "./bleProximity";
import type { DeskDevice, DeskDevicePatch } from "./types";

const FOCUS_CHOICES = [15, 25, 45, 60] as const;
const BREAK_CHOICES = [5, 10, 15] as const;

type DeskDeviceCardProps = {
  device: DeskDevice;
  timeZone: string;
  /** One clock from the screen; keeps relativeTime pure during render. */
  now: number;
  onPatch: (patch: DeskDevicePatch) => Promise<string | null>;
  onUnpair: () => Promise<string | null>;
  onFocus: () => void;
  proximity?: {
    state: ProximityState;
    rssi: number | null;
    busy: boolean;
    error: string | null;
  };
  onCheckProximity?: () => void;
};

function SettingRow({
  label,
  description,
  value,
  disabled,
  onChange,
}: {
  label: string;
  description: string;
  value: boolean;
  disabled: boolean;
  onChange: (value: boolean) => void;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: theme.spacing.md,
      }}
    >
      <View style={{ flex: 1, gap: theme.spacing.xxs }}>
        <AppText variant="bodyMd">{label}</AppText>
        <AppText variant="mono" color={theme.colors.mutedForeground}>
          {description}
        </AppText>
      </View>
      <Switch
        value={value}
        disabled={disabled}
        onValueChange={onChange}
        accessibilityLabel={label}
      />
    </View>
  );
}

/**
 * One paired board: liveness, the five owner-editable settings, and unpair.
 * Every write waits for the server before the control shows its new value, so
 * a failed PATCH never looks applied.
 */
export function DeskDeviceCard({
  device,
  timeZone,
  now,
  onPatch,
  onUnpair,
  onFocus,
  proximity,
  onCheckProximity,
}: DeskDeviceCardProps) {
  const theme = useTheme();
  const [pending, setPending] = useState<keyof DeskDevicePatch | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmUnpair, setConfirmUnpair] = useState(false);
  const [unpairBusy, setUnpairBusy] = useState(false);

  const change = async (patch: DeskDevicePatch, key: keyof DeskDevicePatch) => {
    if (pending !== null) return;
    setPending(key);
    setError(null);
    const failure = await onPatch(patch);
    setPending(null);
    if (failure !== null) setError(failure);
  };

  const unpair = async () => {
    setUnpairBusy(true);
    setError(null);
    const failure = await onUnpair();
    setUnpairBusy(false);
    if (failure !== null) setError(failure);
  };

  const focusChoices =
    FOCUS_CHOICES.includes(device.focusMinutes as (typeof FOCUS_CHOICES)[number])
      ? FOCUS_CHOICES
      : [...FOCUS_CHOICES, device.focusMinutes];
  const breakChoices =
    BREAK_CHOICES.includes(device.breakMinutes as (typeof BREAK_CHOICES)[number])
      ? BREAK_CHOICES
      : [...BREAK_CHOICES, device.breakMinutes];

  return (
    <Card>
      <CardHeader
        eyebrow="Paired board"
        title={device.name}
        subtitle={`${device.deviceUid}${
          device.firmwareVersion === null ? "" : ` · firmware ${device.firmwareVersion}`
        }`}
        trailing={
          <StatusPill
            label={device.connected ? "Connected" : "Offline"}
            tone={device.connected ? "solid" : "outline"}
            dot
          />
        }
      />
      <View style={{ padding: theme.spacing.lg, gap: theme.spacing.lg }}>
        {proximity !== undefined ? (
          <View style={{ gap: theme.spacing.sm }}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "flex-start",
                justifyContent: "space-between",
                gap: theme.spacing.md,
              }}
            >
              <View style={{ flex: 1, gap: theme.spacing.xxs }}>
                <AppText variant="caps" color={theme.colors.mutedForeground}>
                  At your desk
                </AppText>
                <AppText variant="bodyMd">
                  {proximityCopy(proximity.state).label}
                </AppText>
                <AppText variant="mono" color={theme.colors.mutedForeground}>
                  {proximityCopy(proximity.state).description}
                </AppText>
              </View>
              {proximity.rssi !== null ? (
                <AppText variant="mono" color={theme.colors.mutedForeground}>
                  {proximity.rssi} dBm
                </AppText>
              ) : null}
            </View>
            <AppButton
              label={proximity.busy ? "Checking…" : "Check proximity"}
              variant="secondary"
              size="sm"
              disabled={proximity.busy || onCheckProximity === undefined}
              onPress={onCheckProximity}
            />
            {proximity.state === "near" && device.autoFocusEnabled ? (
              <AppText variant="mono" color={theme.colors.mutedForeground}>
                You&apos;re here. Start a focus block below when you&apos;re ready.
              </AppText>
            ) : null}
            {proximity.error !== null ? (
              <Notice tone="error">{proximity.error}</Notice>
            ) : null}
            <Divider />
          </View>
        ) : null}

        <SettingRow
          label="Auto-focus on hotspot"
          description="Start a focus block when the board joins your phone hotspot."
          value={device.autoFocusEnabled}
          disabled={pending !== null}
          onChange={(value) => void change({ autoFocusEnabled: value }, "autoFocusEnabled")}
        />
        <SettingRow
          label="Priority-only DND"
          description="Silence everything except priority contacts while focusing."
          value={device.dndEnabled}
          disabled={pending !== null}
          onChange={(value) => void change({ dndEnabled: value }, "dndEnabled")}
        />

        <Divider />

        <View style={{ gap: theme.spacing.sm }}>
          <AppText variant="caps" color={theme.colors.mutedForeground}>
            Focus block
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
                active={device.focusMinutes === minutes}
                disabled={pending !== null}
                onPress={() => void change({ focusMinutes: minutes }, "focusMinutes")}
                accessibilityLabel={`Set the desk focus block to ${minutes} minutes`}
              />
            ))}
          </View>
        </View>

        <View style={{ gap: theme.spacing.sm }}>
          <AppText variant="caps" color={theme.colors.mutedForeground}>
            Break
          </AppText>
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              gap: theme.spacing.sm,
            }}
          >
            {breakChoices.map((minutes) => (
              <FilterChip
                key={minutes}
                label={`${minutes}m`}
                active={device.breakMinutes === minutes}
                disabled={pending !== null}
                onPress={() => void change({ breakMinutes: minutes }, "breakMinutes")}
                accessibilityLabel={`Set the desk break to ${minutes} minutes`}
              />
            ))}
          </View>
        </View>

        <Divider />

        <View style={{ gap: theme.spacing.xs }}>
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              gap: theme.spacing.md,
            }}
          >
            <AppText variant="mono" color={theme.colors.mutedForeground}>
              Token
            </AppText>
            <AppText variant="mono">
              {device.tokenPrefix === null ? "—" : `${device.tokenPrefix}…`}
            </AppText>
          </View>
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              gap: theme.spacing.md,
            }}
          >
            <AppText variant="mono" color={theme.colors.mutedForeground}>
              Last seen
            </AppText>
            <AppText variant="mono" color={theme.colors.mutedForeground}>
              {device.lastSeenAt === null
                ? "Not yet"
                : now === 0
                  ? "Reading…"
                  : relativeTime(device.lastSeenAt, now, timeZone)}
            </AppText>
          </View>
        </View>

        <AppButton
          label="Start a focus block"
          onPress={onFocus}
          variant="primary"
          fullWidth
        />

        {confirmUnpair ? (
          <View style={{ gap: theme.spacing.sm }}>
            <AppText variant="bodyMd">
              Unpair this desk? The server token is revoked and the board&apos;s
              Bluetooth bond is cleared when it is in range.
            </AppText>
            <View style={{ flexDirection: "row", gap: theme.spacing.sm }}>
              <AppButton
                label={unpairBusy ? "Unpairing…" : "Unpair desk"}
                variant="destructive"
                size="sm"
                disabled={unpairBusy}
                onPress={() => void unpair()}
              />
              <AppButton
                label="Keep"
                variant="secondary"
                size="sm"
                disabled={unpairBusy}
                onPress={() => setConfirmUnpair(false)}
              />
            </View>
          </View>
        ) : (
          <AppButton
            label="Unpair desk"
            variant="secondary"
            fullWidth
            onPress={() => setConfirmUnpair(true)}
          />
        )}

        {error !== null ? <Notice tone="error">{error}</Notice> : null}
      </View>
    </Card>
  );
}
