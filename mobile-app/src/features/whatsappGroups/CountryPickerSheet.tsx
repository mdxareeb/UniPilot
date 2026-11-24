import { useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import { Check } from "lucide-react-native";

import { AppText } from "@/components/AppText";
import { Notice } from "@/components/Notice";
import { Input } from "@/components/Input";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { useTheme } from "@/theme/ThemeProvider";

import {
  COUNTRIES,
  searchCountries,
  type CountryOption,
} from "./countries";

/** Searchable country/region dialling-code picker. */
export function CountryPickerSheet({
  visible,
  selectedCode,
  onSelect,
  onClose,
}: {
  visible: boolean;
  selectedCode: string;
  onSelect: (country: CountryOption) => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const [query, setQuery] = useState("");
  const results = useMemo(() => searchCountries(query), [query]);

  const choose = (country: CountryOption) => {
    setQuery("");
    onSelect(country);
    onClose();
  };

  return (
    <BottomSheet
      visible={visible}
      onClose={() => {
        setQuery("");
        onClose();
      }}
      title="Country code"
      subtitle="Choose the country your WhatsApp number is registered in"
    >
      <Input
        label="Search"
        value={query}
        onChangeText={setQuery}
        placeholder="Country name, ISO code or +dial code"
        autoCapitalize="none"
        returnKeyType="search"
      />
      {results.length === 0 ? (
        <Notice>No country matches that search.</Notice>
      ) : (
        <View style={{ gap: theme.spacing.xxs }}>
          {results.map((country) => {
            const selected = country.code === selectedCode;
            return (
              <Pressable
                key={country.code}
                accessibilityRole="button"
                accessibilityLabel={`${country.name}, plus ${country.dial}${
                  selected ? ", selected" : ""
                }`}
                accessibilityState={{ selected }}
                onPress={() => choose(country)}
                style={{
                  minHeight: 52,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: theme.spacing.md,
                  paddingVertical: theme.spacing.sm,
                  paddingHorizontal: theme.spacing.xs,
                  borderBottomWidth: 1,
                  borderBottomColor: theme.colors.border,
                }}
              >
                <View
                  style={{
                    width: 40,
                    height: 32,
                    borderRadius: theme.radii.control,
                    backgroundColor: selected
                      ? theme.colors.inverted
                      : theme.colors.muted,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <AppText
                    variant="mono"
                    color={
                      selected
                        ? theme.colors.onInverted
                        : theme.colors.mutedForeground
                    }
                  >
                    {country.code}
                  </AppText>
                </View>
                <View style={{ flex: 1, gap: theme.spacing.xxs }}>
                  <AppText variant="bodyMd">{country.name}</AppText>
                  <AppText variant="mono" color={theme.colors.mutedForeground}>
                    +{country.dial}
                  </AppText>
                </View>
                {selected ? (
                  <Check size={18} color={theme.colors.foreground} />
                ) : null}
              </Pressable>
            );
          })}
        </View>
      )}
      <AppText variant="mono" color={theme.colors.mutedForeground}>
        {COUNTRIES.length} countries and regions
      </AppText>
    </BottomSheet>
  );
}
