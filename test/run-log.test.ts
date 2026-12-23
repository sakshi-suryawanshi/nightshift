import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { RunLog, scrubDeep } from "../src/durable/run-log.js";

function withDir(check: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "runlog-"));
  return check(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

const lines = (path: string) =>
  readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);

test("writes ordered JSON lines with a timestamp and scrubs secrets and home paths", () =>
  withDir(async (dir) => {
    const path = join(dir, "nested", "run.log");
    const secret = `${"ghp"}_${"K".repeat(36)}`;
    const log = new RunLog(path, { repoRoot: "/Users/alice/work/nightshift", now: () => new Date("2026-12-23T03:00:00.000Z") });
    log.fire("first", { note: `token=${secret}`, where: "/Users/alice/work/nightshift/src/a.ts", nested: [{ home: "/Users/bob/x" }] });
    await log.append("second", { n: 2 });
    const entries = lines(path);
    assert.deepEqual(entries.map((entry) => entry.event), ["first", "second"]);
    assert.equal(entries[0].ts, "2026-12-23T03:00:00.000Z");
    const text = readFileSync(path, "utf8");
    assert.ok(!text.includes(secret) && !text.includes("alice") && !text.includes("bob"));
    assert.equal(entries[0].where, "<repo>/src/a.ts");
  }));

test("stops at the size cap with one marker line, and counts what is already in the file", () =>
  withDir(async (dir) => {
    const path = join(dir, "run.log");
    const log = new RunLog(path, { maxBytes: 400 });
    for (let i = 0; i < 30; i++) {
      await log.append("tick", { i });
    }
    const entries = lines(path);
    assert.equal(entries[entries.length - 1].event, "log_capped");
    assert.ok(readFileSync(path, "utf8").length <= 400 + 100);
    const again = new RunLog(path, { maxBytes: 400 });
    await again.append("after_restart");
    assert.equal(lines(path).filter((entry) => entry.event === "log_capped").length, 2);
  }));

test("fire drops a failed write instead of rejecting", async () => {
  const log = new RunLog("/dev/null/not-a-dir/run.log");
  log.fire("x");
  await assert.rejects(log.append("y"));
});

test("scrubDeep leaves non-strings alone", () => {
  assert.deepEqual(scrubDeep({ a: 1, b: null, c: [true, "/home/zed/q"] }), { a: 1, b: null, c: [true, "~/q"] });
});
