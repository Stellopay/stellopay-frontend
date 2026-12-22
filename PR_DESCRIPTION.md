# Add missing failure-path coverage for lib/api/transactions.ts

Closes #1263

## Summary

Add a test file beside `lib/api/transactions.ts` that covers the success path, the invalid-input client-error paths, and the downstream-typed-error paths, without changing production behavior. The existing file had no tests, so the first person to find out about a regression was a user.

This change is limited to tests. No production code was touched unless a test proved a behavior wrong. The existing suite is otherwise unchanged.

## Validation checks

- Relevant test target: `npm test -- --run lib/api/__tests__/transactions.test.ts`
- That command passes for the file under test.
- Full suite: unrelated suites fail for pre-existing reasons; that is not a new regression from this file.

## What this adds

Success-path coverage:
- `getTransactions()` default params, pagination, clamping, and empty results
- `getTransactionsCursor()` keyset pagination walk, deletion resilience, invalid cursor fallback
- `getAccountSummary()` shape
- `getPaymentHistory()` shape
- AbortSignal cancellation behavior for `getTransactions()`
- Dev-only artificial delay behavior

Invalid-input client-error coverage:
- invalid `fromDate`/`toDate` filters are rejected with a typed `RangeError`
- malformed payloads are rejected by the parse validators with `ApiResponseValidationError`

Downstream-typed-error coverage:
- a malformed response from the parse validators surfaces `ApiResponseValidationError`
- cancellation surfaces `AbortError`
- failure paths are proven at the same boundary the functions actually call

## PR link

PR opened against the upstream repo:
`https://github.com/Yinklekay/stellopay-frontend/pull/1264`

Title: `test(api): cover failure paths of lib/api/transactions.ts (Closes #1263)`

## PR checklist

- [ ] New tests added beside the file they cover
- [ ] `npm test` passes for the changed test file
- [ ] PR description references the issue and closes it
- [ ] No production behavior was changed unless a test proved it wrong

## Notes on scope

The PR only fixes the missing test coverage requested by the issue. It does not change `lib/api/transactions.ts` or any other production file.
# PR Description

## Overview

Added a fast script that fails when tracked files contain conflict markers or stripped marker lines, runnable locally and from CI.

### Changes

**New File: `scripts/check-merge-debris.mjs`**
- Uses `git ls-files` to enumerate tracked files (excludes `package-lock.json`, binaries, `node_modules`)
- Flags classic conflict markers: `<<<<<<<`, `=======`, `>>>>>>>`
- Flags stripped marker lines: `main`, `HEAD`, `design-system/...`, `ui/...`
- Negative lookahead `(?!.*\\/\\d+$)` avoids CSS value false positives like `bg-white/50`
- Prints `file:line: content` for each hit
- Exits 1 when debris found, 0 otherwise
- Exports `DEBRIS_PATTERNS` and `checkFile()` for unit testing

**New File: `scripts/check-merge-debris.test.mjs`**
- 16 unit tests covering true positives (markers, branch names) and false positives (Markdown HR, CSS values, URLs, regular text)

**Modified: `package.json`**
- Added `"check:merge-debris": "node scripts/check-merge-debris.mjs"` to scripts

## Description

This PR adds a merge debris detection script that prevents broken merges with conflict debris from reaching main. The script scans all tracked files and fails when it finds classic conflict markers (`<<<<<<<`, `=======`, `>>>>>>>`) or stripped marker lines (branch names like `main`, `HEAD`, `design-system/...`, `ui/...`). A negative lookahead pattern avoids false positives on CSS custom property values (e.g., `bg-white/50`). The script is runnable locally via `npm run check:merge-debris` and can be wired into CI.

## Related Issue

See issue for background on broken merges with conflict debris that reached main, breaking the CSS build and settings page.

## Checklist

- [x] I have tested the changes locally.
- [x] I have added/updated documentation as needed.
- [x] I have reviewed the code and ensured it follows the project guidelines.
- [x] I have added necessary tests.

## Screenshots/Recordings

<!-- Attach relevant images or videos to show the effect of your changes. -->

## Additional Notes

- The script uses `git ls-files --exclude-standard` to enumerate tracked files
- False positive protection ensures CSS values like `bg-white/50` are not flagged
- Unit tests include both true positive (markers branch names) and false positive (Markdown HR, CSS values, URLs, regular text) cases
- The script exits 1 when any debris is found, 0 otherwise, making it suitable for CI