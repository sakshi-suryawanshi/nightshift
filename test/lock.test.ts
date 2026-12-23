import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { acquireLock, LockHeldError, processIsAlive } from "../src/durable/lock.js";

async function withDir(check: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "lock-"));
  try {
    await check(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a second instance is refused while the first holds the lock", () =>
  withDir(async (dir) => {
    const path = join(dir, "nested", "supervisor.lock");
    const first = await acquireLock(path);
    assert.equal(JSON.parse(readFileSync(path, "utf8")).pid, process.pid);
    await assert.rejects(acquireLock(path), (err: unknown) => err instanceof LockHeldError && err.pid === process.pid);
    await first.release();
    assert.equal(existsSync(path), false);
    await (await acquireLock(path)).release();
  }));

test("a lock left by a dead process is taken over, and the old pid is reported", () =>
  withDir(async (dir) => {
    const path = join(dir, "supervisor.lock");
    writeFileSync(path, `${JSON.stringify({ pid: 999_999 })}\n`);
    const lock = await acquireLock(path, () => false);
    assert.equal(lock.previousPid, 999_999);
    assert.equal(JSON.parse(readFileSync(path, "utf8")).pid, process.pid);
    lock.releaseSync();
    assert.equal(existsSync(path), false);
  }));

test("an unreadable lock file counts as stale", () =>
  withDir(async (dir) => {
    const path = join(dir, "supervisor.lock");
    writeFileSync(path, "garbage");
    const lock = await acquireLock(path);
    assert.equal(lock.previousPid, undefined);
    await lock.release();
  }));

test("release never removes a lock that now belongs to someone else", () =>
  withDir(async (dir) => {
    const path = join(dir, "supervisor.lock");
    const lock = await acquireLock(path);
    writeFileSync(path, `${JSON.stringify({ pid: process.pid + 1 })}\n`);
    await lock.release();
    lock.releaseSync();
    assert.equal(existsSync(path), true);
  }));

test("a lock that cannot be created for another reason is an error", () =>
  withDir(async (dir) => {
    writeFileSync(join(dir, "file"), "x");
    await assert.rejects(acquireLock(join(dir, "file", "sub", "supervisor.lock")));
  }));

test("processIsAlive tells a live pid from a dead one", () => {
  assert.equal(processIsAlive(process.pid), true);
  assert.equal(processIsAlive(2_147_483_000), false);
});
