import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

// Only the @future-agi packages are allowed. The scope below is forbidden by the hackathon rules.
const SKIP_DIRS = new Set(["node_modules", ".git", "coverage", "dist", ".scannerwork", "workspace"]);
const SCANNED = /\.(?:ts|mts|cts|js|mjs|cjs|json)$/;
const FORBIDDEN = /(?:["'`]|node_modules\/)@omega\//;

export interface ScopeFinding {
  file: string;
  line: number;
  text: string;
}

function listFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) {
        files.push(...listFiles(join(dir, entry.name)));
      }
    } else if (SCANNED.test(entry.name)) {
      files.push(join(dir, entry.name));
    }
  }
  return files;
}

/** Finds imports, dependencies and lockfile entries that use the forbidden package scope. */
export function findForbiddenScope(root: string): ScopeFinding[] {
  const findings: ScopeFinding[] = [];
  for (const path of listFiles(root)) {
    for (const [index, line] of readFileSync(path, "utf8").split("\n").entries()) {
      if (FORBIDDEN.test(line)) {
        findings.push({ file: relative(root, path), line: index + 1, text: line.trim().slice(0, 200) });
      }
    }
  }
  return findings;
}
