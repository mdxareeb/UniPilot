import { useCallback, useState } from "react";
import { Pressable, View } from "react-native";
import { ChevronDown } from "lucide-react-native";

import { AppText } from "@/components/AppText";
import { AppButton } from "@/components/ui/AppButton";
import { Input } from "@/components/Input";
import { Notice } from "@/components/Notice";
import { useTheme } from "@/theme/ThemeProvider";

import { CountryPickerSheet } from "./CountryPickerSheet";
import {
  defaultCountryCode,
  findCountry,
  type CountryOption,
} from "./countries";
import {
  LOCAL_PHONE_REJECTION_COPY,
  assemblePhone,
} from "./phone";
import type { ActionResult } from "./useGroupSync";

type PhoneLinkFormProps = {
  onSubmit: (digits: string) => Promise<ActionResult>;
  /** Why the last attempt failed (sanitized server copy), if it did. */
  lastError: string | null;
};

function initialCountryCode(): string {
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions();
    return defaultCountryCode(resolved.locale, resolved.timeZone);
  } catch {
    return "IN";
  }
}

/**
 * Start a pairing-code link. The country block owns the dialling code; the
 * number field is the local part only. The two are combined into E.164 digits
 * here, so `+91…` and a bare local number can no longer become different
 * values. The full number is sent once and not kept afterwards.
 */
export function PhoneLinkForm({ onSubmit, lastError }: PhoneLinkFormProps) {
  const theme = useTheme();
  const [countryCode, setCountryCode] = useState(initialCountryCode);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [phone, setPhone] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const country: CountryOption = findCountry(countryCode) ?? findCountry("IN")!;

  const submit = useCallback(async () => {
    if (busy) return;
    setSubmitError(null);
    const result = assemblePhone(country.dial, phone);
    if (!result.ok) {
      setFieldError(LOCAL_PHONE_REJECTION_COPY[result.reason]);
      return;
    }
    setFieldError(null);
    setBusy(true);
    const outcome = await onSubmit(result.digits);
    setBusy(false);
    if (outcome.error !== null) setSubmitError(outcome.error);
    else setPhone("");
  }, [busy, country.dial, onSubmit, phone]);

  return (
    <View style={{ gap: theme.spacing.md }}>
      <View style={{ gap: theme.spacing.xs }}>
        <AppText variant="caps" color={theme.colors.mutedForeground}>
          Country
        </AppText>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Country code, ${country.name}, plus ${country.dial}. Change country`}
          testID="whatsapp-country-field"
          disabled={busy}
          onPress={() => setPickerOpen(true)}
          style={{
            minHeight: 48,
            flexDirection: "row",
            alignItems: "center",
            gap: theme.spacing.sm,
            borderRadius: theme.radii.control,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.card,
            paddingHorizontal: theme.spacing.md,
            paddingVertical: theme.spacing.sm,
            opacity: busy ? 0.5 : 1,
          }}
        >
          <View
            style={{
              minWidth: 36,
              height: 28,
              borderRadius: theme.radii.control,
              backgroundColor: theme.colors.muted,
              alignItems: "center",
              justifyContent: "center",
              paddingHorizontal: theme.spacing.xs,
            }}
          >
            <AppText variant="mono" color={theme.colors.mutedForeground}>
              {country.code}
            </AppText>
          </View>
          <AppText variant="bodyMd" style={{ flex: 1 }} numberOfLines={1}>
            {country.name}
          </AppText>
          <AppText variant="mono" color={theme.colors.mutedForeground}>
            +{country.dial}
          </AppText>
          <ChevronDown size={16} color={theme.colors.mutedForeground} />
        </Pressable>
      </View>

      <Input
        label="WhatsApp number"
        value={phone}
        onChangeText={(value) => {
          setPhone(value);
          if (fieldError !== null) setFieldError(null);
        }}
        placeholder="Local number"
        keyboardType="phone-pad"
        autoComplete="tel"
        textContentType="telephoneNumber"
        returnKeyType="go"
        onSubmitEditing={() => void submit()}
        editable={!busy}
        error={fieldError}
        testID="whatsapp-phone-input"
      />
      <AppText variant="mono" color={theme.colors.mutedForeground}>
        Enter the local number only. +{country.dial} is added automatically; a
        leading 0 is removed.
      </AppText>
      <AppButton
        label={busy ? "Requesting…" : "Get pairing code"}
        onPress={() => void submit()}
        disabled={busy}
        style={{ alignSelf: "stretch" }}
      />
      {submitError !== null ? <Notice tone="error">{submitError}</Notice> : null}
      {submitError === null && lastError !== null ? (
        <Notice tone="error">{lastError}</Notice>
      ) : null}

      <CountryPickerSheet
        visible={pickerOpen}
        selectedCode={country.code}
        onClose={() => setPickerOpen(false)}
        onSelect={(next) => {
          setCountryCode(next.code);
          setFieldError(null);
        }}
      />
    </View>
  );
}
