export interface ScrubOptions {
  /** Absolute path of the repository. It is replaced with `<repo>` before home paths are handled. */
  repoRoot?: string;
}

const REDACTED = "[REDACTED]";

// Order matters: whole-token patterns run before the generic key=value rule.
const SECRET_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, REDACTED],
  [/\bsk-ant-[A-Za-z0-9_-]{8,}/g, REDACTED],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, REDACTED],
  [/\bAKIA[0-9A-Z]{16}\b/g, REDACTED],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, REDACTED],
  [/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REDACTED}`],
  [/\b((?:api[_-]?key|secret|token|password|passwd|authorization)["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi, `$1${REDACTED}`]
];

const HOME_RULES: ReadonlyArray<RegExp> = [
  /\/Users\/[^/\s"')]+/g,
  /\/home\/[^/\s"')]+/g,
  /[A-Za-z]:\\Users\\[^\\\s"')]+/g
];

/** Removes credentials and home-directory paths. Run it on every string before a model sees it. */
export function scrub(input: string, options: ScrubOptions = {}): string {
  let text = input;
  if (options.repoRoot) {
    text = text.split(options.repoRoot).join("<repo>");
  }
  for (const [pattern, replacement] of SECRET_RULES) {
    text = text.replace(pattern, replacement);
  }
  for (const pattern of HOME_RULES) {
    text = text.replace(pattern, "~");
  }
  return text;
}
