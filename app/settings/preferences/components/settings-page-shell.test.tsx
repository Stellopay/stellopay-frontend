import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import SettingsPageShell from "./settings-page-shell";

// next/navigation is only available inside the Next.js runtime; stub the two
// hooks the shell calls so it can render under jsdom.
const { routerReplace } = vi.hoisted(() => ({ routerReplace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: routerReplace }),
  usePathname: () => "/settings/preferences",
}));

// AccountSection renders an avatar with next/image, which jsdom cannot load.
vi.mock("next/image", () => ({
  default: ({
    alt,
    priority: _priority,
    ...props
  }: React.ImgHTMLAttributes<HTMLImageElement> & { priority?: boolean }) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img alt={alt} {...props} />
  ),
}));

/** Return the summary card element identified by its label text. */
function summaryValue(label: string): HTMLElement {
  const card = screen
    .getAllByText(label)
    .map((element) => element.closest('[data-slot="card"]'))
    .find((element): element is HTMLElement => element !== null);
  if (!card) throw new Error(`Summary card for "${label}" not found`);
  return card;
}

describe("SettingsPageShell summary cards", () => {
  afterEach(() => {
    cleanup();
  });

  it("derives every summary card value from live state, not hardcoded copy", () => {
    render(<SettingsPageShell />);

    // Defaults: profile fully seeded, 6 notification prefs on, 2FA on, 2 wallets.
    expect(
      within(summaryValue("Profile readiness")).getByText("Complete"),
    ).toBeInTheDocument();
    expect(
      within(summaryValue("Alerts enabled")).getByText("6 active"),
    ).toBeInTheDocument();
    expect(
      within(summaryValue("Security posture")).getByText("2-step on"),
    ).toBeInTheDocument();
    expect(
      within(summaryValue("Wallet coverage")).getByText("2 linked"),
    ).toBeInTheDocument();
    expect(
      within(summaryValue("Statements")).getByText("3 ready"),
    ).toBeInTheDocument();
  });

  it("updates the Alerts enabled card when a notification toggle changes", () => {
    // Open straight on the Notifications section so its toggles are mounted.
    render(<SettingsPageShell initialSection="notifications" />);

    expect(
      within(summaryValue("Alerts enabled")).getByText("6 active"),
    ).toBeInTheDocument();

    // Disable one alert channel in the section editor.
    const transactionEmailCheckbox = within(
      screen.getByTestId("notif-matrix-desktop"),
    ).getByRole("checkbox", {
      name: /transaction alerts, email channel/i,
    });
    fireEvent.click(transactionEmailCheckbox);

    // The always-visible summary card reflects the change immediately.
    expect(
      within(summaryValue("Alerts enabled")).getByText("5 active"),
    ).toBeInTheDocument();
    expect(
      within(summaryValue("Alerts enabled")).queryByText("6 active"),
    ).not.toBeInTheDocument();
  });

  it("renders the Team section when navigated to or initialized with section='team'", () => {
    render(<SettingsPageShell initialSection="team" />);

    expect(screen.getByRole("tab", { name: /team/i })).toHaveAttribute(
      "data-state",
      "active",
    );
    expect(screen.getByTestId("team-section")).toBeInTheDocument();
  });
});

describe("SettingsPageShell unsaved-changes navigation guard", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("does not warn when switching sections with no unsaved changes", async () => {
    const user = userEvent.setup();
    render(<SettingsPageShell />);
    const confirmSpy = vi.spyOn(window, "confirm");

    // Radix's TabsTrigger activates on pointer events, not a bare click, so
    // this needs userEvent (which dispatches the full pointer sequence)
    // rather than fireEvent.click.
    await user.click(screen.getByRole("tab", { name: /notifications/i }));

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(screen.getByRole("tab", { name: /notifications/i })).toHaveAttribute(
      "data-state",
      "active",
    );
  });

  it("warns before switching sections with an unsaved account edit, and stays put if cancelled", async () => {
    const user = userEvent.setup();
    render(<SettingsPageShell />);

    const firstNameInput = screen.getByLabelText(/first name/i);
    fireEvent.change(firstNameInput, { target: { value: "Ada" } });

    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    await user.click(screen.getByRole("tab", { name: /notifications/i }));

    expect(confirmSpy).toHaveBeenCalled();
    expect(screen.getByRole("tab", { name: /account/i })).toHaveAttribute(
      "data-state",
      "active",
    );
  });

  it("allows switching sections with an unsaved edit once the user confirms", async () => {
    const user = userEvent.setup();
    render(<SettingsPageShell />);

    const firstNameInput = screen.getByLabelText(/first name/i);
    fireEvent.change(firstNameInput, { target: { value: "Ada" } });

    vi.spyOn(window, "confirm").mockReturnValue(true);
    await user.click(screen.getByRole("tab", { name: /notifications/i }));

    expect(screen.getByRole("tab", { name: /notifications/i })).toHaveAttribute(
      "data-state",
      "active",
    );
  });

  it("clears the dirty flag after a successful save, so a later navigation is unprompted", async () => {
    const user = userEvent.setup();
    // No NEXT_PUBLIC_API_BASE_URL is configured under test, so the profile
    // client takes its placeholder path and reports the change as staged.
    render(<SettingsPageShell />);

    const firstNameInput = screen.getByLabelText(/first name/i);
    fireEvent.change(firstNameInput, { target: { value: "Ada" } });
    fireEvent.click(
      screen.getByRole("button", { name: /^save changes$/i }),
    );

    await waitFor(
      () =>
        expect(
          screen.getByText(/staged and ready for backend save/i),
        ).toBeInTheDocument(),
      { timeout: 3000 },
    );

    const confirmSpy = vi.spyOn(window, "confirm");
    await user.click(screen.getByRole("tab", { name: /notifications/i }));

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(
      screen.getByRole("tab", { name: /notifications/i }),
    ).toHaveAttribute("data-state", "active");
  });

  it("prevents a tab close/reload when there are unsaved changes", () => {
    render(<SettingsPageShell />);

    const firstNameInput = screen.getByLabelText(/first name/i);
    fireEvent.change(firstNameInput, { target: { value: "Ada" } });

    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
  });

  it("does not prevent a tab close/reload when there are no unsaved changes", () => {
    render(<SettingsPageShell />);

    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
  });
});

describe("SettingsPageShell section commit after discarding changes", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    routerReplace.mockClear();
  });

  it("discarding an unsaved edit commits the pending section and syncs the URL", async () => {
    const user = userEvent.setup();
    render(<SettingsPageShell />);

    fireEvent.change(screen.getByLabelText(/first name/i), {
      target: { value: "Ada" },
    });

    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    await user.click(screen.getByRole("tab", { name: /security/i }));

    expect(confirmSpy).toHaveBeenCalled();
    expect(screen.getByRole("tab", { name: /security/i })).toHaveAttribute(
      "data-state",
      "active",
    );
    // The query string is rewritten without a hash, so any stale #anchor is dropped.
    expect(routerReplace).toHaveBeenCalledWith(
      "/settings/preferences?section=security",
      { scroll: false },
    );
  });

  it("keeping the unsaved edit leaves the section and URL untouched", async () => {
    const user = userEvent.setup();
    render(<SettingsPageShell />);

    fireEvent.change(screen.getByLabelText(/first name/i), {
      target: { value: "Ada" },
    });

    vi.spyOn(window, "confirm").mockReturnValue(false);
    await user.click(screen.getByRole("tab", { name: /security/i }));

    expect(screen.getByRole("tab", { name: /account/i })).toHaveAttribute(
      "data-state",
      "active",
    );
    expect(routerReplace).not.toHaveBeenCalled();
  });
});
