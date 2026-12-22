import { test as base, expect } from "@playwright/test";
import { installApiMocks } from "./api-mocks";

/**
 * Shared Playwright test fixture.
 *
 * Import `test` and `expect` from this module in specs that trigger backend
 * requests. The auto-installed `apiMocks` fixture fulfills those requests
 * deterministically via `page.route()` (see `./api-mocks.ts`), so the suite
 * passes with no live backend running.
 */
export const test = base.extend<{ apiMocks: void }>({
  apiMocks: [
    async ({ page }, use) => {
      await installApiMocks(page);
      await use();
    },
    { auto: true },
  ],
});

export { expect, installApiMocks };
