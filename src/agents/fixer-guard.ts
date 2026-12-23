export interface Change {
  path: string;
  /** git status letter: A added, M modified, D deleted, and so on. */
  status: string;
  added: number;
  deleted: number;
  binary: boolean;
}

export interface GuardPolicy {
  sourcePrefixes: readonly string[];
  testPrefixes: readonly string[];
  maxFiles: number;
  maxChangedLines: number;
}

export const DEFAULT_POLICY: GuardPolicy = {
  sourcePrefixes: ["demo-app/src/"],
  testPrefixes: ["demo-app/test/"],
  maxFiles: 4,
  maxChangedLines: 120
};

/** Joins `git diff --name-status` and `--numstat` output (taken with `--no-renames`) into one list. */
export function parseChanges(nameStatus: string, numstat: string): Change[] {
  const counts = new Map<string, { added: number; deleted: number; binary: boolean }>();
  for (const line of numstat.split("\n")) {
    const [added, deleted, ...rest] = line.split("\t");
    const path = rest.join("\t");
    if (path !== "") {
      counts.set(path, { added: Number(added) || 0, deleted: Number(deleted) || 0, binary: added === "-" });
    }
  }
  const changes: Change[] = [];
  for (const line of nameStatus.split("\n")) {
    const [status, ...rest] = line.split("\t");
    const path = rest.join("\t");
    if (status !== "" && path !== "") {
      changes.push({ path, status: status.charAt(0), ...(counts.get(path) ?? { added: 0, deleted: 0, binary: false }) });
    }
  }
  return changes;
}

function unsafePath(path: string): boolean {
  return path.startsWith("/") || path.split("/").some((part) => part === ".." || part === ".git");
}

/**
 * What the Fixer is allowed to leave behind. Source files in the allowlist may be changed, tests may only
 * be added, and nothing may be deleted. Returns the reasons a change is rejected; empty means accepted.
 */
export function checkChanges(changes: readonly Change[], policy: GuardPolicy = DEFAULT_POLICY): string[] {
  const violations: string[] = [];
  if (changes.length === 0) {
    return ["the change is empty"];
  }
  if (changes.length > policy.maxFiles) {
    violations.push(`${changes.length} files changed, more than the limit of ${policy.maxFiles}`);
  }
  const lines = changes.reduce((sum, change) => sum + change.added + change.deleted, 0);
  if (lines > policy.maxChangedLines) {
    violations.push(`${lines} changed lines, more than the limit of ${policy.maxChangedLines}`);
  }
  let addedTests = 0;
  let changedSources = 0;
  for (const change of changes) {
    const isTest = policy.testPrefixes.some((prefix) => change.path.startsWith(prefix));
    const isSource = policy.sourcePrefixes.some((prefix) => change.path.startsWith(prefix));
    if (unsafePath(change.path)) {
      violations.push(`unsafe path: ${change.path}`);
    } else if (!isTest && !isSource) {
      violations.push(`outside the allowlist: ${change.path}`);
    } else if (change.binary) {
      violations.push(`binary file: ${change.path}`);
    } else if (change.status === "D") {
      violations.push(`deleted: ${change.path}`);
    } else if (isTest && change.status !== "A") {
      violations.push(`existing test edited: ${change.path}`);
    } else if (isTest) {
      addedTests++;
    } else {
      changedSources++;
    }
  }
  if (addedTests === 0) {
    violations.push("no new test was added");
  }
  if (changedSources === 0) {
    violations.push("no source file was changed");
  }
  return violations;
}

/** Test files the change adds, which the Fixer must prove fail before the fix. */
export function addedTestFiles(changes: readonly Change[], policy: GuardPolicy = DEFAULT_POLICY): string[] {
  return changes.filter((change) => change.status === "A" && policy.testPrefixes.some((prefix) => change.path.startsWith(prefix))).map((change) => change.path);
}
