import { beforeEach, describe, expect, it, vi } from "vitest";
import HelpPage from "./page";

const redirect = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({
  redirect: (destination: string) => redirect(destination),
}));

describe("Help page redirect", () => {
  beforeEach(() => {
    redirect.mockClear();
  });

  it("redirects to the support page when no search query is provided", async () => {
    await HelpPage({ searchParams: Promise.resolve({}) });

    expect(redirect).toHaveBeenCalledWith("/help/support");
  });

  it("forwards a trimmed search query to the support page", async () => {
    await HelpPage({ searchParams: Promise.resolve({ q: " wallet " }) });

    expect(redirect).toHaveBeenCalledWith("/help/support?q=wallet");
  });

  it("limits the forwarded search query to 200 characters", async () => {
    const query = "a".repeat(205);

    await HelpPage({ searchParams: Promise.resolve({ q: query }) });

    expect(redirect).toHaveBeenCalledWith(`/help/support?q=${"a".repeat(200)}`);
  });

  it("omits an empty search query", async () => {
    await HelpPage({ searchParams: Promise.resolve({ q: "   " }) });

    expect(redirect).toHaveBeenCalledWith("/help/support");
  });
});
