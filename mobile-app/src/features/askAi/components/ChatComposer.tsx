import { ActivityIndicator, Pressable, TextInput, View } from "react-native";
import Animated from "react-native-reanimated";
import { ArrowUp, Paperclip } from "lucide-react-native";

import { tapFeedback } from "@/lib/haptics";
import { usePressScale } from "@/motion/pressFeedback";
import { useTheme } from "@/theme/ThemeProvider";
import { CHAT_MESSAGE_MAX_LENGTH } from "../chatValues";

type ChatComposerProps = {
  value: string;
  onChangeText: (value: string) => void;
  onSend: () => void;
  disabled: boolean;
  /** A truthful reason shown as the field's placeholder when disabled. */
  placeholder: string;
  /** Opens the file picker; omitted on screens without upload support. */
  onUpload?: () => void;
  uploading?: boolean;
  uploadDisabled?: boolean;
};

/** The pinned Ask AI input: one file action, Geist text, one send action. */
export function ChatComposer({
  value,
  onChangeText,
  onSend,
  disabled,
  placeholder,
  onUpload,
  uploading = false,
  uploadDisabled = false,
}: ChatComposerProps) {
  const theme = useTheme();
  const canSend = !disabled && value.trim() !== "";
  const canUpload =
    onUpload !== undefined && !uploading && !uploadDisabled;
  const sendPress = usePressScale(canSend);
  const uploadPress = usePressScale(canUpload);

  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "flex-end",
        gap: theme.spacing.sm,
        padding: theme.spacing.sm,
        borderRadius: theme.radii.card,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.card,
      }}
    >
      <Animated.View style={uploadPress.animatedStyle}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Upload a file for Ask AI"
          accessibilityState={{ disabled: !canUpload, busy: uploading }}
          disabled={!canUpload}
          onPress={() => {
            tapFeedback();
            onUpload?.();
          }}
          onPressIn={uploadPress.onPressIn}
          onPressOut={uploadPress.onPressOut}
          style={{
            width: 40,
            height: 44,
            alignItems: "center",
            justifyContent: "center",
            opacity: canUpload || uploading ? 1 : 0.45,
          }}
        >
          {uploading ? (
            <ActivityIndicator
              size="small"
              color={theme.colors.mutedForeground}
            />
          ) : (
            <Paperclip
              size={19}
              color={
                canUpload
                  ? theme.colors.foreground
                  : theme.colors.mutedForeground
              }
            />
          )}
        </Pressable>
      </Animated.View>
      <TextInput
        accessibilityLabel="Ask AI question"
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={theme.colors.mutedForeground}
        editable={!disabled}
        multiline
        maxLength={CHAT_MESSAGE_MAX_LENGTH}
        textAlignVertical="top"
        style={{
          flex: 1,
          minHeight: 44,
          maxHeight: 120,
          paddingHorizontal: theme.spacing.sm,
          paddingTop: theme.spacing.sm,
          paddingBottom: theme.spacing.sm,
          color: theme.colors.foreground,
          fontFamily: theme.fontFamily.bodyRegular,
          fontSize: 16,
          lineHeight: 22,
          opacity: disabled ? 0.55 : 1,
        }}
      />
      <Animated.View style={sendPress.animatedStyle}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Send question"
          accessibilityState={{ disabled: !canSend, busy: disabled }}
          disabled={!canSend}
          onPress={() => {
            tapFeedback();
            onSend();
          }}
          onPressIn={sendPress.onPressIn}
          onPressOut={sendPress.onPressOut}
          style={{
            width: 44,
            height: 44,
            borderRadius: 22,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: canSend
              ? theme.colors.primary
              : theme.colors.muted,
          }}
        >
          <ArrowUp
            size={20}
            color={
              canSend ? theme.colors.onPrimary : theme.colors.mutedForeground
            }
          />
        </Pressable>
      </Animated.View>
    </View>
  );
}
