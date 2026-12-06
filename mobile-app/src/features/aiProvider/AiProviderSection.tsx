import { useEffect, useState } from "react";
import { Alert, View } from "react-native";

import { AppText } from "@/components/AppText";
import { Divider } from "@/components/Divider";
import { Input } from "@/components/Input";
import { Notice } from "@/components/Notice";
import { Switch } from "@/components/Switch";
import { AppButton } from "@/components/ui/AppButton";
import { FilterChip } from "@/components/ui/FilterChip";
import { StatusPill } from "@/components/ui/StatusPill";
import { useTheme } from "@/theme/ThemeProvider";

import {
  AI_PROVIDER_LABELS,
  AI_PROVIDER_MODELS,
  AI_PROVIDERS,
  type AiProvider,
} from "./types";
import { useAiProvider } from "./useAiProvider";

export function AiProviderSection() {
  const theme = useTheme();
  const state = useAiProvider();
  const [provider, setProvider] = useState<AiProvider>("google");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");

  useEffect(() => {
    if (state.status?.configured) {
      setProvider(state.status.provider);
      setBaseUrl(state.status.customBaseUrl ?? "");
      setModel(state.status.customModel ?? "");
    }
  }, [state.status]);

  if (!state.configured) {
    return (
      <Notice tone="error">
        This build isn&apos;t connected to the UniPilot server, so AI keys
        can&apos;t be managed here.
      </Notice>
    );
  }

  if (state.loading && state.status === null) {
    return (
      <AppText variant="mono" color={theme.colors.mutedForeground}>
        Loading AI provider…
      </AppText>
    );
  }

  const status = state.status;
  const configured = status?.configured === true;
  const enabled = status?.configured === true ? status.isEnabled : false;
  const isOther = provider === "other";

  const save = async () => {
    const ok = await state.save({
      provider,
      apiKey,
      ...(isOther
        ? { customBaseUrl: baseUrl, customModel: model || null }
        : {}),
      isEnabled: configured ? enabled : true,
    });
    if (ok) setApiKey("");
  };

  const confirmRemove = () => {
    Alert.alert(
      "Remove your AI key?",
      "Ask AI will use UniPilot's built-in Gemini quota again. You can add a key later.",
      [
        { text: "Keep", style: "cancel" },
        {
          text: "Remove",
          style: "destructive",
          onPress: () => void state.remove(),
        },
      ],
    );
  };

  return (
    <View style={{ gap: theme.spacing.md }}>
      <View style={{ gap: theme.spacing.xs }}>
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            gap: theme.spacing.sm,
          }}
        >
          <AppText variant="bodyLg">Provider</AppText>
          {configured ? (
            <StatusPill
              label={enabled ? "Active" : "Disabled"}
              tone={enabled ? "solid" : "outline"}
              dot={enabled}
            />
          ) : (
            <StatusPill label="UniPilot quota" tone="outline" />
          )}
        </View>
        <AppText variant="mono" color={theme.colors.mutedForeground}>
          {status?.configured
            ? `${AI_PROVIDER_LABELS[status.provider]} · ${status.keyHint}`
            : "Using UniPilot's built-in Gemini quota."}
        </AppText>
      </View>

      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          gap: theme.spacing.sm,
        }}
      >
        {AI_PROVIDERS.map((value) => (
          <FilterChip
            key={value}
            label={AI_PROVIDER_LABELS[value]}
            active={provider === value}
            onPress={() => {
              setProvider(value);
              state.clearMessages();
            }}
            accessibilityLabel={`Use ${AI_PROVIDER_LABELS[value]} as the AI provider`}
          />
        ))}
      </View>

      <Input
        label="API key"
        value={apiKey}
        onChangeText={setApiKey}
        placeholder={configured ? "Enter a new key to replace" : "Paste your API key"}
        secureTextEntry
        autoCapitalize="none"
        autoComplete="off"
        textContentType="password"
      />

      {isOther ? (
        <>
          <Input
            label="Base URL"
            value={baseUrl}
            onChangeText={setBaseUrl}
            placeholder="https://api.example.com/v1"
            autoCapitalize="none"
            keyboardType="url"
          />
          <Input
            label="Model ID (optional)"
            value={model}
            onChangeText={setModel}
            placeholder="gpt-4o-mini"
            autoCapitalize="none"
          />
        </>
      ) : (
        <AppText variant="mono" color={theme.colors.mutedForeground}>
          {AI_PROVIDER_LABELS[provider]} · {AI_PROVIDER_MODELS[provider]}
        </AppText>
      )}

      {configured ? (
        <>
          <Divider />
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: theme.spacing.md,
            }}
          >
            <View style={{ flex: 1, gap: theme.spacing.xxs }}>
              <AppText variant="bodyMd">Use my key</AppText>
              <AppText variant="mono" color={theme.colors.mutedForeground}>
                {enabled
                  ? "Ask AI uses your provider."
                  : "Disabled; Ask AI uses UniPilot's Gemini."}
              </AppText>
            </View>
            <Switch
              value={enabled}
              onValueChange={(value) => void state.toggle(value)}
              disabled={state.busy}
              accessibilityLabel="Use my AI key"
            />
          </View>
        </>
      ) : null}

      {state.error !== null ? <Notice tone="error">{state.error}</Notice> : null}
      {state.notice !== null ? <Notice>{state.notice}</Notice> : null}

      <View style={{ flexDirection: "row", gap: theme.spacing.sm }}>
        <View style={{ flex: 1 }}>
          <AppButton
            label={state.busy ? "Verifying…" : "Verify & Save"}
            onPress={() => void save()}
            loading={state.busy}
            disabled={state.busy || apiKey.trim() === ""}
            fullWidth
          />
        </View>
        {configured ? (
          <View style={{ flex: 1 }}>
            <AppButton
              label="Remove key"
              variant="secondary"
              onPress={confirmRemove}
              disabled={state.busy}
              fullWidth
            />
          </View>
        ) : null}
      </View>

      <AppText variant="mono" color={theme.colors.mutedForeground}>
        Keys are encrypted at rest and never returned to this screen. Document
        OCR uses UniPilot&apos;s built-in engine.
      </AppText>
    </View>
  );
}
