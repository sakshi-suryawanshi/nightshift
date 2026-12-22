import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createLogger } from "../demo-app/src/logger.js";
import { createApp } from "../demo-app/src/server.js";
import { planTraffic, runTraffic } from "../demo-app/src/traffic.js";
import { scanLog } from "../src/watcher/watcher.js";

async function withRepo(check: (repo: string, log: string) => Promise<void>): Promise<void> {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "watcher-")));
  try {
    mkdirSync(join(repo, "src"));
    writeFileSync(join(repo, "src", "a.ts"), "line\n".repeat(100));
    await check(repo, join(repo, "app.log"));
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}

interface EntryOptions {
  repo: string;
  line?: number;
  fn?: string;
  message?: string;
  errorClass?: string;
  code?: string;
  ts?: string;
  file?: string;
  route?: string;
}

function errorEntry(options: EntryOptions): string {
  const file = options.file ?? join(options.repo, "src", "a.ts");
  const fn = options.fn ?? "doWork";
  return JSON.stringify({
    ts: options.ts ?? "2026-12-23T01:00:00.000Z",
    level: "error",
    msg: "unhandled error",
    requestId: "req-1",
    route: options.route ?? "GET /x",
    errorClass: options.errorClass ?? "TypeError",
    message: options.message ?? "boom",
    stack: `${options.errorClass ?? "TypeError"}: boom\n    at ${fn} (${file}:${options.line ?? 10}:5)\n    at node:internal/main:1:1`,
    ...(options.code ? { code: options.code } : {})
  });
}

test("duplicates group into one incident with computed counts and times", () =>
  withRepo(async (repo, log) => {
    const rows = [1, 2, 3].map((i) => errorEntry({ repo, message: `user ${i} broke`, ts: `2026-12-23T01:0${i}:00.000Z` }));
    writeFileSync(log, `${rows.join("\n")}\n`);
    const { incidents } = await scanLog({ logPath: log, repoRoot: repo });
    assert.equal(incidents.length, 1);
    const [incident] = incidents;
    assert.equal(incident.count, 3);
    assert.equal(incident.firstSeen, "2026-12-23T01:01:00.000Z");
    assert.equal(incident.lastSeen, "2026-12-23T01:03:00.000Z");
    assert.deepEqual(incident.evidence.map((e) => e.line), [1, 2, 3]);
    assert.deepEqual(incident.location, { file: "src/a.ts", line: 10, column: 5, function: "doWork", verified: true });
    assert.equal(incident.category, "code");
  }));

test("a shifted line number keeps the same fingerprint", () =>
  withRepo(async (repo, log) => {
    writeFileSync(log, `${errorEntry({ repo, line: 10 })}\n`);
    const before = await scanLog({ logPath: log, repoRoot: repo });
    writeFileSync(log, `${errorEntry({ repo, line: 25 })}\n`);
    const after = await scanLog({ logPath: log, repoRoot: repo });
    assert.equal(before.incidents[0].fingerprint, after.incidents[0].fingerprint);
    assert.equal(after.incidents[0].location?.line, 25);
  }));

test("different functions or classes are separate incidents", () =>
  withRepo(async (repo, log) => {
    writeFileSync(
      log,
      `${[errorEntry({ repo }), errorEntry({ repo, fn: "other" }), errorEntry({ repo, errorClass: "RangeError" })].join("\n")}\n`
    );
    assert.equal((await scanLog({ logPath: log, repoRoot: repo })).incidents.length, 3);
  }));

test("noise, follow-up lines and broken lines are counted as ignored, never as incidents", () =>
  withRepo(async (repo, log) => {
    const lines = [
      JSON.stringify({ ts: "t", level: "info", msg: "request ok" }),
      JSON.stringify({ ts: "t", level: "warn", msg: "request rejected", status: 404 }),
      JSON.stringify({ ts: "t", level: "error", msg: "request failed", status: 500 }),
      "not json at all",
      "[1,2]",
      "null",
      errorEntry({ repo })
    ];
    writeFileSync(log, `${lines.join("\n")}\n`);
    const result = await scanLog({ logPath: log, repoRoot: repo });
    assert.equal(result.incidents.length, 1);
    assert.deepEqual(result.ignored, { nonError: 2, errorWithoutClass: 1, invalidJson: 3 });
    assert.equal(result.linesRead, 7);
  }));

test("timeouts are infrastructure and unknown or missing locations are not verified", () =>
  withRepo(async (repo, log) => {
    const lines = [
      errorEntry({ repo, code: "ETIMEDOUT", errorClass: "UpstreamTimeoutError", fn: "callInventory" }),
      errorEntry({ repo, file: join(repo, "src", "gone.ts"), fn: "ghost" }),
      errorEntry({ repo, line: 5000, fn: "far" }),
      JSON.stringify({ ts: "t", level: "error", errorClass: "Error", message: "no stack" })
    ];
    writeFileSync(log, `${lines.join("\n")}\n`);
    const { incidents } = await scanLog({ logPath: log, repoRoot: repo });
    const byFn = new Map(incidents.map((incident) => [incident.function, incident]));
    assert.equal(byFn.get("callInventory")?.category, "infrastructure");
    assert.equal(byFn.get("ghost")?.location?.verified, false);
    assert.equal(byFn.get("far")?.location?.verified, false);
    assert.equal(byFn.get("<unknown>")?.location, null);
  }));

test("evidence is capped and keeps the most recent occurrence last", () =>
  withRepo(async (repo, log) => {
    const rows = Array.from({ length: 9 }, (_, i) => errorEntry({ repo, ts: `2026-12-23T01:00:0${i}.000Z`, route: `GET /r${i % 2}` }));
    writeFileSync(log, `${rows.join("\n")}\n`);
    const [incident] = (await scanLog({ logPath: log, repoRoot: repo })).incidents;
    assert.equal(incident.count, 9);
    assert.equal(incident.evidence.length, 5);
    assert.equal(incident.evidence[4].line, 9);
    assert.deepEqual(incident.routes, ["GET /r0", "GET /r1"]);
  }));

test("secrets and home paths never reach an incident", () =>
  withRepo(async (repo, log) => {
    const secret = `${"ghp"}_${"Q".repeat(36)}`;
    const entry = JSON.parse(errorEntry({ repo, message: `auth failed with token=${secret} in /Users/alice/secret/place` })) as Record<string, string>;
    entry.stack += "\n    at x (/Users/alice/other/file.ts:1:1)";
    writeFileSync(log, `${JSON.stringify(entry)}\n`);
    const text = JSON.stringify((await scanLog({ logPath: log, repoRoot: repo })).incidents);
    assert.ok(!text.includes(secret));
    assert.ok(!text.includes("alice"));
    assert.ok(!text.includes(repo));
  }));

test("the saved state resumes after already-seen lines and the input state is not modified", () =>
  withRepo(async (repo, log) => {
    writeFileSync(log, `${errorEntry({ repo })}\n`);
    const first = await scanLog({ logPath: log, repoRoot: repo });
    appendFileSync(log, `${errorEntry({ repo, fn: "second" })}\n`);
    const second = await scanLog({ logPath: log, repoRoot: repo, state: first.state });
    assert.deepEqual(second.incidents.map((incident) => incident.function), ["second"]);
    assert.equal(second.incidents[0].evidence[0].line, 2);
    const replay = await scanLog({ logPath: log, repoRoot: repo, state: first.state });
    assert.equal(replay.incidents.length, 1);
  }));

test("nothing logged means nothing reported", () =>
  withRepo(async (repo, log) => {
    assert.equal((await scanLog({ logPath: log, repoRoot: repo })).incidents.length, 0);
    writeFileSync(log, "");
    assert.equal((await scanLog({ logPath: log, repoRoot: repo })).incidents.length, 0);
  }));

test("acceptance: a real demo-app night yields exactly 3 code incidents and the timeout, nothing invented", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "watcher-sample-")));
  const logPath = join(dir, "app.log");
  const server = createApp(createLogger((line) => appendFileSync(logPath, `${line}\n`)));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const plan = planTraffic({ seed: 42, durationMs: 30 * 60_000 });
    await runTraffic(plan, {
      baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      sleep: async () => undefined
    });
    const result = await scanLog({ logPath, repoRoot: process.cwd() });
    const summary = result.incidents
      .map((incident) => `${incident.category}:${incident.errorClass}:${incident.function}:${incident.location?.file}:${incident.location?.verified}`)
      .sort();
    assert.deepEqual(summary, [
      "code:RangeError:buildPage:demo-app/src/handlers.ts:true",
      "code:TypeError:applyCoupon:demo-app/src/handlers.ts:true",
      "code:TypeError:getUserProfile:demo-app/src/handlers.ts:true",
      "infrastructure:UpstreamTimeoutError:callInventoryService:demo-app/src/handlers.ts:true"
    ]);
    const sent = plan.filter((request) => request.kind.startsWith("bug_") || request.kind === "timeout_inventory").length;
    assert.equal(result.incidents.reduce((sum, incident) => sum + incident.count, 0), sent);
    assert.ok(result.ignored.errorWithoutClass >= sent, "the follow-up 'request failed' lines are ignored");
    assert.ok(result.ignored.nonError > 0);
    assert.ok(!JSON.stringify(result.incidents).includes(process.cwd()), "no absolute repository path leaks");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});
