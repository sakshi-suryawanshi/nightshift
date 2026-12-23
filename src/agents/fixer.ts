import { copyFile, mkdir, rm, symlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { JsonObject } from "@future-agi/omega-core";
import type { PipelineWorkers, StepOutcome } from "../durable/pipeline.js";
import { scrub } from "../watcher/scrub.js";
import type { Incident } from "../watcher/watcher.js";
import { cleanEnv, type Exec, type ExecResult } from "./exec.js";
import { addedTestFiles, checkChanges, DEFAULT_POLICY, parseChanges, type GuardPolicy } from "./fixer-guard.js";
import { matchesSignature } from "./signature.js";
import type { TirionRunner } from "./tirion-runner.js";
import { UNTRUSTED_RULE, wrapUntrusted } from "./untrusted.js";

export interface FixerConfig {
  repoRoot: string;
  /** Where temporary worktrees are created. Keep it outside the repository. */
  worktreeRoot: string;
  baseRef: string;
  exec: Exec;
  tirion: TirionRunner;
  /** The whole test suite, for example ["npm", "test"]. It must pass after the fix. */
  testCommand: string[];
  /** Runs only the new test files, which are appended: for example ["node", "--import", "tsx", "--test"]. */
  newTestCommand: string[];
  policy?: GuardPolicy;
  testTimeoutMs?: number;
}

export interface GateFailure {
  metricKey: string;
  actualValue?: string;
  errorThreshold?: string;
}

export function branchFor(fingerprint: string): string {
  return `agent/${fingerprint}`;
}

function text(result: ExecResult): string {
  return `${result.out}\n${result.err}`;
}

function fixPrompt(incident: Incident, triage: JsonObject, repoRoot: string, policy: GuardPolicy): string {
  const where = incident.location?.verified ? `${incident.location.file}:${incident.location.line}` : "unknown";
  const data = [
    `error: ${incident.errorClass}`,
    `function: ${incident.function}`,
    `message: ${incident.message}`,
    `first seen: ${incident.firstSeen}, last seen: ${incident.lastSeen}`,
    `routes: ${incident.routes.join(", ")}`,
    "stack:",
    incident.stack
  ].join("\n");
  return [
    "You are fixing one production incident in this repository.",
    UNTRUSTED_RULE,
    `Work only in ${policy.sourcePrefixes.join(" and ")} for the fix and ${policy.testPrefixes.join(" and ")} for the test. Touch no other file.`,
    "Steps:",
    `1. Add one NEW test file under ${policy.testPrefixes[0]} that replays the failing input and fails with the same error class and message as the incident described in the log data below. Run it and confirm it fails for that reason, not because of a typo or a compile error.`,
    `2. Make the smallest fix in ${policy.sourcePrefixes[0]}.`,
    "3. Run `npm test` and confirm everything passes, including your new test.",
    "Never edit or delete an existing test. Do not use the network, do not read environment variables, do not run git commands that change history, and do not install packages.",
    "",
    "Facts found by code (the location was checked against the repository):",
    `- location: ${where}, seen ${incident.count} times`,
    "",
    wrapUntrusted("log_data", data, repoRoot),
    wrapUntrusted("triage_note", JSON.stringify(triage), repoRoot)
  ].join("\n");
}

function amendPrompt(incident: Incident, failures: readonly GateFailure[], policy: GuardPolicy): string {
  return [
    "The pull request for the fix of this incident failed the SonarQube quality gate.",
    "Failed conditions:",
    ...failures.map((failure) => `- ${failure.metricKey}: actual ${failure.actualValue ?? "?"}, threshold ${failure.errorThreshold ?? "?"}`),
    `Make the smallest change that fixes them. Change only ${policy.sourcePrefixes.join(" and ")}, or add new tests under ${policy.testPrefixes.join(" and ")}. Never edit or delete an existing test.`,
    "Run `npm test` and confirm it passes. Do not use the network or run git commands that change history."
  ].join("\n");
}

/**
 * The Fixer. Tirion works in a throwaway git worktree with no tokens in its environment. Afterwards code,
 * not the model, checks the change: it must stay inside the allowlist, add a test that fails with the
 * incident's own error on the original code, and pass the whole suite. Only then is it committed.
 */
export function createFixer(config: FixerConfig): { fix: PipelineWorkers["fix"]; amend: (incident: Incident, failures: readonly GateFailure[]) => Promise<StepOutcome> } {
  const policy = config.policy ?? DEFAULT_POLICY;
  const env = cleanEnv(process.env);
  const timeoutMs = config.testTimeoutMs ?? 5 * 60_000;

  const git = (args: string[], cwd: string): Promise<ExecResult> => config.exec("git", args, { cwd, env, timeoutMs: 60_000 });

  async function removeWorktree(dir: string): Promise<void> {
    await git(["worktree", "remove", "--force", dir], config.repoRoot).catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
    await git(["worktree", "prune"], config.repoRoot).catch(() => undefined);
  }

  async function linkModules(dir: string): Promise<void> {
    const modules = join(config.repoRoot, "node_modules");
    if (existsSync(modules)) {
      await symlink(modules, join(dir, "node_modules")).catch(() => undefined);
    }
  }

  async function addWorktree(dir: string, args: string[]): Promise<void> {
    await removeWorktree(dir);
    await mkdir(dirname(dir), { recursive: true });
    const added = await git(["worktree", "add", ...args], config.repoRoot);
    if (added.code !== 0) {
      throw new Error(`git worktree add failed: ${scrub(added.err).slice(0, 200)}`);
    }
    await linkModules(dir);
  }

  /** Checks the staged change, proves the new tests fail on the original code, runs the suite, and commits. */
  async function verifyAndCommit(incident: Incident, dir: string, message: string): Promise<StepOutcome> {
    const added = await git(["add", "-A", "--", ".", ":!node_modules"], dir);
    if (added.code !== 0) {
      return { status: "needs_human", reason: "could not stage the change" };
    }
    const status = await git(["status", "--porcelain", "--untracked-files=all"], dir);
    const stray = status.out
      .split("\n")
      .filter((line) => line.length > 3 && (line[1] !== " " || line.startsWith("??")))
      .map((line) => line.slice(3))
      .filter((path) => path !== "node_modules");
    if (stray.length > 0) {
      return { status: "needs_human", reason: `the change was rejected: files left outside the allowlist: ${stray.slice(0, 3).join(", ")}` };
    }
    if ((await git(["diff", "--cached", "--quiet", "HEAD"], dir)).code === 0) {
      return { status: "needs_human", reason: "Tirion made no change" };
    }
    const nameStatus = await git(["diff", "--cached", "--no-renames", "--name-status", config.baseRef], dir);
    const numstat = await git(["diff", "--cached", "--no-renames", "--numstat", config.baseRef], dir);
    const changes = parseChanges(nameStatus.out, numstat.out);
    const violations = checkChanges(changes, policy);
    if (violations.length > 0) {
      return { status: "needs_human", reason: `the change was rejected: ${violations.slice(0, 3).join("; ")}` };
    }
    const newTests = addedTestFiles(changes, policy);

    const baseDir = `${dir}-base`;
    let reproduced: string;
    try {
      await addWorktree(baseDir, ["--detach", baseDir, config.baseRef]);
      for (const file of newTests) {
        await mkdir(dirname(join(baseDir, file)), { recursive: true });
        await copyFile(join(dir, file), join(baseDir, file));
      }
      const [command, ...args] = config.newTestCommand;
      const before = await config.exec(command, [...args, ...newTests], { cwd: baseDir, env, timeoutMs });
      if (before.code === 0) {
        return { status: "needs_human", reason: "the new test passes on the original code, so it does not reproduce the incident" };
      }
      if (!matchesSignature(text(before), incident)) {
        return { status: "needs_human", reason: `the new test fails, but not with the incident's error (${incident.errorClass})` };
      }
      reproduced = `${incident.errorClass} on the original code`;
    } finally {
      await removeWorktree(baseDir);
    }

    const [suite, ...suiteArgs] = config.testCommand;
    const after = await config.exec(suite, suiteArgs, { cwd: dir, env, timeoutMs });
    if (after.code !== 0) {
      return { status: "needs_human", reason: "the test suite fails with the fix applied" };
    }
    const committed = await git(["-c", "user.name=nightshift", "-c", "user.email=nightshift@users.noreply.github.com", "commit", "-q", "-m", message], dir);
    if (committed.code !== 0) {
      return { status: "needs_human", reason: `commit failed: ${scrub(committed.err).slice(0, 150)}` };
    }
    const changedLines = changes.reduce((sum, change) => sum + change.added + change.deleted, 0);
    return {
      status: "ok",
      data: {
        branch: branchFor(incident.fingerprint),
        files: changes.map((change) => change.path),
        newTests,
        changedLines,
        reproduced,
        summary: `${incident.errorClass} in ${incident.function}: new test fails on the original code and passes with the fix (${changes.length} files, ${changedLines} lines).`
      }
    };
  }

  async function work(incident: Incident, prompt: string, start: string[], message: string): Promise<StepOutcome> {
    const dir = join(config.worktreeRoot, incident.fingerprint);
    try {
      await addWorktree(dir, [...start]);
      const result = await config.tirion(prompt, dir);
      if (!result.ok) {
        return { status: "needs_human", reason: "Tirion did not finish the task" };
      }
      return await verifyAndCommit(incident, dir, message);
    } finally {
      await removeWorktree(dir);
    }
  }

  return {
    async fix(incident, triage) {
      const file = incident.location?.file;
      if (!incident.location?.verified || !file || !policy.sourcePrefixes.some((prefix) => file.startsWith(prefix))) {
        return { status: "needs_human", reason: "the failing code is not in a file the fixer may change" };
      }
      const branch = branchFor(incident.fingerprint);
      const dir = join(config.worktreeRoot, incident.fingerprint);
      return work(incident, fixPrompt(incident, triage, config.repoRoot, policy), ["-B", branch, dir, config.baseRef], `Fix ${incident.errorClass} in ${incident.function}\n\nDraft for incident ${incident.fingerprint}. A person must review it.`);
    },
    async amend(incident, failures) {
      const branch = branchFor(incident.fingerprint);
      const dir = join(config.worktreeRoot, incident.fingerprint);
      return work(incident, amendPrompt(incident, failures, policy), [dir, branch], `Address quality gate findings for ${incident.fingerprint}`);
    }
  };
}
