"use client";

import { useState, useEffect, useId } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FormMessage } from "@/components/ui/form";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useSearchHighlight } from "@/hooks/useSearchHighlight";

/** Available digest frequency options for each notification channel. */
export type DigestFrequency = "immediate" | "daily" | "weekly";

export const DIGEST_FREQUENCY_LABELS: Record<DigestFrequency, string> = {
  immediate: "Immediate",
  daily: "Daily digest",
  weekly: "Weekly digest",
};

export interface ChannelPreferences {
  email: boolean;
  push: boolean;
  sms: boolean;
}

export type NotificationTypeKey =
  | "transactionAlerts"
  | "securityAlerts"
  | "productUpdates"
  | "marketing";

export type NotificationChannelKey = keyof ChannelPreferences;

export interface NotificationSettingsState {
  transactionAlerts: ChannelPreferences;
  securityAlerts: ChannelPreferences;
  productUpdates: ChannelPreferences;
  marketing: ChannelPreferences;
  /** Digest frequency for email channel. Defaults to "immediate". */
  emailDigestFrequency: DigestFrequency;
  /** Digest frequency for push channel. Defaults to "immediate". */
  pushDigestFrequency: DigestFrequency;
  /** Digest frequency for SMS channel. Defaults to "immediate". */
  smsDigestFrequency: DigestFrequency;
}

/**
 * Default notification preferences. Exported so a parent surface (e.g. the
 * settings summary cards) can own the same initial state when it lifts this
 * section into a controlled component.
 */
export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettingsState = {
  transactionAlerts: { email: true, push: true, sms: false },
  securityAlerts: { email: true, push: true, sms: false },
  productUpdates: { email: true, push: true, sms: false },
  marketing: { email: false, push: false, sms: false },
  emailDigestFrequency: "immediate",
  pushDigestFrequency: "immediate",
  smsDigestFrequency: "immediate",
};

const NOTIFICATION_TYPES = [
  {
    key: "transactionAlerts" as const,
    label: "Transaction alerts",
    description:
      "Receive deposits, withdrawals, and transfer status changes as they happen.",
  },
  {
    key: "securityAlerts" as const,
    label: "Security notifications",
    description:
      "Get alerted for sign-ins, password resets, and suspicious activity.",
    badge: "Critical",
  },
  {
    key: "productUpdates" as const,
    label: "Product updates",
    description:
      "Receive updates when new features or policy changes affect your account.",
  },
  {
    key: "marketing" as const,
    label: "Marketing and announcements",
    description:
      "Optional campaigns, launch notes, and educational content.",
  },
] as const;

const CHANNELS = [
  {
    key: "email" as const,
    label: "Email",
    digestField: "emailDigestFrequency" as const,
  },
  {
    key: "push" as const,
    label: "Push",
    digestField: "pushDigestFrequency" as const,
  },
  {
    key: "sms" as const,
    label: "SMS",
    digestField: "smsDigestFrequency" as const,
  },
] as const;

function isValidDigestFrequency(value: unknown): value is DigestFrequency {
  return value === "immediate" || value === "daily" || value === "weekly";
}

function cloneDefaultSettings(): NotificationSettingsState {
  return {
    transactionAlerts: { ...DEFAULT_NOTIFICATION_SETTINGS.transactionAlerts },
    securityAlerts: { ...DEFAULT_NOTIFICATION_SETTINGS.securityAlerts },
    productUpdates: { ...DEFAULT_NOTIFICATION_SETTINGS.productUpdates },
    marketing: { ...DEFAULT_NOTIFICATION_SETTINGS.marketing },
    emailDigestFrequency: DEFAULT_NOTIFICATION_SETTINGS.emailDigestFrequency,
    pushDigestFrequency: DEFAULT_NOTIFICATION_SETTINGS.pushDigestFrequency,
    smsDigestFrequency: DEFAULT_NOTIFICATION_SETTINGS.smsDigestFrequency,
  };
}

/**
 * Migrates raw persisted notification settings (including the legacy flat
 * boolean shape `{ transactionAlerts, emailChannel, … }` or partial payloads)
 * into the current nested `NotificationSettingsState`.
 */
export function migrateNotificationSettings(
  raw: unknown,
): NotificationSettingsState {
  const defaults = cloneDefaultSettings();

  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return defaults;
  }

  const obj = raw as Record<string, unknown>;

  const legacyEmail =
    typeof obj.emailChannel === "boolean" ? obj.emailChannel : true;
  const legacyPush =
    typeof obj.pushChannel === "boolean" ? obj.pushChannel : true;
  const legacySms =
    typeof obj.smsChannel === "boolean" ? obj.smsChannel : false;

  const resolveType = (typeKey: NotificationTypeKey): ChannelPreferences => {
    const val = obj[typeKey];
    const fallback = defaults[typeKey];

    if (typeof val === "object" && val !== null && !Array.isArray(val)) {
      const nested = val as Record<string, unknown>;
      return {
        email: typeof nested.email === "boolean" ? nested.email : fallback.email,
        push: typeof nested.push === "boolean" ? nested.push : fallback.push,
        sms: typeof nested.sms === "boolean" ? nested.sms : fallback.sms,
      };
    }

    if (typeof val === "boolean") {
      return {
        email: val && legacyEmail,
        push: val && legacyPush,
        sms: val && legacySms,
      };
    }

    return { ...fallback };
  };

  return {
    transactionAlerts: resolveType("transactionAlerts"),
    securityAlerts: resolveType("securityAlerts"),
    productUpdates: resolveType("productUpdates"),
    marketing: resolveType("marketing"),
    emailDigestFrequency: isValidDigestFrequency(obj.emailDigestFrequency)
      ? obj.emailDigestFrequency
      : defaults.emailDigestFrequency,
    pushDigestFrequency: isValidDigestFrequency(obj.pushDigestFrequency)
      ? obj.pushDigestFrequency
      : defaults.pushDigestFrequency,
    smsDigestFrequency: isValidDigestFrequency(obj.smsDigestFrequency)
      ? obj.smsDigestFrequency
      : defaults.smsDigestFrequency,
  };
}

/**
 * Count how many notification preferences are currently enabled. Used by the
 * settings summary "Alerts enabled" card so the number tracks real state.
 *
 * Counts enabled notification-type × channel pairs (max 12); digest frequency
 * strings are excluded.
 */
export function countActiveNotifications(
  settings: NotificationSettingsState,
): number {
  let count = 0;
  for (const type of NOTIFICATION_TYPES) {
    const channels = settings[type.key];
    for (const channel of CHANNELS) {
      if (channels[channel.key]) {
        count++;
      }
    }
  }
  return count;
}

function isChannelEnabled(
  settings: NotificationSettingsState,
  channel: NotificationChannelKey,
): boolean {
  return NOTIFICATION_TYPES.some((type) => settings[type.key][channel]);
}

// ─── Digest Frequency Selector ───────────────────────────────────────────────

interface DigestFrequencySelectorProps {
  value: DigestFrequency;
  channel: NotificationChannelKey;
  channelLabel: string;
  channelEnabled: boolean;
  onChange: (freq: DigestFrequency) => void;
}

/**
 * Radio-group-style selector for choosing digest frequency per channel.
 *
 * Accessibility:
 * - Uses native radio inputs inside a fieldset for keyboard navigation.
 * - Hidden when no notification type is enabled for the channel.
 */
function DigestFrequencySelector({
  value,
  channel,
  channelLabel,
  channelEnabled,
  onChange,
}: DigestFrequencySelectorProps) {
  const legendId = useId();

  if (!channelEnabled) {
    return null;
  }

  const options: DigestFrequency[] = ["immediate", "daily", "weekly"];

  return (
    <fieldset
      aria-labelledby={legendId}
      className="rounded-xl border border-zinc-200/80 bg-white p-3 dark:border-white/10 dark:bg-white/5"
    >
      <legend id={legendId} className="sr-only">
        {channelLabel} digest frequency
      </legend>
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
          {channelLabel} frequency:
        </span>
        {options.map((freq) => {
          const inputId = `digest-${channel}-${freq}`;
          return (
            <label
              key={freq}
              htmlFor={inputId}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-within:ring-2 focus-within:ring-zinc-900 focus-within:ring-offset-1 dark:focus-within:ring-white ${
                value === freq
                  ? "border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-900"
                  : "border-zinc-300 bg-transparent text-zinc-700 hover:border-zinc-400 dark:border-zinc-700 dark:text-zinc-300 dark:hover:border-zinc-500"
              }`}
            >
              <input
                type="radio"
                id={inputId}
                name={`digest-frequency-${channel}`}
                value={freq}
                checked={value === freq}
                onChange={() => onChange(freq)}
                data-testid={`digest-${channel}-${freq}`}
                className="sr-only"
              />
              {DIGEST_FREQUENCY_LABELS[freq]}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

// ─── Notifications Section ───────────────────────────────────────────────────

interface NotificationsSectionProps {
  /**
   * Controlled notification state. When provided the component renders this
   * value and reports edits through `onSettingsChange`. When omitted the
   * section manages its own internal state (standalone use).
   */
  settings?: NotificationSettingsState;
  onSettingsChange?: (next: NotificationSettingsState) => void;
  /**
   * Called with the saved settings once a save succeeds, so a parent
   * tracking a dirty/unsaved-changes flag can clear it. Not called when the
   * save fails.
   */
  onSaved?: (saved: NotificationSettingsState) => void;
  /** Label of a control to scroll to and briefly highlight from settings search. */
  highlightedSearchLabel?: string | null;
}

export default function NotificationsSection({
  settings: controlledSettings,
  onSettingsChange,
  onSaved,
  highlightedSearchLabel = null,
}: NotificationsSectionProps = {}) {
  const [internalSettings, setInternalSettings] =
    useState<NotificationSettingsState>(DEFAULT_NOTIFICATION_SETTINGS);
  const settings = controlledSettings ?? internalSettings;
  const [statusMessage, setStatusMessage] = useState("");
  const [statusType, setStatusType] = useState<"success" | "error">("success");
  const [isSaving, setIsSaving] = useState(false);

  useSearchHighlight(highlightedSearchLabel);

  useEffect(() => {
    try {
      const stored = localStorage.getItem("notification_preferences");
      if (stored) {
        const parsed: unknown = JSON.parse(stored);
        setInternalSettings(migrateNotificationSettings(parsed));
      }
    } catch (_e) {
      // Ignore parse errors or disabled storage
    }
  }, []);

  /**
   * Persists the notification preferences to storage.
   * Prioritizes a mock API base URL if available, falling back to localStorage.
   *
   * SECURITY NOTE: Only safe notification preferences are persisted.
   * Do not attach PII or sensitive tokens in this client payload.
   */
  const handleSave = async () => {
    setIsSaving(true);
    setStatusMessage("");

    try {
      localStorage.setItem(
        "notification_preferences",
        JSON.stringify(settings),
      );

      const baseUrl = process.env.NEXT_PUBLIC_API_BASE_URL;
      if (baseUrl) {
        const res = await fetch(
          `${baseUrl}/api/user/preferences/notifications`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(settings),
          },
        );
        if (!res.ok) throw new Error("API failed");
      } else {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }

      setStatusType("success");
      setStatusMessage(
        "Notification preferences updated. Critical alerts remain prioritized.",
      );
      onSaved?.(settings);
    } catch (_error) {
      setStatusType("error");
      setStatusMessage("Failed to save preferences. Please try again.");
    } finally {
      setIsSaving(false);
    }
  };

  const updateChannelPreference = (
    typeKey: NotificationTypeKey,
    channelKey: NotificationChannelKey,
    value: boolean,
  ) => {
    if (settings[typeKey][channelKey] === value) return;

    const next: NotificationSettingsState = {
      ...settings,
      [typeKey]: { ...settings[typeKey], [channelKey]: value },
    };

    if (onSettingsChange) {
      onSettingsChange(next);
    } else {
      setInternalSettings(next);
    }
  };

  const updateDigestFrequency = (
    field:
      | "emailDigestFrequency"
      | "pushDigestFrequency"
      | "smsDigestFrequency",
    value: DigestFrequency,
  ) => {
    if (settings[field] === value) return;

    const next: NotificationSettingsState = { ...settings, [field]: value };

    if (onSettingsChange) {
      onSettingsChange(next);
    } else {
      setInternalSettings(next);
    }
  };

  const desktopCheckboxId = (typeKey: string, channelKey: string) =>
    `notif-desktop-${typeKey}-${channelKey}`;
  const mobileCheckboxId = (typeKey: string, channelKey: string) =>
    `notif-mobile-${typeKey}-${channelKey}`;

  const anyChannelEnabled = CHANNELS.some((channel) =>
    isChannelEnabled(settings, channel.key),
  );

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1.1fr)_minmax(320px,0.9fr)]">
      <Card className="border-zinc-200 bg-white/90 shadow-sm dark:border-white/10 dark:bg-white/5">
        <CardHeader className="border-b border-zinc-200/80 dark:border-white/10">
          <CardTitle className="font-general text-2xl text-zinc-950 dark:text-white">
            Notification preferences
          </CardTitle>
          <CardDescription className="text-zinc-600 dark:text-zinc-400">
            Choose which events to receive and which channels to deliver them
            on. Each combination can be set independently.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6 pt-6">
          {/* ── Desktop: matrix table ── */}
          <div
            role="table"
            aria-label="Notification type and delivery channel matrix"
            className="hidden md:block"
            data-testid="notif-matrix-desktop"
          >
            <div
              role="row"
              className="grid grid-cols-[1fr_80px_80px_80px] gap-4 border-b border-border px-4 pb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground"
            >
              <div role="columnheader">Notification type</div>
              <div role="columnheader" className="text-center">
                Email
              </div>
              <div role="columnheader" className="text-center">
                Push
              </div>
              <div role="columnheader" className="text-center">
                SMS
              </div>
            </div>

            {NOTIFICATION_TYPES.map((type, idx) => (
              <div
                key={type.key}
                role="row"
                data-search-label={type.label}
                className={`grid grid-cols-[1fr_80px_80px_80px] gap-4 px-4 py-3 ${
                  idx < NOTIFICATION_TYPES.length - 1
                    ? "border-b border-border/50"
                    : ""
                }`}
              >
                <div role="cell">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-zinc-900 dark:text-white">
                      {type.label}
                    </span>
                    {"badge" in type && type.badge ? (
                      <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-300">
                        {type.badge}
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                    {type.description}
                  </p>
                </div>

                {CHANNELS.map((channel) => (
                  <div
                    key={channel.key}
                    role="cell"
                    className="flex items-center justify-center"
                  >
                    <Checkbox
                      id={desktopCheckboxId(type.key, channel.key)}
                      checked={settings[type.key][channel.key]}
                      onCheckedChange={(checked) =>
                        updateChannelPreference(
                          type.key,
                          channel.key,
                          checked === true,
                        )
                      }
                      aria-label={`${type.label}, ${channel.key} channel`}
                    />
                  </div>
                ))}
              </div>
            ))}
          </div>

          {/* ── Mobile: stacked layout ── */}
          <div className="space-y-4 md:hidden" data-testid="notif-matrix-mobile">
            {NOTIFICATION_TYPES.map((type) => (
              <div
                key={type.key}
                className="rounded-2xl border border-zinc-200/80 bg-white p-4 dark:border-white/10 dark:bg-white/5"
              >
                <div className="mb-3">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-zinc-900 dark:text-white">
                      {type.label}
                    </span>
                    {"badge" in type && type.badge ? (
                      <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-300">
                        {type.badge}
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                    {type.description}
                  </p>
                </div>

                <div className="space-y-2">
                  {CHANNELS.map((channel) => (
                    <label
                      key={channel.key}
                      htmlFor={mobileCheckboxId(type.key, channel.key)}
                      className="flex cursor-pointer items-center gap-3 rounded-lg px-1 py-1.5 transition-colors hover:bg-zinc-50 dark:hover:bg-white/5"
                    >
                      <Checkbox
                        id={mobileCheckboxId(type.key, channel.key)}
                        checked={settings[type.key][channel.key]}
                        onCheckedChange={(checked) =>
                          updateChannelPreference(
                            type.key,
                            channel.key,
                            checked === true,
                          )
                        }
                      />
                      <span className="text-sm text-zinc-700 dark:text-zinc-300">
                        {channel.label}
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {/* ── Digest frequencies per active channel ── */}
          {anyChannelEnabled ? (
            <div
              className="space-y-3 rounded-2xl border border-zinc-200 bg-zinc-50 p-4 dark:border-white/10 dark:bg-white/5"
              data-testid="digest-frequency-section"
            >
              <div>
                <h3 className="text-sm font-medium text-zinc-900 dark:text-white">
                  Digest frequency
                </h3>
                <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                  Choose how often notifications are batched for each active
                  delivery channel.
                </p>
              </div>
              <div className="space-y-2.5">
                {CHANNELS.map((channel) => (
                  <DigestFrequencySelector
                    key={channel.key}
                    value={settings[channel.digestField]}
                    channel={channel.key}
                    channelLabel={channel.label}
                    channelEnabled={isChannelEnabled(settings, channel.key)}
                    onChange={(freq) =>
                      updateDigestFrequency(channel.digestField, freq)
                    }
                  />
                ))}
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card className="border-zinc-200 bg-white/90 shadow-sm dark:border-white/10 dark:bg-white/5">
        <CardHeader className="border-b border-zinc-200/80 dark:border-white/10">
          <CardTitle className="font-general text-xl text-zinc-950 dark:text-white">
            Delivery windows
          </CardTitle>
          <CardDescription className="text-zinc-600 dark:text-zinc-400">
            Quiet hours and response expectations help users understand how
            alerts are routed.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 pt-6">
          <div className="rounded-2xl border border-zinc-200 bg-zinc-50 p-4 dark:border-white/10 dark:bg-white/5">
            <p className="text-sm font-medium text-zinc-900 dark:text-white">
              Quiet hours
            </p>
            <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
              10:00 PM to 6:00 AM local time. Security alerts bypass quiet
              hours.
            </p>
          </div>
          <div className="rounded-2xl border border-zinc-200 bg-zinc-50 p-4 dark:border-white/10 dark:bg-white/5">
            <p className="text-sm font-medium text-zinc-900 dark:text-white">
              Channel fallback order
            </p>
            <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
              Push, then email, then SMS for urgent account protection notices.
            </p>
          </div>
          <Button onClick={handleSave} disabled={isSaving}>
            {isSaving ? "Saving..." : "Save notification settings"}
          </Button>
          <div aria-live="polite" aria-atomic="true">
            {statusMessage ? (
              <div
                className={`rounded-2xl border px-4 py-3 ${
                  statusType === "success"
                    ? "border-success/20 bg-success/10"
                    : "border-destructive/20 bg-destructive/10"
                }`}
              >
                <FormMessage
                  variant={statusType}
                  className={
                    statusType === "success"
                      ? "text-success"
                      : "text-destructive"
                  }
                >
                  {statusMessage}
                </FormMessage>
              </div>
            ) : null}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
