import { useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  View,
} from "react-native";
import { Check, ChevronDown } from "lucide-react-native";

import { AppText } from "@/components/AppText";
import { Notice } from "@/components/Notice";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { useTheme } from "@/theme/ThemeProvider";

import {
  LIVE_REVIEW_MODE_LABELS,
  LIVE_REVIEW_MODES,
  type LiveReviewMode,
} from "./types";

const MODE_COPY: Record<LiveReviewMode, string> = {
  manual: "Every new item waits here for your decision.",
  balanced: "Confident, dated items are added; undated or uncertain ones wait here.",
  automatic:
    "Every safe item is added automatically. Events without a date wait for review.",
};

type ReviewModePickerProps = {
  mode: LiveReviewMode;
  onChange: (mode: LiveReviewMode) => Promise<{ error: string | null }>;
  disabled?: boolean;
};

/**
 * The student's live-sync choice: ask first, review only the uncertain items,
 * or add automatically. It applies to messages extracted from now on; the
 * existing queue is never changed behind the student's back.
 *
 * A dropdown, not a chip row: three labels cannot share one phone line without
 * wrapping into an uneven block. The field stays one line and the sheet carries
 * the explanations.
 */
export function ReviewModePicker({
  mode,
  onChange,
  disabled = false,
}: ReviewModePickerProps) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const choose = async (next: LiveReviewMode) => {
    if (busy || next === mode) return;
    setBusy(true);
    setError(null);
    const result = await onChange(next);
    setBusy(false);
    if (result.error !== null) setError(result.error);
  };

  const inactive = disabled || busy;

  return (
    <View style={{ gap: theme.spacing.sm }}>
      <AppText variant="caps" color={theme.colors.mutedForeground}>
        When new items arrive
      </AppText>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`When new items arrive: ${LIVE_REVIEW_MODE_LABELS[mode]}`}
        accessibilityState={{ expanded: open, disabled: inactive }}
        disabled={inactive}
        onPress={() => setOpen(true)}
        style={{
          minHeight: 52,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: theme.spacing.md,
          paddingHorizontal: theme.spacing.lg,
          borderRadius: theme.radii.control,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.card,
          opacity: inactive ? 0.55 : 1,
        }}
      >
        <AppText variant="bodyMd">{LIVE_REVIEW_MODE_LABELS[mode]}</AppText>
        {busy ? (
          <ActivityIndicator
            size="small"
            color={theme.colors.mutedForeground}
          />
        ) : (
          <ChevronDown size={18} color={theme.colors.mutedForeground} />
        )}
      </Pressable>

      <AppText variant="mono" color={theme.colors.mutedForeground}>
        {MODE_COPY[mode]} Applies to new messages only.
      </AppText>

      {error !== null ? <Notice tone="error">{error}</Notice> : null}

      <BottomSheet
        visible={open}
        onClose={() => setOpen(false)}
        title="When new items arrive"
        subtitle="Applies to new messages only; existing suggestions stay here"
      >
        <View style={{ gap: theme.spacing.xxs }}>
          {LIVE_REVIEW_MODES.map((value, index) => {
            const selected = value === mode;
            return (
              <View key={value}>
                {index > 0 ? (
                  <View
                    style={{
                      height: 1,
                      backgroundColor: theme.colors.border,
                    }}
                  />
                ) : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${LIVE_REVIEW_MODE_LABELS[value]}${
                    selected ? ", selected" : ""
                  }`}
                  accessibilityState={{ selected }}
                  onPress={() => {
                    setOpen(false);
                    void choose(value);
                  }}
                  style={{
                    minHeight: 64,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: theme.spacing.md,
                    paddingVertical: theme.spacing.sm,
                  }}
                >
                  <View style={{ flex: 1, gap: theme.spacing.xxs }}>
                    <AppText variant="bodyMd">
                      {LIVE_REVIEW_MODE_LABELS[value]}
                    </AppText>
                    <AppText
                      variant="mono"
                      color={theme.colors.mutedForeground}
                    >
                      {MODE_COPY[value]}
                    </AppText>
                  </View>
                  {selected ? (
                    <Check size={18} color={theme.colors.foreground} />
                  ) : null}
                </Pressable>
              </View>
            );
          })}
        </View>
      </BottomSheet>
    </View>
  );
}
