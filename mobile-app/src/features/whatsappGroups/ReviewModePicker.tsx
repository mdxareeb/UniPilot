import { useState } from "react";
import { View } from "react-native";

import { AppText } from "@/components/AppText";
import { ChoiceRow } from "@/components/ChoiceRow";
import { Notice } from "@/components/Notice";
import { useTheme } from "@/theme/ThemeProvider";

import {
  LIVE_REVIEW_MODE_LABELS,
  LIVE_REVIEW_MODES,
  type LiveReviewMode,
} from "./types";

const MODE_COPY: Record<LiveReviewMode, string> = {
  manual: "Every new item waits here for your decision.",
  balanced: "Confident items are added; uncertain ones wait here.",
  automatic:
    "Every safe item is added automatically. Events without a date are skipped.",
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
 */
export function ReviewModePicker({
  mode,
  onChange,
  disabled = false,
}: ReviewModePickerProps) {
  const theme = useTheme();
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

  return (
    <View style={{ gap: theme.spacing.sm }}>
      <ChoiceRow
        label="When new items arrive"
        options={LIVE_REVIEW_MODES.map((value) => ({
          value,
          label: LIVE_REVIEW_MODE_LABELS[value],
        }))}
        value={mode}
        onChange={(value) => void choose(value)}
        disabled={disabled || busy}
      />
      <AppText variant="mono" color={theme.colors.mutedForeground}>
        {MODE_COPY[mode]} Applies to new messages only.
      </AppText>
      {error !== null ? <Notice tone="error">{error}</Notice> : null}
    </View>
  );
}
