// @vitest-environment node
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import {
  isPublicPath,
  middleware,
  MiddlewareValidationError,
  validatePathname,
} from "./middleware";

const ORIGIN = "http://localhost:3000";

function request(pathname: string, cookie?: string) {
  return new NextRequest(new URL(pathname, ORIGIN), {
    headers: cookie ? { cookie } : undefined,
  });
}

/** NextResponse.next() marks pass-through with this header. */
const passedThrough = (res: Response) => res.headers.get("x-middleware-next") === "1";

describe("isPublicPath", () => {
  it.each([
    "/auth/login", "/auth/sign-up", "/auth/forgot-password", "/auth/session-expired",
    "/verify-email", "/help", "/offline", "/api", "/favicon.ico",
  ])("matches %s only at a path-segment boundary", (route) => {
    expect(isPublicPath(route)).toBe(true);
    expect(isPublicPath(`${route}/`)).toBe(true);
    expect(isPublicPath(`${route}/child`)).toBe(true);
    expect(isPublicPath(`${route}-extra`)).toBe(false);
  });

  it.each(["/_next", "/_next/static/chunk.js", "/_next/image", "/_next-extra"])(
    "preserves Next.js prefix handling for %s",
    (pathname) => expect(isPublicPath(pathname)).toBe(true),
  );

  it.each(["/", "/robots.txt", "/sitemap.xml", "/opengraph-image", "/manifest.json", "/sw.js"])(
    "matches the exact public path %s without making its descendants public",
    (pathname) => {
      expect(isPublicPath(pathname)).toBe(true);
      expect(isPublicPath(`${pathname}child`)).toBe(false);
      if (pathname !== "/") expect(isPublicPath(`${pathname}/child`)).toBe(false);
    },
  );
});

describe("validatePathname", () => {
  it("throws INVALID_PATHNAME for non-string inputs", () => {
    for (const input of [null, undefined, 123, {}, []]) {
      expect(() => validatePathname(input)).toThrow(MiddlewareValidationError);
      try {
        validatePathname(input);
      } catch (err) {
        expect(err).toBeInstanceOf(MiddlewareValidationError);
        expect((err as MiddlewareValidationError).code).toBe(
          "INVALID_PATHNAME",
        );
      }
    }
  });

  it("throws EMPTY_PATHNAME for an empty string", () => {
    expect(() => validatePathname("")).toThrow(MiddlewareValidationError);
    try {
      validatePathname("");
    } catch (err) {
      expect(err).toBeInstanceOf(MiddlewareValidationError);
      expect((err as MiddlewareValidationError).code).toBe("EMPTY_PATHNAME");
    }
  });

  it("throws PATHNAME_TOO_LONG when pathname exceeds 2048 characters", () => {
    const tooLong = "/" + "a".repeat(2048);
    expect(() => validatePathname(tooLong)).toThrow(MiddlewareValidationError);
    try {
      validatePathname(tooLong);
    } catch (err) {
      expect(err).toBeInstanceOf(MiddlewareValidationError);
      expect((err as MiddlewareValidationError).code).toBe("PATHNAME_TOO_LONG");
    }
  });

  it("throws INVALID_PATHNAME when pathname does not start with a forward slash", () => {
    expect(() => validatePathname("dashboard")).toThrow(
      MiddlewareValidationError,
    );
    try {
      validatePathname("dashboard");
    } catch (err) {
      expect(err).toBeInstanceOf(MiddlewareValidationError);
      expect((err as MiddlewareValidationError).code).toBe("INVALID_PATHNAME");
    }
  });

  it("returns valid pathnames including boundary length of 2048 characters", () => {
    expect(validatePathname("/")).toBe("/");
    expect(validatePathname("/dashboard")).toBe("/dashboard");
    expect(validatePathname("/auth/login")).toBe("/auth/login");

    const maxLengthPathname = "/" + "a".repeat(2047);
    expect(maxLengthPathname).toHaveLength(2048);
    expect(validatePathname(maxLengthPathname)).toBe(maxLengthPathname);
  });

  it("accepts a normal pathname", () => {
    expect(validatePathname("/notifications")).toBe("/notifications");
  });

  it.each([
    [42, "INVALID_PATHNAME"],
    ["", "EMPTY_PATHNAME"],
    ["notifications", "INVALID_PATHNAME"],
    [`/${"a".repeat(2048)}`, "PATHNAME_TOO_LONG"],
  ])("rejects %j with %s", (input, code) => {
    expect(() => validatePathname(input)).toThrow(MiddlewareValidationError);
    try {
      validatePathname(input);
    } catch (error) {
      expect((error as MiddlewareValidationError).code).toBe(code);
    }
  });
});

describe("middleware route protection", () => {
  it.each([
    "/apiary",
    "/helpers",
    "/offline-reports",
    "/verify-emailer",
    "/auth/login-extra",
    "/auth/sign-up-extra",
    "/auth/forgot-password-extra",
    "/auth/session-expired-extra",
    "/favicon.ico-extra",
  ])("protects look-alike public path %s", (pathname) => {
    const res = middleware(request(pathname));

    expect(res.status).toBe(307);
    const location = new URL(res.headers.get("location") ?? "");
    expect(location.pathname).toBe("/auth/session-expired");
    expect(location.searchParams.get("returnTo")).toBe(pathname);
    expect(passedThrough(middleware(request(pathname, "stellopay:session=abc")))).toBe(true);
  });

  it.each(["/api", "/api/", "/api/x", "/help", "/help/", "/help/support"])(
    "allows public path boundaries for %s",
    (pathname) => {
      expect(passedThrough(middleware(request(pathname)))).toBe(true);
    },
  );

  it.each(["/notifications", "/notifications/settings"])(
    "redirects unauthenticated requests for %s to the session-expired page",
    (pathname) => {
      const res = middleware(request(pathname));

      expect(res.status).toBe(307);
      const location = new URL(res.headers.get("location") ?? "");
      expect(location.pathname).toBe("/auth/session-expired");
      expect(location.searchParams.get("returnTo")).toBe(pathname);
    },
  );

  it.each(["next-auth.session-token=abc", "stellopay:session=abc"])(
    "lets an authenticated request (%s) reach /notifications",
    (cookie) => {
      const res = middleware(request("/notifications", cookie));
      expect(passedThrough(res)).toBe(true);
    },
  );

  it.each(["/dashboard", "/transactions", "/settings/preferences", "/account-summary", "/disputes"])(
  it.each(["/dashboard", "/transactions", "/settings/preferences", "/account-summary", "/payroll", "/payroll/7"])(
    "still protects %s",
    (pathname) => {
      expect(middleware(request(pathname)).status).toBe(307);
      expect(passedThrough(middleware(request(pathname, "stellopay:session=abc")))).toBe(true);
    },
  );

  it.each(["/auth/login", "/help/support", "/offline", "/verify-email", "/pay", "/pay?uri=web%2Bstellar%3Apay%3Fdestination%3DGAAQ"])(
    "still lets public route %s through without a session",
    (pathname) => {
      expect(passedThrough(middleware(request(pathname)))).toBe(true);
    },
  );

  it.each(["/", "/robots.txt", "/sitemap.xml", "/opengraph-image", "/manifest.json", "/sw.js"])(
    "lets signed-out visitors load the public path %s",
    (pathname) => {
      const res = middleware(request(pathname));

      expect(res.headers.get("location")).toBeNull();
      expect(passedThrough(res)).toBe(true);
    },
  );

  it("does not treat every route as public because the landing page is", () => {
    expect(middleware(request("/reports")).status).toBe(307);
  });
});

describe("middleware", () => {
  it("passes through public routes without a session cookie", () => {
    const response = middleware(new NextRequest("http://localhost/auth/login"));

    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("redirects protected routes without a session cookie to /auth/session-expired with returnTo", () => {
    const response = middleware(new NextRequest("http://localhost/dashboard"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "http://localhost/auth/session-expired?returnTo=%2Fdashboard",
    );
  });

  it("passes through protected routes when next-auth.session-token cookie is present", () => {
    const response = middleware(
      new NextRequest("http://localhost/dashboard", {
        headers: { cookie: "next-auth.session-token=valid-token" },
      }),
    );

    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("passes through protected routes when stellopay:session cookie is present", () => {
    const response = middleware(
      new NextRequest("http://localhost/settings", {
        headers: { cookie: "stellopay:session=valid-token" },
      }),
    );

    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });
});
