import { render, screen, fireEvent } from "@testing-library/react";
import { useRouter, useSearchParams, usePathname } from "next/navigation";
import { vi } from "vitest";
import Sort from "./sort";

vi.mock("next/navigation", () => ({
  useRouter: vi.fn(),
  useSearchParams: vi.fn(),
  usePathname: vi.fn(),
}));

describe("Sort", () => {
  const push = vi.fn();
  const replace = vi.fn();

  beforeEach(() => {
    push.mockClear();
    replace.mockClear();
    window.localStorage.clear();
    vi.mocked(useRouter).mockReturnValue({
      push,
      replace,
    } as ReturnType<typeof useRouter>);
    vi.mocked(usePathname).mockReturnValue("/transactions");
  });

  it("pre-fills sort from localStorage when no URL param is present", () => {
    window.localStorage.setItem("transactions-sort-preference", "amount-asc");
    vi.mocked(useSearchParams).mockReturnValue(
      new URLSearchParams("") as ReturnType<typeof useSearchParams>,
    );

    render(<Sort />);

    expect(replace).toHaveBeenCalledWith(
      "/transactions?sort=amount-asc",
      { scroll: false }
    );
  });

  it("leaves an existing URL sort param untouched", () => {
    window.localStorage.setItem("transactions-sort-preference", "amount-asc");
    vi.mocked(useSearchParams).mockReturnValue(
      new URLSearchParams("sort=date-asc") as ReturnType<typeof useSearchParams>,
    );

    render(<Sort />);

    expect(replace).not.toHaveBeenCalled();
  });

  it("saves the preference only when the user explicitly changes the sort", () => {
    vi.mocked(useSearchParams).mockReturnValue(
      new URLSearchParams("") as ReturnType<typeof useSearchParams>,
    );

    render(<Sort />);
    expect(window.localStorage.getItem("transactions-sort-preference")).toBeNull();

    fireEvent.change(screen.getByLabelText(/sort transactions/i), {
      target: { value: "amount-desc" },
    });

    expect(window.localStorage.getItem("transactions-sort-preference")).toBe(
      "amount-desc"
    );
    expect(push).toHaveBeenCalledWith(
      "/transactions?sort=amount-desc",
      { scroll: false }
    );
  });
});