import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { FileOmegaDurableTaskJournalStore } from "@future-agi/omega-core";
import { FileGitHost } from "../src/durable/git-host.js";
import { LockHeldError } from "../src/durable/lock.js";
import { STEP_IDS } from "../src/durable/pipeline.js";
import { runSupervisor, TASK_ID } from "../src/durable/supervisor.js";
import { fakeWorkers, makeFixture, type Fixture } from "./helpers.js";

const FIXTURE = join(process.cwd(), "test", "fixtures", "pipeline-worker.ts");

interface Run {
  fx: Fixture;
  markDir: string;
  start(env?: Record<string, string>): ChildProcess;
}

async function withRun(check: (run: Run) => Promise<void>): Promise<void> {
  const fx = makeFixture();
  const markDir = mkdtempSync(join(tmpdir(), "marks-"));
  const children: ChildProcess[] = [];
  try {
    fx.error("alpha");
    await check({
      fx,
      markDir,
      start(env = {}) {
        const child = spawn(process.execPath, ["--import", "tsx", FIXTURE], {
          env: { ...process.env, STATE_DIR: fx.state, REPO: fx.repo, MARK_DIR: markDir, ...env },
          stdio: ["ignore", "pipe", "pipe"]
        });
        child.stderr?.on("data", (chunk: Buffer) => process.stderr.write(chunk));
        children.push(child);
        return child;
      }
    });
  } finally {
    for (const child of children) {
      child.kill("SIGKILL");
    }
    fx.cleanup();
    rmSync(markDir, { recursive: true, force: true });
  }
}

async function waitFor(path: string, ms = 30_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!existsSync(path)) {
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${path}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function exited(child: ChildProcess): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
}

const calls = (markDir: string): string[] => readFileSync(join(markDir, "calls.log"), "utf8").trim().split("\n");
const records = (fx: Fixture) => new FileOmegaDurableTaskJournalStore(join(fx.state, "journal.jsonl")).list({ taskId: TASK_ID });
const runEvents = (fx: Fixture) =>
  readFileSync(fx.runLog, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { event: string; [key: string]: unknown });

async function killAt(run: Run, step: string): Promise<void> {
  const child = run.start({ HOLD_STEP: step });
  await waitFor(join(run.markDir, `${step}.held`));
  child.kill("SIGKILL");
  assert.equal((await exited(child)).signal, "SIGKILL");
}

test("kill -9 mid-fix: finished steps replay with no new model call, the fix step completes, and a live second instance is refused", () =>
  withRun(async (run) => {
    const first = run.start({ HOLD_STEP: "fix" });
    await waitFor(join(run.markDir, "fix.held"));

    // A second supervisor on the same state is refused while the first is alive.
    await assert.rejects(
      runSupervisor({ stateDir: run.fx.state, logPath: run.fx.log, repoRoot: run.fx.repo, runLogPath: run.fx.runLog, workers: fakeWorkers(), host: new FileGitHost(join(run.markDir, "prs")), once: true }),
      (err: unknown) => err instanceof LockHeldError
    );

    first.kill("SIGKILL");
    assert.equal((await exited(first)).signal, "SIGKILL");

    const before = await records(run.fx);
    assert.deepEqual(before.filter((record) => record.status === "succeeded").map((record) => record.stepId), ["detect", "triage", "locate"]);
    assert.deepEqual(before.filter((record) => record.status === "started").map((record) => record.stepId), ["fix"]);

    const second = run.start();
    assert.deepEqual(await exited(second), { code: 0, signal: null });

    const after = await records(run.fx);
    assert.deepEqual(after.map((record) => record.stepId), [...STEP_IDS]);
    assert.ok(after.every((record) => record.status === "succeeded"));
    // triage ran once in total: after the restart it replayed from the journal with no model call.
    assert.deepEqual(calls(run.markDir), ["triage", "fix", "fix", "sonar"]);

    const events = runEvents(run.fx);
    const resume = events.find((event) => event.event === "resume");
    assert.deepEqual(resume?.interruptedSteps, ["fix"]);
    assert.deepEqual(resume?.finishedSteps, ["detect", "triage", "locate"]);
    assert.deepEqual(events.filter((event) => event.event === "step_replayed").map((event) => event.step), ["detect", "triage", "locate"]);
    assert.ok(events.some((event) => event.event === "supervisor_start" && typeof event.tookOverStaleLockFrom === "number"));
    const done = events.filter((event) => event.event === "epoch_done").pop();
    assert.equal(done?.status, "succeeded");
    assert.equal(done?.resumed, true);
    assert.equal(done?.finalState, "pr_opened_gate_passed");
    assert.equal(existsSync(join(run.fx.state, "supervisor.lock")), false);
  }));

test("kill -9 right after the PR was created but before it was journaled: the restart reuses it and opens no duplicate", () =>
  withRun(async (run) => {
    await killAt(run, "open_pr");
    const prDir = join(run.markDir, "prs");
    assert.equal(readdirSync(prDir).length, 1);
    const stuck = (await records(run.fx)).filter((record) => record.status === "started").map((record) => record.stepId);
    assert.deepEqual(stuck, ["open_pr"]);

    assert.deepEqual(await exited(run.start()), { code: 0, signal: null });

    assert.equal(readdirSync(prDir).length, 1, "still exactly one pull request");
    const openPr = (await records(run.fx)).find((record) => record.stepId === "open_pr");
    assert.match(JSON.stringify(openPr?.result), /"reused":true/);
    assert.deepEqual(calls(run.markDir), ["triage", "fix", "sonar"], "no step before open_pr ran twice");
  }));

test("a journal cut off mid-line by the kill does not stop the restart", () =>
  withRun(async (run) => {
    await killAt(run, "fix");
    appendFileSync(join(run.fx.state, "journal.jsonl"), '{"protocol":"omega-durable-task-journal-rec');
    assert.deepEqual(await exited(run.start()), { code: 0, signal: null });
    const after = await records(run.fx);
    assert.deepEqual(after.map((record) => record.stepId), [...STEP_IDS]);
    assert.ok(after.every((record) => record.status === "succeeded"));
    assert.equal(calls(run.markDir).filter((call) => call === "triage").length, 1);
  }));

test("SIGTERM releases the lock and exits, and the next start resumes the same step", () =>
  withRun(async (run) => {
    mkdirSync(run.markDir, { recursive: true });
    const child = run.start({ HOLD_STEP: "fix" });
    await waitFor(join(run.markDir, "fix.held"));
    child.kill("SIGTERM");
    assert.deepEqual(await exited(child), { code: 143, signal: null });
    assert.equal(existsSync(join(run.fx.state, "supervisor.lock")), false);
    assert.deepEqual(await exited(run.start()), { code: 0, signal: null });
    assert.ok((await records(run.fx)).every((record) => record.status === "succeeded"));
  }));
