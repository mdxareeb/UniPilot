import { useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { FileText, Image as ImageIcon } from "lucide-react-native";

import { AppText } from "@/components/AppText";
import { Surface } from "@/components/Surface";
import { openMaterialFile } from "@/features/materials/queries";
import { MotionEnter } from "@/motion/MotionEnter";
import { useTheme } from "@/theme/ThemeProvider";

import type { PersonMedia, PersonTimelineMessage } from "./types";
import { formatByteSize, formatMessageTime } from "./values";

function MaterialRow({ media }: { media: PersonMedia }) {
  const theme = useTheme();
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const Icon = media.mimeType === "image/jpeg" || media.mimeType === "image/png"
    ? ImageIcon
    : FileText;

  const open = async () => {
    if (opening || media.storagePath === null) return;
    setOpening(true);
    setError(null);
    const result = await openMaterialFile({
      name: media.name,
      mimeType: media.mimeType,
      storagePath: media.storagePath,
    });
    setOpening(false);
    if (result.error !== null) setError(result.error);
  };

  return (
    <View style={{ gap: theme.spacing.xxs }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Open ${media.name}`}
        disabled={media.storagePath === null || opening}
        onPress={() => void open()}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: theme.spacing.sm,
          borderRadius: theme.radii.nested,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.muted,
          paddingHorizontal: theme.spacing.sm,
          paddingVertical: theme.spacing.sm,
          opacity: media.storagePath === null ? 0.6 : 1,
        }}
      >
        <Icon size={16} color={theme.colors.mutedForeground} />
        <View style={{ flex: 1, gap: 2 }}>
          <AppText variant="bodyMd" numberOfLines={2}>
            {media.name}
          </AppText>
          <AppText variant="mono" color={theme.colors.mutedForeground}>
            {formatByteSize(media.sizeBytes) || "File"}
          </AppText>
        </View>
        {opening ? (
          <ActivityIndicator size="small" color={theme.colors.mutedForeground} />
        ) : null}
      </Pressable>
      {error !== null ? (
        <AppText variant="mono" color={theme.colors.destructive}>
          {error}
        </AppText>
      ) : null}
    </View>
  );
}

export function TimelineMessage({
  message,
  index,
  showDay,
  dayLabel,
}: {
  message: PersonTimelineMessage;
  index: number;
  showDay: boolean;
  dayLabel: string;
}) {
  const theme = useTheme();
  const body =
    message.body.trim() !== ""
      ? message.body
      : message.media.length > 0
        ? "Shared a file"
        : "";

  return (
    <MotionEnter index={Math.min(index, 6)}>
      <View style={{ gap: theme.spacing.xs }}>
        {showDay ? (
          <AppText
            variant="caps"
            color={theme.colors.mutedForeground}
            style={{ marginTop: theme.spacing.sm }}
          >
            {dayLabel}
          </AppText>
        ) : null}

        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: theme.spacing.sm,
            flexWrap: "wrap",
          }}
        >
          <AppText variant="mono" color={theme.colors.mutedForeground}>
            {formatMessageTime(message.sentAt)}
          </AppText>
          {message.groupName ? (
            <View
              style={{
                borderRadius: theme.radii.pill,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.muted,
                paddingHorizontal: theme.spacing.sm,
                paddingVertical: 2,
              }}
            >
              <AppText variant="caps" color={theme.colors.mutedForeground}>
                {message.groupName}
              </AppText>
            </View>
          ) : null}
          <AppText variant="caps" color={theme.colors.mutedForeground}>
            {message.source === "live" ? "Live" : "Imported"}
          </AppText>
        </View>

        {body !== "" ? (
          <Surface
            fill="solid"
            elevation="raised"
            radius="nested"
            padding={theme.spacing.md}
          >
            <AppText variant="bodyMd" selectable>
              {body}
            </AppText>
          </Surface>
        ) : null}

        {message.media.length > 0 ? (
          <View style={{ gap: theme.spacing.xs }}>
            {message.media.map((media) => (
              <MaterialRow key={media.documentId} media={media} />
            ))}
          </View>
        ) : null}
      </View>
    </MotionEnter>
  );
}
