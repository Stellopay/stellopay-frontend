/**
 * Live backend smoke tests.
 *
 * Tagged `@backend` so the default `npm run test:e2e` run excludes them via
 * `grepInvert` in playwright.config.ts. Run them only when a real backend is
 * configured, e.g.:
 *
 *   E2E_BACKEND=1 NEXT_PUBLIC_API_BASE_URL=http://127.0.0.1:3000/api \
 *     npx playwright test --project=backend
 */
import { expect, test } from "@playwright/test";

test.describe("@backend live backend auth smoke", () => {
  test("login endpoint rejects invalid credentials without a server error", async ({
    request,
    baseURL,
  }) => {
    const apiBase = (
      process.env.NEXT_PUBLIC_API_BASE_URL ??
      `${baseURL ?? "http://127.0.0.1:3000"}/api`
    ).replace(/\/+$/, "");

    const response = await request.post(`${apiBase}/auth/login`, {
      data: {
        email: "nobody@example.com",
        password: "WrongPass1!",
        rememberMe: false,
      },
    });

    // A missing backend typically surfaces as a 404; a live auth endpoint
    // should answer with a client error (400/401/403/422) or a handled 2xx.
    expect(response.status()).toBeLessThan(500);
    expect(response.status()).not.toBe(404);
    expect(
      response.ok() || [400, 401, 403, 422].includes(response.status()),
    ).toBe(true);
  });
});
