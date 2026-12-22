import type { Page, Route } from "@playwright/test";
import type { AccountSummary } from "../../lib/api/transactions";
import type { LoginFormValues } from "../../types/auth";
import type { ProfileData } from "../../types/profile";

/**
 * Shared deterministic backend fixtures for the Playwright E2E matrix.
 *
 * The app is designed to run without a live backend (demo data lives in
 * `lib/demo-data.ts`), but a few client flows still issue fetches to
 * `NEXT_PUBLIC_API_BASE_URL` (default `http://localhost:3000/api`). These
 * handlers fulfill those requests in the browser so the default E2E suite is
 * self-contained and never waits on a missing server.
 *
 * Every payload is typed against the corresponding `lib/api/*` / `types/*`
 * contract so a shape change in the app breaks this fixture at type-check
 * time instead of producing confusing runtime failures.
 */

const MOCK_PROFILE: ProfileData = {
  firstName: "Demo",
  lastName: "User",
  displayName: "Demo User",
  email: "user@example.com",
  timezone: "Africa/Lagos",
  currency: "USD",
  legalEntity: "Demo Labs Inc.",
  billingCountry: "United States",
};

const MOCK_ACCOUNT_SUMMARY: AccountSummary = {
  balance: "$ 2,432 USDC",
  balanceRaw: 2432,
  paidThisMonth: "$ 0",
  paidThisMonthCount: 0,
  toBePaid: "$ 0",
  toBePaidCount: 0,
  walletAddress: "GAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQTCQKRMFYYDENBWHA5DYPSABOV",
  source: "mock",
  network: "stellar",
  nativeBalance: "0",
  spendableBalance: "0",
  isUnfunded: false,
  balances: [],
  trustlines: [],
};

const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
  "access-control-allow-headers":
    "Content-Type, Authorization, Accept, X-Requested-With",
  "access-control-max-age": "600",
  "cache-control": "no-store",
};

const AUTH_REQUEST_DELAY_MS = 500;
const RESEND_REQUEST_DELAY_MS = 400;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fulfillJson(
  route: Route,
  status: number,
  body: unknown,
): Promise<void> {
  await route.fulfill({
    status,
    headers: {
      ...CORS_HEADERS,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

function pathnameOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).pathname;
  } catch {
    return rawUrl;
  }
}

function parseLoginPayload(route: Route): Partial<LoginFormValues> {
  try {
    const body = route.request().postDataJSON() as unknown;
    if (body && typeof body === "object") {
      return body as Partial<LoginFormValues>;
    }
  } catch {
    // Ignore malformed / empty bodies and fall back to the default success.
  }
  return {};
}

/**
 * Installs route handlers for every backend-shaped request the E2E specs can
 * trigger. Handlers are registered on the page so they also cover requests
 * made from the browser context after client-side navigation.
 */
export async function installApiMocks(page: Page): Promise<void> {
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const method = request.method();
    const path = pathnameOf(request.url());

    if (method === "OPTIONS") {
      await route.fulfill({ status: 204, headers: CORS_HEADERS });
      return;
    }

    if (path.endsWith("/auth/login") && method === "POST") {
      const payload = parseLoginPayload(route);
      await delay(AUTH_REQUEST_DELAY_MS);
      if (payload.email === "error@example.com") {
        await fulfillJson(route, 401, {
          error: "Invalid email or password",
        });
      } else {
        await fulfillJson(route, 200, { ok: true });
      }
      return;
    }

    if (path.endsWith("/auth/resend-verification") && method === "POST") {
      await delay(RESEND_REQUEST_DELAY_MS);
      await fulfillJson(route, 200, { ok: true });
      return;
    }

    if (path.endsWith("/auth/verify-email") && method === "POST") {
      await delay(RESEND_REQUEST_DELAY_MS);
      const payload = (() => {
        try {
          return request.postDataJSON() as { token?: string };
        } catch {
          return {};
        }
      })();
      if (payload.token === "expired") {
        await fulfillJson(route, 400, { code: "TOKEN_EXPIRED" });
      } else if (payload.token === "invalid") {
        await fulfillJson(route, 400, { code: "TOKEN_INVALID" });
      } else {
        await fulfillJson(route, 200, { ok: true });
      }
      return;
    }

    if (path.endsWith("/auth/magic-link") && method === "POST") {
      await delay(RESEND_REQUEST_DELAY_MS);
      await fulfillJson(route, 200, { ok: true });
      return;
    }

    if (path.endsWith("/auth/forgot-password") && method === "POST") {
      await delay(RESEND_REQUEST_DELAY_MS);
      await fulfillJson(route, 200, { ok: true });
      return;
    }

    if (path.endsWith("/auth/refresh") && method === "POST") {
      await fulfillJson(route, 200, {
        accessToken: "e2e-access-token",
        csrfToken: "e2e-csrf-token",
      });
      return;
    }

    if (path.endsWith("/user/profile")) {
      if (method === "PUT") {
        const payload = (() => {
          try {
            return request.postDataJSON() as ProfileData;
          } catch {
            return MOCK_PROFILE;
          }
        })();
        await fulfillJson(route, 200, payload);
        return;
      }
      await fulfillJson(route, 200, MOCK_PROFILE);
      return;
    }

    if (path.endsWith("/user/preferences/notifications")) {
      await fulfillJson(route, 200, { ok: true });
      return;
    }

    if (path.endsWith("/notifications")) {
      if (method === "GET") {
        await fulfillJson(route, 200, []);
        return;
      }
      await fulfillJson(route, 200, { ok: true });
      return;
    }

    if (path.endsWith("/support")) {
      await delay(RESEND_REQUEST_DELAY_MS);
      await fulfillJson(route, 200, {
        ok: true,
        id: "e2e-support-ticket",
        ticketId: "e2e-support-ticket",
        message: "Support request received.",
      });
      return;
    }

    if (path.includes("/auth/")) {
      await delay(RESEND_REQUEST_DELAY_MS);
      await fulfillJson(route, 200, { ok: true });
      return;
    }

    // Let genuinely unknown paths fall through to the Next.js server so a 404
    // remains visible instead of being masked by the fixture.
    await route.fallback();
  });

  // Replace live Stellar Horizon lookups with a deterministic "unfunded"
  // response (404) so tests never depend on external network access.
  await page.route(
    /^https:\/\/horizon(?:-testnet|-futurenet)?\.stellar\.org\//,
    async (route) => {
      await fulfillJson(route, 404, {
        status: 404,
        title: "Resource Missing",
        detail: "Account not found in E2E fixture.",
      });
    },
  );

  // Keep the typed account-summary payload referenced so a contract change in
  // lib/api/transactions surfaces during type-checking.
  void MOCK_ACCOUNT_SUMMARY;
}
