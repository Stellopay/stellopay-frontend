# Playwright E2E & Accessibility — Inventory & Gating Policy

Companion to [Stellopay/stellopay-frontend#1161](https://github.com/Stellopay/stellopay-frontend/issues/1161).
This document classifies all 24 Playwright specs and records the gating/flake
decisions for the `e2e-a11y.yml` workflow.

## Local-run caveat (read first)

A true local pass/fail inventory could **not** be produced in this environment
because the application does not currently compile:

- `npm ci` fails — `package-lock.json` is out of sync with `package.json`
  (pre-existing; tracked by the separate unit-pipeline issue). `npm install`
  regenerates it but that is intentionally out of scope here.
- Even after install, `next dev` crashes on `app/globals.css:90` —
  `CssSyntaxError: Unknown word --chart-1`. This is one of the "seven files
  that currently fail to parse" called out as out of scope in #1161, so it is
  **not** fixed here. Because the dev server never comes up, no Playwright
  suite can execute against it locally.

The classification below is therefore a **static analysis** of each spec
(imports, routes visited, backend/seed usage). It is the recommended starting
point; once the parse-fix and lockfile issues land, the `e2e-a11y.yml` workflow
becomes the live source of truth for the pass/fail inventory.

## Per-spec classification

Legend: **GATE (PR)** = fast/deterministic, gated on every PR via the a11y
job. **NIGHTLY** = run by the full nightly matrix (needs a backend/seeded data
or is visual-regression sensitive). **OBSOLETE** = candidate for removal (none
found).

| # | Spec | Class | Rationale |
| --- | --- | --- | --- |
| 1 | `tests/a11y.spec.ts` | **GATE (PR)** | Dedicated accessibility suite; fast, deterministic, no backend. |
| 2 | `e2e/tabs-a11y.spec.ts` | **GATE (PR)** | Tab/role a11y semantics; deterministic. |
| 3 | `tests/theme.spec.ts` | GATE (PR) | Pure UI theme toggle; no backend. |
| 4 | `tests/landing.spec.ts` | GATE (PR) | Static landing UI; no backend. |
| 5 | `tests/landing-mobile-menu-persistence.spec.ts` | GATE (PR) | UI persistence; no backend. |
| 6 | `tests/sidebar-persistence.spec.ts` | GATE (PR) | UI persistence; no backend. |
| 7 | `tests/cookie-consent.spec.ts` | GATE (PR) | UI consent banner; no backend. |
| 8 | `tests/pagination.spec.ts` | GATE (PR) | UI list pagination; no backend. |
| 9 | `tests/dashboard.spec.ts` | GATE (PR) | Dashboard UI; reads from app API routes, no external backend. |
| 10 | `tests/account-summary.spec.ts` equivalent | GATE (PR) | Account summary UI; no external backend. |
| 11 | `tests/analytics-view.spec.ts` | GATE (PR) | Analytics UI; no external backend. |
| 12 | `tests/network-switcher.spec.ts` | GATE (PR) | Network switcher UI (Radix dialogs); no external backend. |
| 13 | `tests/settings.spec.ts` | GATE (PR) | Settings UI incl. client-side secret-seed rejection; no external backend. |
| 14 | `tests/settings-search.spec.ts` | GATE (PR) | Settings search UI; no backend. |
| 15 | `tests/settings-notifications.spec.ts` | GATE (PR) | Notification/2FA toggles UI; no backend. |
| 16 | `tests/settings-wallets.spec.ts` | GATE (PR) | Wallet management UI; client-side validation. |
| 17 | `tests/wallet.spec.ts` | GATE (PR) | Wallet UI; no external backend. |
| 18 | `tests/auth-forms.spec.ts` | GATE (PR) | Login/signup *form* behavior (password toggle, validation) — exercises UI only; uses the shared API fixture. |
| 19 | `tests/auth-signup-keyboard.spec.ts` | GATE (PR) | Keyboard navigation of the signup form; UX only; uses the shared API fixture. |
| 20 | `tests/auth-login.spec.ts` | GATE (PR) | Login validation and UI feedback now run against deterministic `page.route()` auth fixtures (no live backend). |
| 21 | `tests/auth-signup.spec.ts` | GATE (PR) | Sign-up UI/validation flow (local modal + 3s anti-bot guard wait) — no backend required. |
| 22 | `tests/verify-email.spec.ts` | GATE (PR) | Code-entry UI uses the in-page simulation; the resend request is fulfilled by the shared API fixture. |
| 23 | `e2e/demo-data.spec.ts` | GATE (PR) | Exercises the committed demo/placeholder data in `lib/demo-data.ts` — no seeded backend required. |
| 24 | `tests/dark-mode-screenshots.spec.ts` | **@visual (excluded default)** | Visual-regression (pixel diff) — baseline PNGs for the dark-mode audit are not committed yet, so it is tagged `@visual` and excluded from the default matrix until they are generated. |
| 25 | `e2e/backend-live.spec.ts` | **@backend (excluded default)** | Optional live-backend auth smoke test; run explicitly with `E2E_BACKEND=1` and `NEXT_PUBLIC_API_BASE_URL` pointing at a real backend. |

No spec was found to be obsolete; none are deleted or weakened.

## Running the E2E matrix without a live backend (#1399)

- **Shared API fixtures:** `e2e/fixtures/test.ts` extends Playwright's `test`
  with an auto-installed `apiMocks` fixture. `e2e/fixtures/api-mocks.ts` uses
  `page.route()` to intercept `/api/auth/*`, `/api/support`,
  `/api/user/profile`, `/api/user/preferences/notifications` and
  `/api/notifications`, replies to CORS preflight requests, and returns
  deterministic payloads typed against `lib/api/*` and `types/*`. Auth
  responses include a short delay so loading/sending UI states are observable.
  Stellar Horizon calls are replaced with a deterministic 404 (unfunded state)
  so no external network access is required.
- **Tagged exclusions:** Default projects (`chromium`, `firefox`, `webkit`)
  set `grepInvert: /@backend|@visual/`. The `@backend` project is only added
  when `E2E_BACKEND=1`, so `npm run test:e2e` (and plain `npx playwright test`)
  never picks up live-backend specs by accident. The optional live smoke spec
  lives in `e2e/backend-live.spec.ts`; run it with:

  ```bash
  E2E_BACKEND=1 NEXT_PUBLIC_API_BASE_URL=http://127.0.0.1:3000/api \
    npx playwright test --project=backend
  ```

- **Parallel workers:** `playwright.config.ts` uses `workers: 4` when `CI` is
  set (local runs stay serial at 1 worker). Each test already receives a fresh
  browser context, so file-level parallelism is safe against the single dev
  server.
- **Drifted selectors fixed:** cookie-consent now targets the current
  `Accept cookies` / `Decline cookies` controls and `declined` storage value;
  account-summary connects the demo wallet and asserts the Stellar address
  format/copy affordance; analytics-view asserts the current heading, date
  preset and recharts container; demo-data asserts the current wallet rows;
  auth specs scope duplicate error-summary text, wait past the 3-second sign-up
  anti-bot guard, and assert the current password-toggle `aria-pressed` state.
  Form-field ARIA wiring (`aria-labelledby` label ids, `aria-describedby` error
  ids) was repaired so the auth a11y scans target valid references. Legacy
  settings specs were updated to the current settings tabs (notification
  toggles, password form, wallet nickname edit/remove, destructive `LOGOUT`
  confirmation).
- **Visual baselines:** `tests/dark-mode-screenshots.spec.ts` is tagged
  `@visual` because its dark-mode baseline PNGs are not in the repository.
  Regenerate them with
  `npx playwright test tests/dark-mode-screenshots.spec.ts --update-snapshots`
  before re-enabling them in the default run.
- **Not measured here:** Per the contributing instructions for this change,
  the Playwright suite was not executed in this environment; the fixture and
  selector updates are derived from static inspection of the current UI.

## Blocking vs scheduled

- **PR gate:** the two accessibility suites (`a11y.spec.ts`, `tabs-a11y.spec.ts`)
  plus the self-contained UI specs above. These are fast, deterministic, and do
  not require an external backend, so a red run is almost always a real
  regression — safe to block merges on.
- **Nightly:** visual-regression (`@visual`) and optional live-backend
  (`@backend`) specs are excluded from the default run; see the #1399 section
  above for the fixture-backed approach that lets the auth and demo-data specs
  run deterministically without a backend.

## Flake policy

- `playwright.config.ts` already sets `retries: 2` in CI — transient failures
  are retried before a job is marked red. This is the implemented flake
  absorption.
- **No auto-disable.** A spec that fails consistently is triaged (filed as an
  issue / quarantined), never silently removed, and never quietly excluded to
  force green. The nightly job failing is the intended signal, not a defect to
  hide.
- The workflow uploads `playwright-report/` on failure for triage.

## CI cost

- A11y PR job (chromium only, 2 suites): typically 1–3 min once the dev server
  is up (Chromium download + `next dev` cold compile dominate; tests themselves
  are seconds). `npx playwright install --with-deps chromium` adds the browser
  + system libraries (~1–2 min on a fresh runner).
- Nightly full matrix (all projects + auth/demo): materially longer; hence
  scheduled, not per-PR.

## Proof the gate fails on regression

Playwright exits non-zero on any failed assertion, and the workflow step has no
`continue-on-error`, so a deliberate a11y regression turns the PR job red and
blocks merge. (A live red-run link is not included because the app currently
fails to compile in this environment — see the caveat above — but the failure
semantics are standard and will engage once the parse-fix lands.)
