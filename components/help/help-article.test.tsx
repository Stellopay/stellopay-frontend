import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { HelpArticleContent } from "@/components/help/help-article";
import { ACCOUNT_MANAGEMENT_ARTICLES } from "@/lib/help-articles";

describe("HelpArticleContent", () => {
  it("renders the title, numbered steps, bullets and related links", () => {
    const article = ACCOUNT_MANAGEMENT_ARTICLES.linkedAccounts;
    render(<HelpArticleContent article={article} />);

    expect(
      screen.getByRole("heading", { level: 1, name: article.title }),
    ).toBeInTheDocument();
    expect(screen.getByText(article.sections[0].steps![0])).toBeInTheDocument();
    expect(
      screen.getByText(article.sections[1].bullets![0]),
    ).toBeInTheDocument();

    const nav = screen.getByRole("navigation", {
      name: `${article.title}: related pages`,
    });
    const link = within(nav).getByRole("link", {
      name: "Open Wallet settings",
    });
    expect(link).toHaveAttribute(
      "href",
      "/settings/preferences?section=wallets",
    );
  });
});
