import React from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useForm, FormProvider } from "react-hook-form";
import NotificationsSection, {
  DEFAULT_NOTIFICATION_SETTINGS,
  countActiveNotifications,
  migrateNotificationSettings,
  type NotificationSettingsState,
  type NotificationTypeKey,
} from "./notifications-section";

const TestWrapper = ({ children }: { children: React.ReactNode }) => {
  const methods = useForm();
  return <FormProvider {...methods}>{children}</FormProvider>;
};

function getDesktopMatrix() {
  return within(screen.getByTestId("notif-matrix-desktop"));
}

const TYPE_LABELS: Record<NotificationTypeKey, string> = {
  transactionAlerts: "Transaction alerts",
  securityAlerts: "Security notifications",
  productUpdates: "Product updates",
  marketing: "Marketing and announcements",
};

function desktopCheckbox(typeKey: NotificationTypeKey, channel: string) {
  const label = TYPE_LABELS[typeKey];
  const pattern = new RegExp(`${label}.*${channel}`, "i");
  return getDesktopMatrix().getByRole("checkbox", { name: pattern });
}

function allDesktopCheckboxes() {
  return getDesktopMatrix().getAllByRole("checkbox");
}

describe("migrateNotificationSettings", () => {
  it("returns defaults for null, undefined, primitives, and arrays", () => {
    expect(migrateNotificationSettings(null)).toEqual(
      DEFAULT_NOTIFICATION_SETTINGS,
    );
    expect(migrateNotificationSettings(undefined)).toEqual(
      DEFAULT_NOTIFICATION_SETTINGS,
    );
    expect(migrateNotificationSettings("invalid")).toEqual(
      DEFAULT_NOTIFICATION_SETTINGS,
    );
    expect(migrateNotificationSettings([])).toEqual(
      DEFAULT_NOTIFICATION_SETTINGS,
    );
  });

  it("migrates legacy flat boolean shape into nested channel preferences", () => {
    const legacy = {
      transactionAlerts: true,
      securityAlerts: true,
      productUpdates: false,
      marketing: true,
      emailChannel: true,
      pushChannel: false,
      smsChannel: true,
      emailDigestFrequency: "daily",
      pushDigestFrequency: "weekly",
    };

    expect(migrateNotificationSettings(legacy)).toEqual({
      transactionAlerts: { email: true, push: false, sms: true },
      securityAlerts: { email: true, push: false, sms: true },
      productUpdates: { email: false, push: false, sms: false },
      marketing: { email: true, push: false, sms: true },
      emailDigestFrequency: "daily",
      pushDigestFrequency: "weekly",
      smsDigestFrequency: "immediate",
    });
  });

  it("preserves nested shape and fills missing digest frequencies with defaults", () => {
    const nested = {
      transactionAlerts: { email: false, push: true, sms: true },
      securityAlerts: { email: true, push: true, sms: false },
      productUpdates: { email: false, push: false, sms: false },
      marketing: { email: true, push: false, sms: false },
      emailDigestFrequency: "weekly",
      pushDigestFrequency: "invalid-value",
    };

    expect(migrateNotificationSettings(nested)).toEqual({
      transactionAlerts: { email: false, push: true, sms: true },
      securityAlerts: { email: true, push: true, sms: false },
      productUpdates: { email: false, push: false, sms: false },
      marketing: { email: true, push: false, sms: false },
      emailDigestFrequency: "weekly",
      pushDigestFrequency: "immediate",
      smsDigestFrequency: "immediate",
    });
  });
});

describe("countActiveNotifications", () => {
  it("counts enabled type-channel pairs and excludes digest frequencies", () => {
    expect(countActiveNotifications(DEFAULT_NOTIFICATION_SETTINGS)).toBe(6);

    const custom: NotificationSettingsState = {
      transactionAlerts: { email: true, push: true, sms: true },
      securityAlerts: { email: true, push: false, sms: false },
      productUpdates: { email: false, push: false, sms: false },
      marketing: { email: false, push: false, sms: false },
      emailDigestFrequency: "daily",
      pushDigestFrequency: "weekly",
      smsDigestFrequency: "daily",
    };
    expect(countActiveNotifications(custom)).toBe(4);
  });
});

describe("NotificationsSection", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    delete process.env.NEXT_PUBLIC_API_BASE_URL;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders 12 checkboxes (4 types x 3 channels) in the desktop matrix with table semantics", () => {
    render(
      <TestWrapper>
        <NotificationsSection />
      </TestWrapper>,
    );

    const table = screen.getByRole("table", {
      name: /Notification type and delivery channel matrix/i,
    });
    expect(table).toBeInTheDocument();
    expect(within(table).getAllByRole("columnheader")).toHaveLength(4);
    expect(allDesktopCheckboxes()).toHaveLength(12);
  });

  it("renders mobile stacked layout with 12 labelled checkboxes", () => {
    render(
      <TestWrapper>
        <NotificationsSection />
      </TestWrapper>,
    );

    const mobileContainer = screen.getByTestId("notif-matrix-mobile");
    const mobileCheckboxes = within(mobileContainer).getAllByRole("checkbox");
    expect(mobileCheckboxes).toHaveLength(12);
  });

  it("hydrates nested settings from localStorage on mount", () => {
    const customSettings: NotificationSettingsState = {
      ...DEFAULT_NOTIFICATION_SETTINGS,
      marketing: { email: true, push: false, sms: true },
    };
    localStorage.setItem(
      "notification_preferences",
      JSON.stringify(customSettings),
    );

    render(
      <TestWrapper>
        <NotificationsSection />
      </TestWrapper>,
    );

    expect(desktopCheckbox("marketing", "email")).toBeChecked();
    expect(desktopCheckbox("marketing", "push")).not.toBeChecked();
    expect(desktopCheckbox("marketing", "sms")).toBeChecked();
  });

  it("migrates legacy flat localStorage payload on mount", () => {
    const oldPayload = {
      transactionAlerts: true,
      securityAlerts: true,
      productUpdates: false,
      marketing: true,
      emailChannel: true,
      pushChannel: false,
      smsChannel: false,
    };
    localStorage.setItem(
      "notification_preferences",
      JSON.stringify(oldPayload),
    );

    render(
      <TestWrapper>
        <NotificationsSection />
      </TestWrapper>,
    );

    expect(desktopCheckbox("transactionAlerts", "email")).toBeChecked();
    expect(desktopCheckbox("transactionAlerts", "push")).not.toBeChecked();
    expect(desktopCheckbox("marketing", "email")).toBeChecked();
    expect(desktopCheckbox("productUpdates", "email")).not.toBeChecked();
    expect(screen.getByTestId("digest-email-immediate")).toBeChecked();
  });

  it("updates setting when a checkbox is clicked", async () => {
    render(
      <TestWrapper>
        <NotificationsSection />
      </TestWrapper>,
    );

    const smsCheckbox = desktopCheckbox("transactionAlerts", "sms");
    expect(smsCheckbox).not.toBeChecked();

    await userEvent.click(smsCheckbox);
    expect(smsCheckbox).toBeChecked();

    await userEvent.click(smsCheckbox);
    expect(smsCheckbox).not.toBeChecked();
  });

  it("handles successful save via mock API", async () => {
    process.env.NEXT_PUBLIC_API_BASE_URL = "http://localhost:3000";

    const fetchSpy = vi.spyOn(global, "fetch").mockImplementation(() => {
      return new Promise((resolve) => {
        setTimeout(
          () => resolve({ ok: true, json: async () => ({}) } as Response),
          100,
        );
      });
    });

    render(
      <TestWrapper>
        <NotificationsSection />
      </TestWrapper>,
    );

    const saveButton = screen.getByRole("button", {
      name: /Save notification settings/i,
    });
    await userEvent.click(saveButton);

    expect(
      screen.getByRole("button", { name: /Saving.../i }),
    ).toBeInTheDocument();
    expect(saveButton).toBeDisabled();

    await waitFor(
      () => {
        expect(
          screen.getByText(
            "Notification preferences updated. Critical alerts remain prioritized.",
          ),
        ).toBeInTheDocument();
      },
      { timeout: 2000 },
    );

    expect(fetchSpy).toHaveBeenCalledWith(
      "http://localhost:3000/api/user/preferences/notifications",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify(DEFAULT_NOTIFICATION_SETTINGS),
      }),
    );

    expect(localStorage.getItem("notification_preferences")).toEqual(
      JSON.stringify(DEFAULT_NOTIFICATION_SETTINGS),
    );
  });

  it("handles failed save via mock API", async () => {
    process.env.NEXT_PUBLIC_API_BASE_URL = "http://localhost:3000";

    vi.spyOn(global, "fetch").mockImplementation(() => {
      return new Promise((resolve) => {
        setTimeout(() => resolve({ ok: false } as Response), 100);
      });
    });

    render(
      <TestWrapper>
        <NotificationsSection />
      </TestWrapper>,
    );

    const saveButton = screen.getByRole("button", {
      name: /Save notification settings/i,
    });
    await userEvent.click(saveButton);

    await waitFor(
      () => {
        expect(
          screen.getByText("Failed to save preferences. Please try again."),
        ).toBeInTheDocument();
      },
      { timeout: 2000 },
    );
  });

  it("falls back to timer mock if no BASE_URL", async () => {
    render(
      <TestWrapper>
        <NotificationsSection />
      </TestWrapper>,
    );

    const saveButton = screen.getByRole("button", {
      name: /Save notification settings/i,
    });

    const marketingEmail = desktopCheckbox("marketing", "email");
    await userEvent.click(marketingEmail);
    await userEvent.click(saveButton);

    await waitFor(() => {
      expect(
        screen.getByText(
          "Notification preferences updated. Critical alerts remain prioritized.",
        ),
      ).toBeInTheDocument();
    });

    const stored = JSON.parse(
      localStorage.getItem("notification_preferences") || "{}",
    );
    expect(stored.marketing.email).toBe(true);
  });
});

// ─── Digest Frequency Tests ─────────────────────────────────────────────────

describe("NotificationsSection – digest frequency", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    delete process.env.NEXT_PUBLIC_API_BASE_URL;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders digest frequency selectors for each active channel", () => {
    render(
      <TestWrapper>
        <NotificationsSection />
      </TestWrapper>,
    );

    // Email and push have enabled types by default
    expect(
      screen.getByTestId("digest-email-immediate"),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId("digest-push-immediate"),
    ).toBeInTheDocument();

    // SMS has no enabled types by default, so its selector is hidden
    expect(
      screen.queryByTestId("digest-sms-immediate"),
    ).not.toBeInTheDocument();
  });

  it("shows SMS digest selector when any SMS notification is enabled", async () => {
    render(
      <TestWrapper>
        <NotificationsSection />
      </TestWrapper>,
    );

    await userEvent.click(desktopCheckbox("securityAlerts", "sms"));

    expect(
      screen.getByTestId("digest-sms-immediate"),
    ).toBeInTheDocument();
  });

  it("persists digest frequency changes to localStorage on save", async () => {
    render(
      <TestWrapper>
        <NotificationsSection />
      </TestWrapper>,
    );

    await userEvent.click(screen.getByTestId("digest-email-daily"));

    const saveButton = screen.getByRole("button", {
      name: /Save notification settings/i,
    });
    await userEvent.click(saveButton);

    await waitFor(() => {
      expect(
        screen.getByText(
          "Notification preferences updated. Critical alerts remain prioritized.",
        ),
      ).toBeInTheDocument();
    });

    const stored = JSON.parse(
      localStorage.getItem("notification_preferences") || "{}",
    );
    expect(stored.emailDigestFrequency).toBe("daily");
    expect(stored.pushDigestFrequency).toBe("immediate");
  });

  it("sends digest frequency in API payload", async () => {
    process.env.NEXT_PUBLIC_API_BASE_URL = "http://localhost:3000";

    const fetchSpy = vi.spyOn(global, "fetch").mockImplementation(() => {
      return new Promise((resolve) => {
        setTimeout(
          () => resolve({ ok: true, json: async () => ({}) } as Response),
          100,
        );
      });
    });

    render(
      <TestWrapper>
        <NotificationsSection />
      </TestWrapper>,
    );

    await userEvent.click(screen.getByTestId("digest-email-weekly"));

    const saveButton = screen.getByRole("button", {
      name: /Save notification settings/i,
    });
    await userEvent.click(saveButton);

    await waitFor(
      () => {
        expect(
          screen.getByText(
            "Notification preferences updated. Critical alerts remain prioritized.",
          ),
        ).toBeInTheDocument();
      },
      { timeout: 2000 },
    );

    const body = JSON.parse(
      (fetchSpy.mock.calls[0]?.[1] as RequestInit)?.body as string,
    );
    expect(body.emailDigestFrequency).toBe("weekly");
  });

  it("applies digest frequencies to all channels independently", async () => {
    render(
      <TestWrapper>
        <NotificationsSection />
      </TestWrapper>,
    );

    // Enable SMS for one type
    await userEvent.click(desktopCheckbox("transactionAlerts", "sms"));

    await userEvent.click(screen.getByTestId("digest-email-daily"));
    await userEvent.click(screen.getByTestId("digest-push-weekly"));
    await userEvent.click(screen.getByTestId("digest-sms-daily"));

    expect(screen.getByTestId("digest-email-daily")).toBeChecked();
    expect(screen.getByTestId("digest-push-weekly")).toBeChecked();
    expect(screen.getByTestId("digest-sms-daily")).toBeChecked();
  });

  it("hides digest selector when all notification types for that channel are disabled", async () => {
    render(
      <TestWrapper>
        <NotificationsSection />
      </TestWrapper>,
    );

    expect(
      screen.getByTestId("digest-email-immediate"),
    ).toBeInTheDocument();

    await userEvent.click(desktopCheckbox("transactionAlerts", "email"));
    await userEvent.click(desktopCheckbox("securityAlerts", "email"));
    await userEvent.click(desktopCheckbox("productUpdates", "email"));

    expect(
      screen.queryByTestId("digest-email-immediate"),
    ).not.toBeInTheDocument();
  });
});
