import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  ACCOUNT_MANAGEMENT_ARTICLES,
  SECURITY_PRIVACY_ARTICLES,
  SETTINGS_ROUTE,
} from "@/lib/help-articles";

const ROOT = process.cwd();
const ALL_ARTICLES = [
  ...Object.values(ACCOUNT_MANAGEMENT_ARTICLES),
  ...Object.values(SECURITY_PRIVACY_ARTICLES),
];

/** Section values registered in the settings page shell. */
function settingsSections(): string[] {
  const shell = readFileSync(
    join(ROOT, "app/settings/preferences/components/settings-page-shell.tsx"),
    "utf8",
  );
  return Array.from(
    shell.matchAll(/value:\s*"([a-z-]+)"/g),
    (match) => match[1],
  );
}

describe("help articles", () => {
  it("covers all eight previously empty accordion items", () => {
    expect(ALL_ARTICLES.map((article) => article.id).sort()).toEqual(
      [
        "account-deactivation",
        "account-verification",
        "data-protection",
        "linked-accounts",
        "login-issues",
        "profile-settings",
        "report-suspicious",
        "secure-account",
      ].sort(),
    );
  });

  it.each(ALL_ARTICLES.map((article) => [article.id, article] as const))(
    "%s links only to routes that exist",
    (_id, article) => {
      expect(article.links.length).toBeGreaterThan(0);
      const sections = settingsSections();
      for (const link of article.links) {
        const url = new URL(link.href, "https://stellopay.test");
        expect(existsSync(join(ROOT, "app", url.pathname, "page.tsx"))).toBe(
          true,
        );
        if (url.pathname === SETTINGS_ROUTE) {
          expect(sections).toContain(url.searchParams.get("section"));
        }
      }
    },
  );

  it("each article has a title, intro and at least one section with content", () => {
    for (const article of ALL_ARTICLES) {
      expect(article.title).not.toMatch(/coming soon/i);
      expect(article.intro.length).toBeGreaterThan(0);
      expect(article.sections.length).toBeGreaterThan(0);
      for (const section of article.sections) {
        const items =
          (section.steps?.length ?? 0) + (section.bullets?.length ?? 0);
        expect(items + (section.body ? 1 : 0)).toBeGreaterThan(0);
      }
    }
  });

  it("support pages no longer render placeholder copy", () => {
    for (const page of [
      "app/help/support/securityPrivacy/page.tsx",
      "app/help/support/accountManagement/page.tsx",
    ]) {
      expect(readFileSync(join(ROOT, page), "utf8")).not.toMatch(
        /coming soon/i,
      );
    }
  });
});
