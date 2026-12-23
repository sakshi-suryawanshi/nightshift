import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ReportFacts } from "../src/report/report.js";
import { formatDuration, readSupervisor, renderStatus } from "../src/status/status.js";

const facts: ReportFacts = {
  incidents: [
    { fingerprint: "aaaaaaaaaaaa", errorClass: "TypeError", function: "applyCoupon", category: "code", count: 4, firstSeen: "t", lastSeen: "t", state: "pr_opened_gate_passed", pr: { number: 7, url: "u" }, whatHappened: [], resumed: true },
    { fingerprint: "bbbbbbbbbbbb", errorClass: "UpstreamTimeoutError", function: "callInventory", category: "infrastructure", count: 2, firstSeen: "t", lastSeen: "t", state: "needs_human", whatHappened: [], resumed: false }
  ],
  totals: { incidents: 2, errors: 6, passed: 1, gateFailed: 0, needsHuman: 1, inProgress: 0, resumes: 1, replayedSteps: 3, rateLimitWaits: 0, supervisorStarts: 2 },
  window: { start: "2026-12-23T03:00:00.000Z", end: "2026-12-23T09:00:00.000Z", hours: 6 }
};
const NOW = new Date("2026-12-23T10:00:00.000Z");

test("durations are shown in hours and minutes", () => {
  assert.equal(formatDuration(0), "0m");
  assert.equal(formatDuration(59 * 60_000), "59m");
  assert.equal(formatDuration(62 * 60_000), "1h 02m");
  assert.equal(formatDuration(-5), "0m");
});

test("the dashboard reports the supervisor, the counts, each incident and the latest events", () => {
  const events = [{ ts: "2026-12-23T08:59:59.000Z", event: "epoch_done", fingerprint: "aaaaaaaaaaaa", status: "succeeded", finalState: "pr_opened_gate_passed" }, { event: "odd" }];
  const text = renderStatus({ now: NOW, supervisor: { pid: 42, startedAt: "2026-12-23T08:58:00.000Z", alive: true }, facts, events });
  assert.match(text, /supervisor:  running, pid 42, up 1h 02m/);
  assert.match(text, /6 hours, 2 events/);
  assert.match(text, /2 found from 6 logged errors/);
  assert.match(text, /\[PR \+ GATE PASSED\] TypeError in applyCoupon x4, PR #7, resumed after a stop/);
  assert.match(text, /\[NEEDS A PERSON\] UpstreamTimeoutError in callInventory x2$/m);
  assert.match(text, /1 resume\(s\), 3 step\(s\) replayed/);
  assert.match(text, /08:59:59 epoch_done aaaaaa succeeded pr_opened_gate_passed/);
  assert.match(text, /--:--:-- odd/);
});

test("a stopped supervisor and an empty night are described plainly", () => {
  const stale = renderStatus({ now: NOW, supervisor: { pid: 9, startedAt: "x", alive: false }, facts, events: [] });
  assert.match(stale, /STOPPED: a stale lock from pid 9/);
  assert.ok(!stale.includes("latest events"));
  const empty = renderStatus({ now: NOW, facts: { incidents: [], totals: { ...facts.totals, incidents: 0 }, window: { hours: 0 } }, events: [] });
  assert.match(empty, /not running/);
  assert.match(empty, /run log:     empty/);
  assert.ok(!empty.includes("per incident"));
});

test("readSupervisor reads the lock and tells a live pid from a dead one", async () => {
  const dir = mkdtempSync(join(tmpdir(), "status-"));
  try {
    const lock = join(dir, "supervisor.lock");
    assert.equal(await readSupervisor(lock), undefined);
    writeFileSync(lock, `${JSON.stringify({ pid: 77, startedAt: "2026-12-23T03:00:00.000Z" })}\n`);
    assert.deepEqual(await readSupervisor(lock, () => true), { pid: 77, startedAt: "2026-12-23T03:00:00.000Z", alive: true });
    assert.equal((await readSupervisor(lock, () => false))?.alive, false);
    for (const bad of ["garbage", "null", JSON.stringify({ pid: "x" })]) {
      writeFileSync(lock, bad);
      assert.equal(await readSupervisor(lock), undefined);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
