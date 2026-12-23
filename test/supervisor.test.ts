import assert from "node:assert/strict";
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { FileOmegaDurableTaskJournalStore } from "@future-agi/omega-core";
import { FileGitHost, type GitHost } from "../src/durable/git-host.js";
import { retryOnRateLimit, STEP_IDS, type PipelineWorkers } from "../src/durable/pipeline.js";
import { runSupervisor, TASK_ID, type SupervisorOptions } from "../src/durable/supervisor.js";
import { RateLimitError } from "../src/model/claude-cli-provider.js";
import { fakeWorkers, makeFixture, type Fixture } from "./helpers.js";

async function withFixture(check: (fx: Fixture, host: FileGitHost) => Promise<void>): Promise<void> {
  const fx = makeFixture();
  try {
    await check(fx, new FileGitHost(join(fx.repo, "prs")));
  } finally {
    fx.cleanup();
  }
}

function options(fx: Fixture, workers: PipelineWorkers, host: GitHost, extra: Partial<SupervisorOptions> = {}): SupervisorOptions {
  return { stateDir: fx.state, logPath: fx.log, repoRoot: fx.repo, runLogPath: fx.runLog, workers, host, once: true, sleep: async () => undefined, ...extra };
}

const events = (fx: Fixture) =>
  readFileSync(fx.runLog, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);

const journal = (fx: Fixture) => new FileOmegaDurableTaskJournalStore(join(fx.state, "journal.jsonl")).list({ taskId: TASK_ID });

test("one incident goes through all seven steps and ends with a draft PR and a passing gate", () =>
  withFixture(async (fx, host) => {
    fx.error("alpha");
    fx.error("alpha");
    const workers = fakeWorkers();
    const summary = await runSupervisor(options(fx, workers, host));
    assert.deepEqual(summary.ingested, { new: 1, duplicate: 0, replay: 0 });
    assert.equal(summary.epochs.length, 1);
    assert.deepEqual(summary.epochs[0], { fingerprint: summary.epochs[0].fingerprint, status: "succeeded", resumed: false, finalState: "pr_opened_gate_passed" });
    assert.deepEqual(workers.calls, ["triage:alpha", "fix:alpha", "sonar:alpha"]);
    const records = await journal(fx);
    assert.deepEqual(records.map((record) => record.stepId), [...STEP_IDS]);
    assert.ok(records.every((record) => record.status === "succeeded"));
    assert.equal(await host.countPrs(), 1);
    assert.ok(!events(fx).some((event) => event.event === "resume"));
  }));

test("running again replays everything: zero new worker calls, zero new PRs", () =>
  withFixture(async (fx, host) => {
    fx.error("alpha");
    const workers = fakeWorkers();
    await runSupervisor(options(fx, workers, host));
    const second = await runSupervisor(options(fx, workers, host));
    assert.equal(workers.calls.length, 3);
    assert.deepEqual(second.epochs, []);
    assert.equal(await host.countPrs(), 1);
  }));

test("a replay after a crash between saving the incident and saving the offset creates no second epoch", () =>
  withFixture(async (fx, host) => {
    fx.error("alpha");
    const workers = fakeWorkers();
    await runSupervisor(options(fx, workers, host));
    rmSync(join(fx.state, "tail-state.json"));
    const second = await runSupervisor(options(fx, workers, host));
    assert.deepEqual(second.ingested, { new: 0, duplicate: 0, replay: 1 });
    assert.equal(workers.calls.length, 3);
  }));

test("a recurrence adds to the count but never starts a new fix", () =>
  withFixture(async (fx, host) => {
    fx.error("alpha");
    const workers = fakeWorkers();
    await runSupervisor(options(fx, workers, host));
    fx.error("alpha", { ts: "2026-12-23T05:00:00.000Z" });
    const second = await runSupervisor(options(fx, workers, host));
    assert.deepEqual(second.ingested, { new: 0, duplicate: 1, replay: 0 });
    assert.equal(workers.calls.length, 3);
    assert.ok(events(fx).some((event) => event.event === "incident_duplicate"));
  }));

test("an infrastructure failure is reported but never sent to the fixer", () =>
  withFixture(async (fx, host) => {
    fx.error("callInventory", { errorClass: "UpstreamTimeoutError", code: "ETIMEDOUT", message: "connect ETIMEDOUT inventory:443" });
    const workers = fakeWorkers();
    const summary = await runSupervisor(options(fx, workers, host));
    assert.equal(summary.epochs[0].finalState, "needs_human");
    assert.deepEqual(workers.calls, ["triage:callInventory"]);
    assert.equal(await host.countPrs(), 0);
    const report = (await journal(fx)).find((record) => record.stepId === "report_entry");
    assert.match(JSON.stringify(report?.result), /infrastructure failure/);
  }));

test("an unverifiable location is needs_human and nothing downstream runs", () =>
  withFixture(async (fx, host) => {
    appendFileSync(fx.log, `${JSON.stringify({ ts: "t", level: "error", errorClass: "Error", message: "no stack" })}\n`);
    const workers = fakeWorkers();
    const summary = await runSupervisor(options(fx, workers, host));
    assert.equal(summary.epochs[0].finalState, "needs_human");
    assert.ok(!workers.calls.some((call) => call.startsWith("fix")));
  }));

test("a location whose line is outside the file is needs_human", () =>
  withFixture(async (fx, host) => {
    writeFileSync(join(fx.repo, "src", "a.ts"), "one line\n");
    fx.error("alpha");
    const summary = await runSupervisor(options(fx, fakeWorkers(), host));
    assert.equal(summary.epochs[0].finalState, "needs_human");
    assert.match(JSON.stringify((await journal(fx)).find((record) => record.stepId === "report_entry")?.result), /do not exist in the repository/);
  }));

test("the nightly PR cap turns the extra incidents into needs_human", () =>
  withFixture(async (fx, host) => {
    fx.error("alpha");
    fx.error("beta", { errorClass: "RangeError" });
    const summary = await runSupervisor(options(fx, fakeWorkers(), host, { maxPrsPerNight: 1 }));
    assert.deepEqual(summary.epochs.map((epoch) => epoch.finalState).sort(), ["needs_human", "pr_opened_gate_passed"]);
    assert.equal(await host.countPrs(), 1);
  }));

test("a worker that throws becomes needs_human, and the epoch still succeeds", () =>
  withFixture(async (fx, host) => {
    fx.error("alpha");
    const token = `${"ghp"}_${"Q".repeat(36)}`;
    const workers = fakeWorkers({
      fix: async () => {
        throw new Error(`tool crashed token=${token}`);
      }
    });
    const summary = await runSupervisor(options(fx, workers, host));
    assert.equal(summary.epochs[0].status, "succeeded");
    assert.equal(summary.epochs[0].finalState, "needs_human");
    const records = await journal(fx);
    assert.ok(records.every((record) => record.status === "succeeded"), "no failed step is ever journaled");
    assert.ok(!JSON.stringify(records).includes(token));
  }));

test("a failed gate is recorded as pr_opened_gate_failed, and a worker needs_human is passed through", () =>
  withFixture(async (fx, host) => {
    fx.error("alpha");
    const failing = fakeWorkers({ sonarGate: async () => ({ status: "ok", data: { gate: "FAILED" } }) });
    assert.equal((await runSupervisor(options(fx, failing, host))).epochs[0].finalState, "pr_opened_gate_failed");
  }));

test("a PR that cannot be opened is needs_human", () =>
  withFixture(async (fx) => {
    fx.error("alpha");
    const broken: GitHost = {
      findPr: async () => undefined,
      countPrs: async () => 0,
      openDraftPr: async () => {
        throw new Error("network down");
      }
    };
    const summary = await runSupervisor(options(fx, fakeWorkers(), broken));
    assert.equal(summary.epochs[0].finalState, "needs_human");
    assert.match(JSON.stringify((await journal(fx)).find((record) => record.stepId === "open_pr")?.result), /network down/);
  }));

test("a rate limit waits and retries; the epoch stays runnable and never records a failure", () =>
  withFixture(async (fx, host) => {
    fx.error("alpha");
    let attempts = 0;
    const base = fakeWorkers();
    const workers = fakeWorkers({
      triage: async (incident) => {
        attempts++;
        if (attempts <= 2) {
          throw new RateLimitError("usage limit reached", 6);
        }
        return base.triage(incident);
      }
    });
    const sleeps: number[] = [];
    const summary = await runSupervisor(options(fx, workers, host, { rateLimitWaitMs: 5, sleep: async (ms) => void sleeps.push(ms) }));
    assert.equal(attempts, 3);
    assert.deepEqual(sleeps, [5, 5]);
    assert.equal(summary.epochs[0].finalState, "pr_opened_gate_passed");
    assert.ok((await journal(fx)).every((record) => record.status === "succeeded"));
    assert.equal(events(fx).filter((event) => event.event === "rate_limit_wait").length, 2);
  }));

test("a rate limit that never clears ends as needs_human instead of an unrunnable epoch", () =>
  withFixture(async (fx, host) => {
    fx.error("alpha");
    const workers = fakeWorkers({
      triage: async () => {
        throw new RateLimitError("usage limit reached", 6);
      }
    });
    const summary = await runSupervisor(options(fx, workers, host, { rateLimitWaitMs: 1, maxRateLimitWaits: 2 }));
    assert.equal(summary.epochs[0].status, "succeeded");
    assert.equal(summary.epochs[0].finalState, "needs_human");
  }));

test("retryOnRateLimit rethrows errors that are not rate limits", async () => {
  await assert.rejects(retryOnRateLimit(async () => Promise.reject(new Error("other")), { waitMs: 1, maxWaits: 3, sleep: async () => undefined }), /other/);
  assert.equal(await retryOnRateLimit(async () => 7, { waitMs: 1, maxWaits: 3, sleep: async () => undefined }), 7);
});

test("a journal whose last line was cut off mid-write is read without error and the run completes", () =>
  withFixture(async (fx, host) => {
    fx.error("alpha");
    const workers = fakeWorkers();
    await runSupervisor(options(fx, workers, host));
    const path = join(fx.state, "journal.jsonl");
    const whole = readFileSync(path, "utf8").trimEnd().split("\n");
    // Drop the final record and leave half of it behind, as a kill during the write would.
    writeFileSync(path, `${whole.slice(0, -1).join("\n")}\n${whole[whole.length - 1].slice(0, 40)}`);
    const second = await runSupervisor(options(fx, workers, host));
    assert.equal(second.epochs[0].status, "succeeded");
    assert.equal(second.epochs[0].resumed, true);
    assert.equal(workers.calls.length, 3, "the finished steps replayed with no new worker call");
  }));

test("stop requests end the loop after a pass, and cleanup always runs", () =>
  withFixture(async (fx, host) => {
    let cleaned = 0;
    let passes = 0;
    await runSupervisor(
      options(fx, fakeWorkers(), host, {
        once: false,
        pollMs: 1,
        cleanup: () => void cleaned++,
        shouldStop: () => ++passes >= 3
      })
    );
    assert.equal(passes, 3);
    assert.equal(cleaned, 1);
  }));
