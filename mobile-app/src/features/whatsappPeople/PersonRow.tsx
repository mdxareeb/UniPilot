import { Pressable, View } from "react-native";
import { ChevronRight } from "lucide-react-native";

import { AppText } from "@/components/AppText";
import { Surface } from "@/components/Surface";
import { MotionEnter } from "@/motion/MotionEnter";
import { useTheme } from "@/theme/ThemeProvider";

import type { PersonListItem } from "./types";
import {
  formatPersonDate,
  importSummary,
  personInitials,
} from "./values";

export function PersonRow({
  person,
  index,
  onPress,
}: {
  person: PersonListItem;
  index: number;
  onPress: () => void;
}) {
  const theme = useTheme();
  const groups = person.groups.slice(0, 2).join(" · ");

  return (
    <MotionEnter index={index}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Open ${person.name}`}
        onPress={onPress}
      >
        <Surface
          fill="solid"
          elevation="raised"
          radius="card"
          padding={theme.spacing.md}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: theme.spacing.md,
          }}
        >
          <View
            style={{
              width: 42,
              height: 42,
              borderRadius: 21,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: theme.colors.muted,
              borderWidth: 1,
              borderColor: theme.colors.border,
            }}
          >
            <AppText variant="label" color={theme.colors.foreground}>
              {personInitials(person.name)}
            </AppText>
          </View>

          <View style={{ flex: 1, gap: theme.spacing.xxs }}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: theme.spacing.xs,
                minWidth: 0,
              }}
            >
              <AppText
                variant="bodyLg"
                numberOfLines={1}
                style={{ flexShrink: 1 }}
              >
                {person.name}
              </AppText>
              {person.isAdmin ? (
                <View
                  style={{
                    paddingHorizontal: theme.spacing.xs,
                    paddingVertical: 2,
                    borderRadius: theme.radii.pill,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.muted,
                  }}
                >
                  <AppText variant="caps" color={theme.colors.primary}>
                    Admin
                  </AppText>
                </View>
              ) : null}
            </View>
            <AppText variant="mono" color={theme.colors.mutedForeground}>
              {person.messageCount === 0
                ? person.isAdmin
                  ? "Group admin"
                  : "In your groups"
                : importSummary(person)}
            </AppText>
            {groups !== "" ? (
              <AppText
                variant="caps"
                color={theme.colors.mutedForeground}
                numberOfLines={1}
              >
                {groups}
              </AppText>
            ) : null}
          </View>

          <View style={{ alignItems: "flex-end", gap: theme.spacing.xxs }}>
            <AppText variant="mono" color={theme.colors.mutedForeground}>
              {formatPersonDate(person.lastMessageAt)}
            </AppText>
            <ChevronRight size={16} color={theme.colors.mutedForeground} />
          </View>
        </Surface>
      </Pressable>
    </MotionEnter>
  );
}
