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