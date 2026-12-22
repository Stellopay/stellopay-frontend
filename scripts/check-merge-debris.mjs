#!/usr/bin/env node
'use strict';

const { execSync } = require('child_process');
const fs = require('fs');

/**
 * Get tracked files using git ls-files, excluding package-lock.json,
 * binaries, and node_modules.
 */
function getTrackedFiles() {
  const output = execSync('git ls-files --exclude-standard', {
    encoding: 'utf-8',
  });
  return output
    .trim()
    .split('\n')
    .filter(
      (f) =>
        f &&
        !f.includes('node_modules') &&
        f !== 'package-lock.json' &&
        !/\.(png|jpe?g|gif|svg|ttf|woff2?|eot)(\?.*)?$/.test(f),
    );
}

/**
 * Patterns to match conflict markers and stripped marker lines.
 * 1. Classic conflict markers: <<<<<<<, =======, >>>>>>>
 * 2. Stripped marker lines: branch names like main, HEAD, design-system/..., ui/...
 *    - Uses a negative lookahead `(?!.*\/\d+$)` to avoid matching CSS values like `bg-white/50`
 *    - Is case-insensitive so `MAIN`, `Main` etc. also match
 */
const DEBRIS_PATTERNS = [
  /^(<<<<<<<|=======|>>>>>>>)( .*)?$/,
  /^(?!.*\/\d+$)(main|HEAD|[a-z0-9._-]+\/[a-z0-9._/-]+)$/i,
];

/**
 * Check a single file for debris lines.
 * Returns array of [lineNumber, lineContent] hits.
 */
function checkFile(filePath) {
  const content = fs.readFileSync(filePath, 'utf-8');
  const lines = content.split('\n');
  const hits = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const pattern of DEBRIS_PATTERNS) {
      if (pattern.test(line)) {
        hits.push([i + 1, line]);
        break; // only report once per line
      }
    }
  }

  return hits;
}

/**
 * Main entry point for CLI usage.
 * Checks all tracked files for merge debris and exits 1 if any are found.
 */
function main() {
  const files = getTrackedFiles();
  let found = false;

  for (const file of files) {
    const hits = checkFile(file);
    for (const [lineNum, lineContent] of hits) {
      console.error(`${file}:${lineNum}: ${lineContent}`);
      found = true;
    }
  }

  if (found) {
    process.exit(1);
  }
  process.exit(0);
}

main();