import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { IncidentStore } from "../src/durable/incident-store.js";
import type { Incident } from "../src/watcher/watcher.js";

function incident(fingerprint: string, count: number, lastLine: number, ts = "2026-12-23T01:00:00.000Z"): Incident {
  return {
    fingerprint,
    category: "code",
    errorClass: "TypeError",
    message: "boom",
    function: "f",
    location: null,
    count,
    firstSeen: ts,
    lastSeen: ts,
    evidence: [{ line: lastLine, ts }],
    routes: [],
    stack: ""
  };
}

async function withPath(check: (path: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "incidents-"));
  try {
    await check(join(dir, "nested", "incidents.jsonl"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("new, then replay of the same scan, then a real recurrence that only adds to the count", () =>
  withPath(async (path) => {
    const store = new IncidentStore(path);
    assert.equal(await store.register(incident("aaa", 2, 2), 0), "new");
    assert.equal(await store.register(incident("aaa", 2, 2), 0), "replay");
    assert.equal(await store.register(incident("aaa", 3, 9, "2026-12-23T04:00:00.000Z"), 0), "duplicate");
    assert.equal(store.get("aaa")?.count, 5);
    assert.equal(store.get("aaa")?.lastSeen, "2026-12-23T04:00:00.000Z");
    assert.equal(store.list().length, 1);
  }));

test("a fresh process sees the same state, and a replay after a crash changes nothing", () =>
  withPath(async (path) => {
    const first = new IncidentStore(path);
    await first.register(incident("aaa", 2, 2), 0);
    await first.register(incident("bbb", 1, 3, "2026-12-23T02:00:00.000Z"), 0);
    await first.register(incident("aaa", 3, 9), 0);
    const second = new IncidentStore(path);
    await second.load();
    assert.deepEqual(second.list().map((item) => [item.fingerprint, item.count]), [["aaa", 5], ["bbb", 1]]);
    assert.equal(await second.register(incident("aaa", 3, 9), 0), "replay");
    assert.equal(second.get("aaa")?.count, 5);
    assert.equal(await second.register(incident("aaa", 1, 2), 1), "duplicate");
  }));

test("a partial last line from a kill mid-write is skipped and does not corrupt the next write", () =>
  withPath(async (path) => {
    const store = new IncidentStore(path);
    await store.register(incident("aaa", 1, 1), 0);
    appendFileSync(path, '{"kind":"incident","incident":{"finger');
    const reopened = new IncidentStore(path);
    await reopened.load();
    assert.equal(reopened.list().length, 1);
    assert.equal(await reopened.register(incident("ccc", 1, 4), 0), "new");
    const again = new IncidentStore(path);
    await again.load();
    assert.deepEqual(again.list().map((item) => item.fingerprint).sort(), ["aaa", "ccc"]);
    assert.ok(readFileSync(path, "utf8").endsWith("\n"));
  }));

test("an incident the store does not know has no record", () =>
  withPath(async (path) => {
    const store = new IncidentStore(path);
    await store.load();
    assert.equal(store.get("zzz"), undefined);
    assert.deepEqual(store.list(), []);
  }));
