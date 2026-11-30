import { useCallback, useEffect, useRef, useState } from "react";
import { Linking, Pressable, View } from "react-native";
import { ChevronRight, Radar } from "lucide-react-native";

import { AppText } from "@/components/AppText";
import { Input } from "@/components/Input";
import { Notice } from "@/components/Notice";
import { Switch } from "@/components/Switch";
import { AppButton } from "@/components/ui/AppButton";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { FilterChip } from "@/components/ui/FilterChip";
import { StatusPill } from "@/components/ui/StatusPill";
import { useTheme } from "@/theme/ThemeProvider";

import {
  buildProvisionDocument,
  parseDeskApiBaseUrl,
  validateProvisioningDraft,
  type ProvisioningErrors,
} from "./bleProvisioning";
import {
  bleFailureCopy,
  connectToDesk,
  scanForDesks,
  type DeskScanResult,
} from "./bleTransport";
import { deskApiPrefill, isDeskApiConfigured } from "./client";
import type { BoardInfo, ProvisioningDraft } from "./types";
import type { DeskController } from "./useDeskCompanion";

const FOCUS_CHOICES = [15, 25, 45, 60] as const;
const BREAK_CHOICES = [5, 10, 15] as const;

type Phase = "scan" | "form" | "done";
type Busy = "pair" | "provision" | null;

const EMPTY_FORM: ProvisioningDraft = {
  name: "UniPilot Desk",
  wifiSsid: "",
  wifiPassword: "",
  apiBaseUrl: "",
  focusMinutes: 25,
  breakMinutes: 5,
  autoFocus: true,
  dnd: false,
};

type PairDeskSheetProps = {
  onClose: () => void;
  onPaired: () => void;
  pairBoard: DeskController["pairBoard"];
};

/**
 * Bluetooth setup: find the board, read its UID, pair it on the server, then
 * write Wi-Fi + API credentials over the encrypted link. The plaintext device
 * token exists only inside `submit` and is never stored on the phone.
 */
export function PairDeskSheet({
  onClose,
  onPaired,
  pairBoard,
}: PairDeskSheetProps) {
  const theme = useTheme();
  const [phase, setPhase] = useState<Phase>("scan");
  const [rows, setRows] = useState<DeskScanResult[]>([]);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const [selected, setSelected] = useState<{
    row: DeskScanResult;
    info: BoardInfo;
  } | null>(null);
  const [form, setForm] = useState<ProvisioningDraft>({
    ...EMPTY_FORM,
    apiBaseUrl: deskApiPrefill,
  });
  const [errors, setErrors] = useState<ProvisioningErrors>({});
  const [generalError, setGeneralError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [doneName, setDoneName] = useState("");
  const run = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const scan = useCallback(async (token: number) => {
    setScanning(true);
    setScanError(null);
    setRows([]);
    try {
      const found = await scanForDesks({ durationMs: 6_000 });
      if (!mounted.current || run.current !== token) return;
      setRows(found);
      if (found.length === 0) {
        setScanError(
          "No UniPilot desk answered. Put the board in setup mode and keep it close.",
        );
      }
    } catch (caught) {
      if (!mounted.current || run.current !== token) return;
      setScanError(bleFailureCopy(caught));
    } finally {
      if (mounted.current && run.current === token) setScanning(false);
    }
  }, []);

  useEffect(() => {
    const token = run.current + 1;
    run.current = token;
    // Defer the first scan past the modal mount; the screen unmounts this
    // sheet on close, so every open starts from fresh state.
    const timer = setTimeout(() => {
      void scan(token);
    }, 0);
    return () => {
      clearTimeout(timer);
      // Invalidate an in-flight scan when the sheet closes.
      run.current += 1;
    };
  }, [scan]);

  const pick = async (row: DeskScanResult) => {
    if (connectingId !== null) return;
    setConnectingId(row.id);
    setGeneralError(null);
    let connection: Awaited<ReturnType<typeof connectToDesk>> | null = null;
    try {
      connection = await connectToDesk(row.id);
      const info = await connection.info();
      if (!mounted.current) return;
      setSelected({ row, info });
      setForm((current) => ({
        ...current,
        name: info.name === "UniPilot Desk" ? current.name : info.name,
      }));
      setPhase("form");
    } catch (caught) {
      if (mounted.current) setGeneralError(bleFailureCopy(caught));
    } finally {
      if (connection !== null) await connection.disconnect();
      if (mounted.current) setConnectingId(null);
    }
  };

  const field = <Key extends keyof ProvisioningDraft>(
    key: Key,
    value: ProvisioningDraft[Key],
  ) => {
    setForm((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
    setGeneralError(null);
  };

  const submit = async () => {
    if (selected === null || busy !== null) return;
    setGeneralError(null);
    const validation = validateProvisioningDraft(form);
    if (!validation.ok) {
      setErrors(validation.errors);
      return;
    }
    if (!isDeskApiConfigured) {
      setGeneralError(
        "This build isn't connected to the UniPilot server, so the board can't be paired.",
      );
      return;
    }

    setErrors({});
    setBusy("pair");
    const paired = await pairBoard({
      deviceUid: selected.info.uid,
      name: validation.value.name,
      firmwareVersion: selected.info.firmwareVersion,
    });
    if (paired.error !== null || paired.result === null) {
      if (mounted.current) {
        setBusy(null);
        setGeneralError(paired.error ?? "The board couldn't be paired.");
      }
      return;
    }

    let document: string;
    try {
      document = buildProvisionDocument({
        ...validation.value,
        version: 1,
        token: paired.result.plaintextToken,
        deviceId: paired.result.deviceId,
      });
    } catch {
      if (mounted.current) {
        setBusy(null);
        setGeneralError(
          "The board is paired on UniPilot, but its setup document was invalid. Run setup again.",
        );
      }
      return;
    }

    setBusy("provision");
    let connection: Awaited<ReturnType<typeof connectToDesk>> | null = null;
    try {
      connection = await connectToDesk(selected.row.id);
      await connection.provision(document);
      if (!mounted.current) return;
      setDoneName(validation.value.name);
      setPhase("done");
      onPaired();
    } catch (caught) {
      if (mounted.current) {
        setGeneralError(
          `${bleFailureCopy(caught)} The board is paired on UniPilot, but setup didn't finish; run setup again.`,
        );
        setPhase("form");
      }
    } finally {
      if (connection !== null) await connection.disconnect();
      if (mounted.current) setBusy(null);
    }
  };

  const close = () => {
    if (busy !== null) return;
    onClose();
  };

  const title =
    phase === "done" ? "Desk ready" : phase === "form" ? "Wi-Fi and server" : "Find your desk";

  return (
    <BottomSheet
      visible
      onClose={close}
      title={title}
      subtitle={
        selected === null
          ? "Bluetooth setup"
          : `${selected.info.uid} · firmware ${selected.info.firmwareVersion}`
      }
    >
      {phase === "scan" ? (
        <>
          <Notice>
            Put the board in setup mode: hold BOOT for 5 seconds until the onboard
            LED blinks, then release. Keep it close to the phone, and set it up
            somewhere private — Bluetooth pairing can&apos;t verify the board&apos;s
            identity.
          </Notice>

          {scanning ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: theme.spacing.sm,
                paddingVertical: theme.spacing.lg,
              }}
            >
              <Radar size={18} color={theme.colors.mutedForeground} />
              <AppText variant="mono" color={theme.colors.mutedForeground}>
                Looking for UniPilot boards…
              </AppText>
            </View>
          ) : null}

          {rows.map((row) => (
            <Pressable
              key={row.id}
              accessibilityRole="button"
              accessibilityLabel={`${row.name ?? "UniPilot board"}, ${
                row.uid ?? "unknown id"
              }, signal ${row.rssi ?? "unknown"} dBm`}
              disabled={connectingId !== null}
              onPress={() => void pick(row)}
              style={{
                minHeight: 56,
                flexDirection: "row",
                alignItems: "center",
                gap: theme.spacing.md,
                padding: theme.spacing.md,
                borderRadius: theme.radii.nested,
                borderWidth: 1,
                borderColor:
                  connectingId === row.id ? theme.colors.foreground : theme.colors.border,
                backgroundColor: theme.colors.muted,
                opacity: connectingId !== null && connectingId !== row.id ? 0.5 : 1,
              }}
            >
              <View style={{ flex: 1, gap: theme.spacing.xxs }}>
                <AppText variant="bodyMd">{row.name ?? "UniPilot board"}</AppText>
                <AppText variant="mono" color={theme.colors.mutedForeground}>
                  {row.uid ?? "Reading device id…"} ·{" "}
                  {row.rssi === null ? "signal unknown" : `${row.rssi} dBm`}
                </AppText>
              </View>
              {connectingId === row.id ? (
                <StatusPill label="Connecting" tone="warning" />
              ) : (
                <ChevronRight size={16} color={theme.colors.mutedForeground} />
              )}
            </Pressable>
          ))}

          {scanError !== null ? <Notice tone="error">{scanError}</Notice> : null}
          {generalError !== null ? <Notice tone="error">{generalError}</Notice> : null}

          <View style={{ flexDirection: "row", gap: theme.spacing.sm }}>
            <AppButton
              label={scanning ? "Scanning…" : "Scan again"}
              variant="secondary"
              size="sm"
              disabled={scanning || connectingId !== null}
              onPress={() => {
                const token = run.current + 1;
                run.current = token;
                void scan(token);
              }}
            />
            {scanError !== null ? (
              <AppButton
                label="App settings"
                variant="ghost"
                size="sm"
                onPress={() => void Linking.openSettings()}
              />
            ) : null}
          </View>
        </>
      ) : null}

      {phase === "form" && selected !== null ? (
        <>
          <StatusPill label={selected.info.uid} tone="outline" />

          <Input
            label="Desk name"
            value={form.name}
            onChangeText={(value) => field("name", value)}
            error={errors.name ?? null}
            autoCapitalize="words"
            placeholder="Study desk"
          />
          <Input
            label="Wi-Fi network"
            value={form.wifiSsid}
            onChangeText={(value) => field("wifiSsid", value)}
            error={errors.wifiSsid ?? null}
            placeholder="Hostel-5G"
            autoCapitalize="none"
          />
          <Input
            label="Wi-Fi password"
            value={form.wifiPassword}
            onChangeText={(value) => field("wifiPassword", value)}
            error={errors.wifiPassword ?? null}
            placeholder="Leave empty for an open network"
            secureTextEntry
            autoCapitalize="none"
          />
          <AppText variant="mono" color={theme.colors.mutedForeground}>
            For automatic focus, use your phone&apos;s 2.4 GHz hotspot and keep it
            on. The board reconnects on its own when the hotspot is in range.
          </AppText>
          <Input
            label="Desk API URL"
            value={form.apiBaseUrl}
            onChangeText={(value) => field("apiBaseUrl", value)}
            error={errors.apiBaseUrl ?? null}
            placeholder="https://app.unipilot.example"
            keyboardType="url"
            autoCapitalize="none"
          />
          <AppText variant="mono" color={theme.colors.mutedForeground}>
            {parseDeskApiBaseUrl(form.apiBaseUrl).ok
              ? "Local HTTP is only for your own hotspot or LAN; production uses HTTPS."
              : "Use your PC's LAN address or the deployed HTTPS origin."}
          </AppText>

          <View style={{ gap: theme.spacing.sm }}>
            <AppText variant="caps" color={theme.colors.mutedForeground}>
              Focus block
            </AppText>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.spacing.sm }}>
              {FOCUS_CHOICES.map((minutes) => (
                <FilterChip
                  key={minutes}
                  label={`${minutes}m`}
                  active={form.focusMinutes === minutes}
                  onPress={() => field("focusMinutes", minutes)}
                />
              ))}
            </View>
          </View>

          <View style={{ gap: theme.spacing.sm }}>
            <AppText variant="caps" color={theme.colors.mutedForeground}>
              Break
            </AppText>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: theme.spacing.sm }}>
              {BREAK_CHOICES.map((minutes) => (
                <FilterChip
                  key={minutes}
                  label={`${minutes}m`}
                  active={form.breakMinutes === minutes}
                  onPress={() => field("breakMinutes", minutes)}
                />
              ))}
            </View>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: theme.spacing.md }}>
            <View style={{ flex: 1, gap: theme.spacing.xxs }}>
              <AppText variant="bodyMd">Auto-focus nearby</AppText>
              <AppText variant="mono" color={theme.colors.mutedForeground}>
                Offer a focus block when the phone finds this desk.
              </AppText>
            </View>
            <Switch
              value={form.autoFocus}
              onValueChange={(value) => field("autoFocus", value)}
              accessibilityLabel="Auto-focus nearby"
            />
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: theme.spacing.md }}>
            <View style={{ flex: 1, gap: theme.spacing.xxs }}>
              <AppText variant="bodyMd">Priority-only DND</AppText>
              <AppText variant="mono" color={theme.colors.mutedForeground}>
                Silences non-priority notifications during focus. Android will ask
                for access.
              </AppText>
            </View>
            <Switch
              value={form.dnd}
              onValueChange={(value) => field("dnd", value)}
              accessibilityLabel="Priority-only Do Not Disturb"
            />
          </View>

          {generalError !== null ? <Notice tone="error">{generalError}</Notice> : null}

          <AppButton
            label={busy === "pair" ? "Pairing…" : busy === "provision" ? "Writing setup…" : "Pair and provision"}
            onPress={() => void submit()}
            loading={busy !== null}
            disabled={busy !== null}
            fullWidth
          />
          <AppButton
            label="Choose another board"
            variant="ghost"
            size="sm"
            disabled={busy !== null}
            onPress={() => {
              setPhase("scan");
              setSelected(null);
              setGeneralError(null);
              const token = run.current + 1;
              run.current = token;
              void scan(token);
            }}
          />
        </>
      ) : null}

      {phase === "done" ? (
        <>
          <Notice>
            {`${doneName} is paired and provisioned. It will appear on UniPilot as soon as it checks in.`}
          </Notice>
          <AppText variant="bodyMd" color={theme.colors.mutedForeground}>
            Keep the board powered and within Wi-Fi range. If you move to another
            network, run setup again.
          </AppText>
          <AppButton label="Done" onPress={close} fullWidth />
        </>
      ) : null}
    </BottomSheet>
  );
}
