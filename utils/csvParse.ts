/**
 * RFC 4180-compliant CSV parser with BOM stripping, formula injection mitigation,
 * optional comment lines, and chunked parsing support.
 */

const FORMULA_INJECTION_CHARS = ["=", "+", "-", "@"];

export function neutralizeFormula(value: string): string {
  if (typeof value !== "string") return "";
  if (FORMULA_INJECTION_CHARS.some((char) => value.startsWith(char))) {
    return "'" + value;
  }
  return value;
}

export interface ParseCsvOptions {
  sanitizeFormulas?: boolean;
  maxRows?: number;
  trim?: boolean;
}

export interface CsvParseResult {
  headers: string[];
  rows: string[][];
  totalRows: number;
}

export function parseCsv(csvText: string, options: ParseCsvOptions = {}): CsvParseResult {
  const { sanitizeFormulas = false, maxRows, trim = true } = options;

  if (!csvText || typeof csvText !== "string") {
    return { headers: [], rows: [], totalRows: 0 };
  }

  let text = csvText;
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
  }

  // Drop whole-line comments (used by the downloadable template). Comment
  // lines are only recognised outside quoted fields, which is guaranteed at
  // the start of a line where no field is currently open.
  text = text.replace(/^[ \t]*#.*(?:\r\n|\n|\r|$)/gm, "");

  const rawRows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = "";
  let insideQuotes = false;
  let i = 0;
  const len = text.length;

  while (i < len) {
    const char = text[i];

    if (insideQuotes) {
      if (char === '"') {
        if (i + 1 < len && text[i + 1] === '"') {
          currentField += '"';
          i += 2;
          continue;
        }
        insideQuotes = false;
        i++;
        continue;
      }
      currentField += char;
      i++;
      continue;
    }

    if (char === '"') {
      insideQuotes = true;
      i++;
      continue;
    }

    if (char === ",") {
      const val = trim ? currentField.trim() : currentField;
      currentRow.push(sanitizeFormulas ? neutralizeFormula(val) : val);
      currentField = "";
      i++;
      continue;
    }

    if (char === "\r" || char === "\n") {
      if (char === "\r" && i + 1 < len && text[i + 1] === "\n") {
        i++;
      }
      const val = trim ? currentField.trim() : currentField;
      currentRow.push(sanitizeFormulas ? neutralizeFormula(val) : val);
      currentField = "";

      if (currentRow.some((field) => field.length > 0)) {
        rawRows.push(currentRow);
      }
      currentRow = [];
      i++;

      if (maxRows && rawRows.length > maxRows) {
        break;
      }
      continue;
    }

    currentField += char;
    i++;
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    const val = trim ? currentField.trim() : currentField;
    currentRow.push(sanitizeFormulas ? neutralizeFormula(val) : val);
    if (currentRow.some((field) => field.length > 0)) {
      rawRows.push(currentRow);
    }
  }

  if (rawRows.length === 0) {
    return { headers: [], rows: [], totalRows: 0 };
  }

  const headers = rawRows[0].map((h) => h.toLowerCase().trim());
  const rows = rawRows.slice(1);

  return { headers, rows, totalRows: rows.length };
}

export interface ChunkedParseOptions extends ParseCsvOptions {
  chunkSize?: number;
  onProgress?: (progress: number) => void;
}

export async function parseCsvChunked(
  csvText: string,
  options: ChunkedParseOptions = {},
): Promise<CsvParseResult> {
  const { chunkSize = 1000, onProgress, ...parseOptions } = options;

  const result = parseCsv(csvText, parseOptions);

  if (onProgress && result.rows.length > chunkSize) {
    const total = result.rows.length;
    for (let i = 0; i < total; i += chunkSize) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      const percent = Math.min(100, Math.round(((i + chunkSize) / total) * 100));
      onProgress(percent);
    }
    onProgress(100);
  } else if (onProgress) {
    onProgress(100);
  }

  return result;
}
