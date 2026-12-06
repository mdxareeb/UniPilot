import { Alert, View } from "react-native";

import { AppText } from "@/components/AppText";
import { Notice } from "@/components/Notice";
import { AppButton } from "@/components/ui/AppButton";
import { Surface } from "@/components/Surface";
import { useTheme } from "@/theme/ThemeProvider";

import { useImports } from "./useImports";
import {
  formatPersonDate,
  importStatusLabel,
  importSummary,
} from "./values";

type ImportsState = ReturnType<typeof useImports>;

export function ImportChatCard({ state }: { state: ImportsState }) {
  const theme = useTheme();

  if (!state.configured) {
    return (
      <Notice tone="error">
        This build isn&apos;t connected to the UniPilot server, so imports
        can&apos;t start.
      </Notice>
    );
  }

  const label =
    state.phase === "uploading"
      ? `Uploading ${state.progress}%`
      : state.phase === "processing"
        ? "Reading chat…"
        : "Choose export";

  const confirmDelete = (id: string, name: string) => {
    Alert.alert(
      "Delete this import?",
      `Messages from “${name}” are removed. Materials already saved stay in Documents.`,
      [
        { text: "Keep", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => void state.remove(id),
        },
      ],
    );
  };

  return (
    <Surface
      fill="solid"
      elevation="raised"
      radius="card"
      padding={theme.spacing.lg}
      style={{ gap: theme.spacing.md }}
    >
      <View style={{ gap: theme.spacing.xxs }}>
        <AppText variant="caps" color={theme.colors.mutedForeground}>
          Full history
        </AppText>
        <AppText variant="headlineMd">Import a chat</AppText>
        <AppText variant="bodyMd" color={theme.colors.mutedForeground}>
          Add a WhatsApp export to search older messages and materials. Use the
          .zip (with or without media) or the .txt. The limit is 300 MB.
        </AppText>
      </View>

      <AppButton
        label={label}
        onPress={() => void state.pickAndImport()}
        loading={state.busy}
        disabled={state.busy}
        fullWidth
      />

      {state.busy ? (
        <View style={{ gap: theme.spacing.xs }}>
          {state.pendingName !== null ? (
            <AppText
              variant="mono"
              color={theme.colors.mutedForeground}
              numberOfLines={1}
            >
              {state.pendingName}
            </AppText>
          ) : null}
          {state.stage !== null ? (
            <AppText variant="mono" color={theme.colors.mutedForeground}>
              {state.stage}
            </AppText>
          ) : null}
          <View
            style={{
              height: 4,
              borderRadius: theme.radii.pill,
              backgroundColor: theme.colors.muted,
              overflow: "hidden",
            }}
          >
            <View
              style={{
                height: 4,
                width: `${Math.max(0, Math.min(100, state.progress))}%`,
                backgroundColor: theme.colors.primary,
              }}
            />
          </View>
        </View>
      ) : null}

      {state.error !== null ? (
        <Notice tone="error">{state.error}</Notice>
      ) : null}
      {state.notice !== null ? <Notice>{state.notice}</Notice> : null}

      {state.imports.length > 0 ? (
        <View style={{ gap: theme.spacing.sm }}>
          <AppText variant="caps" color={theme.colors.mutedForeground}>
            Imported chats
          </AppText>
          {state.imports.map((item) => (
            <View
              key={item.id}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: theme.spacing.sm,
                borderTopWidth: 1,
                borderTopColor: theme.colors.border,
                paddingTop: theme.spacing.sm,
              }}
            >
              <View style={{ flex: 1, gap: 2 }}>
                <AppText variant="bodyMd" numberOfLines={1}>
                  {item.label}
                </AppText>
                <AppText variant="mono" color={theme.colors.mutedForeground}>
                  {importStatusLabel(item.status)}
                  {item.status === "succeeded"
                    ? ` · ${importSummary(item)}`
                    : ""}
                  {` · ${formatPersonDate(item.createdAt)}`}
                </AppText>
                {item.status === "failed" && item.error !== null ? (
                  <AppText variant="mono" color={theme.colors.destructive}>
                    {item.error}
                  </AppText>
                ) : null}
              </View>
              <AppButton
                label="Delete"
                variant="ghost"
                size="sm"
                onPress={() => confirmDelete(item.id, item.label)}
              />
            </View>
          ))}
        </View>
      ) : null}
    </Surface>
  );
}
