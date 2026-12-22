import type { Diagnostic } from "./types.js";

export interface ParseResult {
  value?: unknown;
  diagnostics: Diagnostic[];
}

/**
 * Strict JSON parser that preserves information JSON.parse discards:
 * duplicate keys are errors, nesting depth is bounded, and syntax errors
 * carry line/column. Numbers use JS number semantics; precision-sensitive
 * checks are layered on top in later versions.
 */
export function parseJson(text: string, maxDepth: number): ParseResult {
  const diagnostics: Diagnostic[] = [];
  let pos = 0;

  function lineColumn(offset: number): { line: number; column: number } {
    let line = 1;
    let lineStart = 0;
    for (let i = 0; i < offset && i < text.length; i++) {
      if (text[i] === "\n") {
        line++;
        lineStart = i + 1;
      }
    }
    return { line, column: offset - lineStart + 1 };
  }

  function fail(message: string, at = pos): never {
    const { line, column } = lineColumn(at);
    diagnostics.push({
      code: "LLM_JSON_SYNTAX",
      severity: "error",
      message,
      span: { start: at, end: Math.min(at + 1, text.length), line, column },
      repairSafety: "suggestion-only",
    });
    throw new Error("parse-failed");
  }

  function skipWhitespace(): void {
    while (pos < text.length && " \t\n\r".includes(text[pos] as string)) pos++;
  }

  function parseValue(depth: number, path: string): unknown {
    if (depth > maxDepth) {
      diagnostics.push({
        code: "RESOURCE_LIMIT",
        severity: "error",
        message: `JSON nesting exceeds the limit of ${maxDepth}.`,
        path,
        repairSafety: "none",
      });
      throw new Error("parse-failed");
    }
    skipWhitespace();
    const ch = text[pos];
    if (ch === "{") return parseObject(depth, path);
    if (ch === "[") return parseArray(depth, path);
    if (ch === '"') return parseString();
    if (ch === "t") return parseLiteral("true", true);
    if (ch === "f") return parseLiteral("false", false);
    if (ch === "n") return parseLiteral("null", null);
    if (ch === "-" || (ch !== undefined && ch >= "0" && ch <= "9")) return parseNumber();
    return fail(`Unexpected character ${ch === undefined ? "(end of input)" : JSON.stringify(ch)} while parsing a JSON value.`);
  }

  function parseLiteral(word: string, value: unknown): unknown {
    if (text.startsWith(word, pos)) {
      pos += word.length;
      return value;
    }
    return fail(`Invalid literal; expected ${word}.`);
  }

  function parseNumber(): number {
    const start = pos;
    const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(pos));
    if (!match) return fail("Invalid number.", start);
    pos += match[0].length;
    const value = Number(match[0]);
    if (!Number.isFinite(value)) {
      diagnostics.push({
        code: "LLM_JSON_NUMBER_OVERFLOW",
        severity: "warning",
        message: `Number ${match[0]} overflows JS number range.`,
        span: { start, end: pos, ...lineColumn(start) },
        repairSafety: "none",
      });
    }
    return value;
  }

  function parseString(): string {
    const start = pos;
    pos++; // opening quote
    let out = "";
    while (pos < text.length) {
      const ch = text[pos] as string;
      if (ch === '"') {
        pos++;
        return out;
      }
      if (ch === "\\") {
        const esc = text[pos + 1];
        const simple: Record<string, string> = {
          '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t",
        };
        if (esc !== undefined && esc in simple) {
          out += simple[esc];
          pos += 2;
        } else if (esc === "u") {
          const hex = text.slice(pos + 2, pos + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) return fail("Invalid \\u escape in string.", pos);
          out += String.fromCharCode(parseInt(hex, 16));
          pos += 6;
        } else {
          return fail("Invalid escape sequence in string.", pos);
        }
        continue;
      }
      if (ch < " ") return fail("Unescaped control character in string.", pos);
      out += ch;
      pos++;
    }
    return fail("Unterminated string; output may be truncated.", start);
  }

  function pointer(path: string, key: string): string {
    return `${path}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`;
  }

  function parseObject(depth: number, path: string): Record<string, unknown> {
    pos++; // {
    const obj: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    const seen = new Set<string>();
    skipWhitespace();
    if (text[pos] === "}") {
      pos++;
      return obj;
    }
    for (;;) {
      skipWhitespace();
      if (text[pos] !== '"') return fail("Expected a string key in object.");
      const keyStart = pos;
      const key = parseString();
      if (seen.has(key)) {
        diagnostics.push({
          code: "LLM_JSON_DUPLICATE_KEY",
          severity: "error",
          message: `Duplicate object key ${JSON.stringify(key)}; refusing to pick first or last.`,
          path: pointer(path, key),
          span: { start: keyStart, end: pos, ...lineColumn(keyStart) },
          repairSafety: "explicit-opt-in",
        });
      }
      seen.add(key);
      skipWhitespace();
      if (text[pos] !== ":") return fail("Expected ':' after object key.");
      pos++;
      obj[key] = parseValue(depth + 1, pointer(path, key));
      skipWhitespace();
      if (text[pos] === ",") {
        pos++;
        skipWhitespace();
        if (text[pos] === "}") {
          diagnostics.push({
            code: "LLM_JSON_TRAILING_COMMA",
            severity: "error",
            message: "Trailing comma in object.",
            span: { start: pos, end: pos + 1, ...lineColumn(pos) },
            repairSafety: "safe",
          });
          pos++;
          return obj;
        }
        continue;
      }
      if (text[pos] === "}") {
        pos++;
        return obj;
      }
      return fail("Expected ',' or '}' in object.");
    }
  }

  function parseArray(depth: number, path: string): unknown[] {
    pos++; // [
    const arr: unknown[] = [];
    skipWhitespace();
    if (text[pos] === "]") {
      pos++;
      return arr;
    }
    for (;;) {
      arr.push(parseValue(depth + 1, `${path}/${arr.length}`));
      skipWhitespace();
      if (text[pos] === ",") {
        pos++;
        skipWhitespace();
        if (text[pos] === "]") {
          diagnostics.push({
            code: "LLM_JSON_TRAILING_COMMA",
            severity: "error",
            message: "Trailing comma in array.",
            span: { start: pos, end: pos + 1, ...lineColumn(pos) },
            repairSafety: "safe",
          });
          pos++;
          return arr;
        }
        continue;
      }
      if (text[pos] === "]") {
        pos++;
        return arr;
      }
      return fail("Expected ',' or ']' in array.");
    }
  }

  try {
    const value = parseValue(0, "");
    skipWhitespace();
    if (pos < text.length) fail("Unexpected trailing content after JSON value.");
    return { value, diagnostics };
  } catch {
    return { diagnostics };
  }
}
