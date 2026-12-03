import { ActivityIndicator, View } from "react-native";

import { AppText } from "@/components/AppText";
import { AppButton } from "@/components/ui/AppButton";
import { Surface } from "@/components/Surface";
import { useTheme } from "@/theme/ThemeProvider";

import type { PersonSummary } from "./types";
import { formatMessageDay } from "./values";

export function SummaryCard({
  summary,
  busy,
  error,
  onRefresh,
}: {
  summary: PersonSummary | null;
  busy: boolean;
  error: string | null;
  onRefresh: () => void;
}) {
  const theme = useTheme();
  const pending = busy || summary?.status === "pending";
  const ready = summary?.status === "ready" && summary.text !== null;
  const unavailable = summary?.status === "unavailable";
  const failed = summary?.status === "failed";

  return (
    <Surface
      fill="solid"
      elevation="raised"
      radius="card"
      padding={theme.spacing.lg}
      style={{ gap: theme.spacing.sm }}
    >
      <AppText variant="caps" color={theme.colors.mutedForeground}>
        AI summary
      </AppText>

      {ready ? (
        <>
          <AppText variant="bodyMd">{summary?.text}</AppText>
          {(summary?.topics ?? []).length > 0 ? (
            <View
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                gap: theme.spacing.xs,
              }}
            >
              {(summary?.topics ?? []).map((topic) => (
                <View
                  key={topic}
                  style={{
                    borderRadius: theme.radii.pill,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.muted,
                    paddingHorizontal: theme.spacing.sm,
                    paddingVertical: theme.spacing.xxs,
                  }}
                >
                  <AppText variant="mono" color={theme.colors.mutedForeground}>
                    {topic}
                  </AppText>
                </View>
              ))}
            </View>
          ) : null}
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: theme.spacing.sm,
            }}
          >
            <AppText variant="mono" color={theme.colors.mutedForeground}>
              {summary?.generatedAt
                ? `AI-generated · ${formatMessageDay(summary.generatedAt)}`
                : "AI-generated"}
              {summary?.stale ? " · based on earlier messages" : ""}
            </AppText>
            <AppButton
              label={summary?.stale ? "Refresh" : "Regenerate"}
              variant="ghost"
              size="sm"
              disabled={busy}
              onPress={onRefresh}
            />
          </View>
        </>
      ) : pending ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: theme.spacing.sm,
          }}
        >
          <ActivityIndicator color={theme.colors.foreground} />
          <AppText
            variant="bodyMd"
            color={theme.colors.mutedForeground}
            style={{ flex: 1 }}
          >
            Reading the messages and writing a short summary…
          </AppText>
        </View>
      ) : unavailable ? (
        <>
          <AppText variant="bodyMd" color={theme.colors.mutedForeground}>
            {summary?.error ??
              "AI summaries aren't available on this server. The timeline still works."}
          </AppText>
        </>
      ) : failed ? (
        <>
          <AppText variant="bodyMd" color={theme.colors.destructive}>
            {summary?.error ?? "The summary couldn't be generated."}
          </AppText>
          <AppButton
            label="Try again"
            variant="secondary"
            size="sm"
            disabled={busy}
            onPress={onRefresh}
            style={{ alignSelf: "flex-start" }}
          />
        </>
      ) : (
        <>
          <AppText variant="bodyMd" color={theme.colors.mutedForeground}>
            A short digest of what this person posts. It is generated from the
            stored messages only.
          </AppText>
          <AppButton
            label="Generate summary"
            variant="secondary"
            size="sm"
            disabled={busy}
            onPress={onRefresh}
            style={{ alignSelf: "flex-start" }}
          />
        </>
      )}

      {error !== null ? (
        <AppText variant="mono" color={theme.colors.destructive}>
          {error}
        </AppText>
      ) : null}
    </Surface>
  );
}
