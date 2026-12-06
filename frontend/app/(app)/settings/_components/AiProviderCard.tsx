"use client";

import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Divider } from "@/components/ui/Divider";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";

type Provider = "google" | "anthropic" | "openai" | "other";

type Status =
  | { configured: false }
  | {
      configured: true;
      provider: Provider;
      keyHint: string;
      customBaseUrl: string | null;
      customModel: string | null;
      isEnabled: boolean;
      validatedAt: string | null;
    };

const PROVIDERS: ReadonlyArray<{
  value: Provider;
  label: string;
  model: string;
}> = [
  { value: "google", label: "Google", model: "gemini-4-hydrogen" },
  { value: "anthropic", label: "Anthropic", model: "claude-sonnet-5-5" },
  { value: "openai", label: "OpenAI", model: "gpt-6.2-sol" },
  { value: "other", label: "Other", model: "OpenAI-compatible" },
];

function providerLabel(provider: Provider): string {
  return PROVIDERS.find((item) => item.value === provider)?.label ?? provider;
}

function providerModel(provider: Provider): string {
  return PROVIDERS.find((item) => item.value === provider)?.model ?? "";
}

function isStatus(value: unknown): value is Status {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  if (record.configured === false) return true;
  return (
    record.configured === true &&
    typeof record.provider === "string" &&
    typeof record.keyHint === "string" &&
    typeof record.isEnabled === "boolean"
  );
}

async function request(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  body?: unknown,
): Promise<Status> {
  const response = await fetch("/api/profile/ai-key", {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) {
    const message =
      typeof data === "object" &&
      data !== null &&
      typeof (data as { error?: unknown }).error === "string"
        ? (data as { error: string }).error
        : "Something went wrong. Please try again.";
    throw new Error(message);
  }
  if (!isStatus(data)) throw new Error("The server returned an unusable response.");
  return data;
}

export function AiProviderCard() {
  const [status, setStatus] = useState<Status | null>(null);
  const [provider, setProvider] = useState<Provider>("google");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const applyStatus = useCallback((next: Status) => {
    setStatus(next);
    if (next.configured) {
      setProvider(next.provider);
      setBaseUrl(next.customBaseUrl ?? "");
      setModel(next.customModel ?? "");
    }
  }, []);

  useEffect(() => {
    let active = true;
    void request("GET")
      .then((next) => {
        if (active) applyStatus(next);
      })
      .catch((caught: unknown) => {
        if (active) {
          setError(caught instanceof Error ? caught.message : "Couldn't load your AI key.");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [applyStatus]);

  const save = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await request("POST", {
        provider,
        apiKey,
        ...(provider === "other"
          ? { customBaseUrl: baseUrl, customModel: model || null }
          : {}),
        isEnabled: status?.configured ? status.isEnabled : true,
      });
      applyStatus(next);
      setApiKey("");
      setNotice("Key verified and saved.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Couldn't save the key.");
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (enabled: boolean) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      applyStatus(await request("PATCH", { isEnabled: enabled }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Couldn't update the key.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      applyStatus(await request("DELETE"));
      setConfirmRemove(false);
      setApiKey("");
      setBaseUrl("");
      setModel("");
      setNotice("Key removed. Ask AI uses UniPilot's Gemini quota again.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Couldn't remove the key.");
    } finally {
      setBusy(false);
    }
  };

  const preset = provider === "other" ? null : providerModel(provider);

  return (
    <Card className="flex min-w-0 flex-col gap-5 p-5 sm:p-6">
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-headline-md">AI provider (BYOK)</h2>
          {status?.configured ? (
            <Badge variant={status.isEnabled ? "dark" : "outline"} size="sm">
              {status.isEnabled ? "Active" : "Disabled"}
            </Badge>
          ) : (
            <Badge variant="outline" size="sm">
              UniPilot quota
            </Badge>
          )}
        </div>
        <p className="text-body-md text-muted-foreground">
          Attach your own API key for Ask AI. When it is disabled or absent,
          UniPilot uses its built-in Gemini quota.
        </p>
        {status?.configured ? (
          <p className="font-mono text-label-caps text-muted-foreground">
            {providerLabel(status.provider)} · {status.keyHint}
            {status.isEnabled
              ? " · your key is used for Ask AI"
              : " · disabled, built-in Gemini is used"}
          </p>
        ) : null}
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="flex min-w-0 flex-col gap-2">
          <span className="text-label-caps uppercase text-muted-foreground">
            Provider
          </span>
          <Select
            value={provider}
            onChange={(value) => setProvider(value as Provider)}
            options={PROVIDERS.map((item) => ({
              value: item.value,
              label: item.label,
            }))}
            aria-label="AI provider"
          />
        </label>

        <label className="flex min-w-0 flex-col gap-2">
          <span className="text-label-caps uppercase text-muted-foreground">
            API key
          </span>
          <Input
            type="password"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            placeholder={
              status?.configured ? "Enter a new key to replace" : "Paste your API key"
            }
            autoComplete="off"
            aria-label="API key"
          />
        </label>

        {provider === "other" ? (
          <>
            <label className="flex min-w-0 flex-col gap-2 sm:col-span-2">
              <span className="text-label-caps uppercase text-muted-foreground">
                Base URL
              </span>
              <Input
                type="url"
                value={baseUrl}
                onChange={(event) => setBaseUrl(event.target.value)}
                placeholder="https://api.example.com/v1"
                aria-label="Base URL"
              />
            </label>
            <label className="flex min-w-0 flex-col gap-2 sm:col-span-2">
              <span className="text-label-caps uppercase text-muted-foreground">
                Model ID (optional)
              </span>
              <Input
                value={model}
                onChange={(event) => setModel(event.target.value)}
                placeholder="gpt-4o-mini"
                aria-label="Model ID"
              />
            </label>
          </>
        ) : (
          <p className="self-end text-label-sm text-muted-foreground sm:col-span-2">
            {providerLabel(provider)} · {preset}
          </p>
        )}
      </div>

      {error !== null ? (
        <p className="rounded-base border border-destructive/40 bg-destructive/10 px-3 py-2 text-label-sm text-destructive">
          {error}
        </p>
      ) : null}
      {notice !== null ? (
        <p className="rounded-base border border-border bg-muted px-3 py-2 text-label-sm text-foreground">
          {notice}
        </p>
      ) : null}

      <Divider />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          {status?.configured ? (
            <>
              <Switch
                checked={status.isEnabled}
                label="Use my AI key"
                onCheckedChange={(checked) => void toggle(checked)}
                disabled={busy}
              />
              <span className="text-label-sm text-muted-foreground">
                Use my key
              </span>
            </>
          ) : (
            <span className="text-label-sm text-muted-foreground">
              No personal key configured.
            </span>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {status?.configured ? (
            confirmRemove ? (
              <>
                <Button variant="destructive" size="sm" disabled={busy} onClick={() => void remove()}>
                  Remove key
                </Button>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirmRemove(false)}>
                  Keep
                </Button>
              </>
            ) : (
              <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirmRemove(true)}>
                Remove key
              </Button>
            )
          ) : null}
          <Button
            variant="primary"
            size="sm"
            disabled={busy || loading || apiKey.trim() === ""}
            onClick={() => void save()}
          >
            {busy ? "Verifying…" : "Verify & Save"}
          </Button>
        </div>
      </div>
      <p className="text-label-caps text-muted-foreground">
        Keys are encrypted at rest and never returned to this page. Document OCR
        stays on UniPilot&apos;s built-in engine.
      </p>
    </Card>
  );
}
