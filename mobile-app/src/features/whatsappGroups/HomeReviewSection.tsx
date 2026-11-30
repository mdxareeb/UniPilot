import { Inbox } from "lucide-react-native";
import { View } from "react-native";

import { AppText } from "@/components/AppText";
import { Card } from "@/components/ui/Card";
import { AppButton } from "@/components/ui/AppButton";
import { StatusPill } from "@/components/ui/StatusPill";
import { useTheme } from "@/theme/ThemeProvider";

import { ReviewCard } from "./ReviewCard";
import { ReviewModePicker } from "./ReviewModePicker";
import type { DecisionOutcome } from "./reviewActions";
import type { GroupCandidateItem, LiveReviewMode } from "./types";

type HomeReviewSectionProps = {
  items: GroupCandidateItem[];
  mode: LiveReviewMode;
  onDecide: (
    id: string,
    decision: "confirm" | "reject",
  ) => Promise<DecisionOutcome>;
  onMode: (mode: LiveReviewMode) => Promise<{ error: string | null }>;
  onOpen: () => void;
};

/**
 * The Home inbox for live WhatsApp sync. It exists only while suggestions are
 * waiting, so a quiet queue leaves Home unchanged. The newest three items can
 * be settled in place; the rest (and the full history) live on WhatsApp.
 */
export function HomeReviewSection({
  items,
  mode,
  onDecide,
  onMode,
  onOpen,
}: HomeReviewSectionProps) {
  const theme = useTheme();
  const visible = items.slice(0, 3);
  const headline =
    items.length === 1
      ? "1 WhatsApp suggestion is waiting"
      : `${items.length} WhatsApp suggestions are waiting`;

  return (
    <View style={{ gap: theme.spacing.md }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: theme.spacing.md,
        }}
      >
        <View
          style={{
            width: 40,
            height: 40,
            borderRadius: 20,
            backgroundColor: theme.colors.muted,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Inbox size={19} color={theme.colors.foreground} />
        </View>
        <View style={{ flex: 1, gap: theme.spacing.xxs }}>
          <AppText variant="caps" color={theme.colors.mutedForeground}>
            Needs your review
          </AppText>
          <AppText variant="headlineMd">{headline}</AppText>
        </View>
        <StatusPill label={`${items.length}`} tone="solid" />
      </View>

      <AppText variant="bodyMd" color={theme.colors.mutedForeground}>
        Deadlines and exams from your college groups. Add the right ones;
        dismiss the rest.
      </AppText>

      <Card padding={theme.spacing.lg}>
        <ReviewModePicker mode={mode} onChange={onMode} />
      </Card>

      <ReviewCard items={visible} onDecide={onDecide} />

      <AppButton
        label={
          items.length > visible.length
            ? `Review all ${items.length} in WhatsApp`
            : "Open WhatsApp groups"
        }
        variant="secondary"
        fullWidth
        onPress={onOpen}
      />
    </View>
  );
}
