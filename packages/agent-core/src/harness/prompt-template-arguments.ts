import type { PromptTemplate } from "./types.js";

function isWordCharacter(char: string | undefined): boolean {
  return char !== undefined && /[\p{L}\p{N}_]/u.test(char);
}

function canOpenApostropheSpan(chars: string[], index: number): boolean {
  const next = chars[index + 1];
  return next !== undefined && next !== "'" && !/\s/.test(next);
}

function canCloseApostropheSpan(
  chars: string[],
  index: number,
  hasSingleQuoteDelimiterInToken: boolean,
): boolean {
  return !isLikelyProseApostropheCloser(chars, index, hasSingleQuoteDelimiterInToken);
}

function isStandaloneApostropheOpener(chars: string[], index: number): boolean {
  if (chars[index] !== "'" || !canOpenApostropheSpan(chars, index)) {
    return false;
  }
  const prev = chars[index - 1];
  return prev === undefined || /\s/.test(prev);
}

const proseApostropheTails = new Set(["d", "ll", "m", "re", "s", "t", "ve"]);

function isLikelyProseApostrophe(
  chars: string[],
  index: number,
  hasSingleQuoteDelimiterInToken: boolean,
): boolean {
  if (!isWordCharacter(chars[index - 1]) || !isWordCharacter(chars[index + 1])) {
    return false;
  }
  if (!hasSingleQuoteDelimiterInToken) {
    for (let j = index - 1; j >= 0 && !/\s/.test(chars[j]); j--) {
      if (chars[j] === "'") {
        return true;
      }
    }
  }
  if (!hasSingleQuoteDelimiterInToken) {
    for (let j = index + 1; j < chars.length && !/\s/.test(chars[j]); j++) {
      if (chars[j] === "'") {
        return true;
      }
    }
  }
  let tail = "";
  for (let j = index + 1; isWordCharacter(chars[j]); j++) {
    tail += chars[j];
  }
  const afterTail = chars[index + 1 + tail.length];
  const reachesTokenEnd = afterTail === undefined || /\s/.test(afterTail);
  return reachesTokenEnd && proseApostropheTails.has(tail.toLowerCase());
}

function isLikelyProseApostropheCloser(
  chars: string[],
  index: number,
  hasSingleQuoteDelimiterInToken: boolean,
): boolean {
  if (!isWordCharacter(chars[index - 1]) || !isWordCharacter(chars[index + 1])) {
    return false;
  }
  let tail = "";
  for (let j = index + 1; isWordCharacter(chars[j]); j++) {
    tail += chars[j];
  }
  const afterTail = chars[index + 1 + tail.length];
  const reachesTokenEnd = afterTail === undefined || /\s/.test(afterTail);
  if (reachesTokenEnd && proseApostropheTails.has(tail.toLowerCase())) {
    return true;
  }
  if (!hasSingleQuoteDelimiterInToken) {
    for (let j = index + 1; j < chars.length && !/\s/.test(chars[j]); j++) {
      if (chars[j] === "'") {
        return true;
      }
    }
  }
  return false;
}

function opensQuotedSpan(
  chars: string[],
  index: number,
  hasSingleQuoteDelimiterInToken: boolean,
): boolean {
  const quote = chars[index];
  if (quote === "'") {
    if (!canOpenApostropheSpan(chars, index)) {
      return false;
    }
    if (isLikelyProseApostrophe(chars, index, hasSingleQuoteDelimiterInToken)) {
      return false;
    }
    const prev = chars[index - 1];
    const attachedToWord = prev !== undefined && !/\s/.test(prev);
    for (let j = index + 1; j < chars.length; j++) {
      if (attachedToWord && isStandaloneApostropheOpener(chars, j)) {
        return false;
      }
      if (chars[j] === "'" && canCloseApostropheSpan(chars, j, true)) {
        return true;
      }
    }
    return false;
  }
  for (let j = index + 1; j < chars.length; j++) {
    if (chars[j] === quote) {
      return true;
    }
  }
  return false;
}

/**
 * Parse an argument string using simple shell-style single and double quotes.
 *
 * Single quotes carry an extra rule so ordinary prose apostrophes survive. An apostrophe opens a
 * quoted span only when quoted content follows immediately (a trailing apostrophe like `users'`
 * stays literal). Word-attached closers are allowed for shell concatenation (`'foo'bar`) except
 * when the apostrophe still looks like prose (`it's`, `O'Brien's`). A span is honored only when a
 * valid opener and closer pair up; otherwise the apostrophes are literal. A word-attached prose
 * apostrophe (`don't`, `O'Brien's`) yields to a later valid span opener, so a contraction cannot
 * steal the quotes of a phrase that follows (`don't 'quoted text'` keeps the contraction literal
 * and groups the phrase). This keeps shell-style grouping (`foo'bar baz'`, `foo='bar baz'`) while
 * preserving contractions and possessives (`don't`, `users'`, `O'Brien's`).
 */
export function parseCommandArgs(argsString: string): string[] {
  const args: string[] = [];
  const chars = Array.from(argsString);
  let current = "";
  let inQuote: string | null = null;
  let hasSingleQuoteDelimiterInToken = false;

  for (let i = 0; i < chars.length; i++) {
    const char = chars[i];
    if (inQuote) {
      if (
        char === inQuote &&
        (inQuote !== "'" || canCloseApostropheSpan(chars, i, hasSingleQuoteDelimiterInToken))
      ) {
        inQuote = null;
        if (char === "'") {
          hasSingleQuoteDelimiterInToken = true;
        }
      } else {
        current += char;
      }
    } else if (
      (char === '"' || char === "'") &&
      opensQuotedSpan(chars, i, hasSingleQuoteDelimiterInToken)
    ) {
      inQuote = char;
      if (char === "'") {
        hasSingleQuoteDelimiterInToken = true;
      }
    } else if (/\s/.test(char)) {
      if (current) {
        args.push(current);
        current = "";
      }
      hasSingleQuoteDelimiterInToken = false;
    } else {
      current += char;
    }
  }
  if (current) {
    args.push(current);
  }
  return args;
}

function parseSafeNonNegativeInteger(raw: string): number | undefined {
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

/**
 * Substitute prompt template placeholders (`$1`, `$@`, `$ARGUMENTS`, `${@:N}`, `${@:N:L}`) with command arguments.
 *
 * Unsafe integer placeholders resolve to empty text instead of throwing, so malformed templates cannot abort prompt
 * loading or invocation.
 */
export function substituteArgs(content: string, args: string[]): string {
  let result = content;
  result = result.replace(/\$(\d+)/g, (_, num: string) => {
    const parsed = parseSafeNonNegativeInteger(num);
    if (parsed === undefined || parsed <= 0) {
      return "";
    }
    return args[parsed - 1] ?? "";
  });
  result = result.replace(
    /\$\{@:(\d+)(?::(\d+))?\}/g,
    (_, startStr: string, lengthStr?: string) => {
      const parsedStart = parseSafeNonNegativeInteger(startStr);
      if (parsedStart === undefined) {
        return "";
      }
      // Keep shell-style `${@:0:...}` compatibility: start 0 includes `$0` in shell, but
      // prompt templates have no command name, so it maps to the first provided argument.
      let start = parsedStart - 1;
      if (start < 0) {
        start = 0;
      }
      if (lengthStr) {
        const length = parseSafeNonNegativeInteger(lengthStr);
        if (length === undefined) {
          return "";
        }
        return args.slice(start, start + length).join(" ");
      }
      return args.slice(start).join(" ");
    },
  );
  const allArgs = args.join(" ");
  result = result.replace(/\$ARGUMENTS/g, allArgs);
  result = result.replace(/\$@/g, allArgs);
  return result;
}

/** Format a prompt template invocation using command-style argument substitution. */
export function formatPromptTemplateInvocation(
  template: PromptTemplate,
  args: string[] = [],
): string {
  return substituteArgs(template.content, args);
}
