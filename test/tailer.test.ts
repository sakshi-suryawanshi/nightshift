import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, renameSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { INITIAL_TAIL_STATE, loadTailState, readNewLines, saveTailState } from "../src/watcher/tailer.js";

async function withDir(check: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "tailer-"));
  try {
    await check(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const texts = (lines: Array<{ text: string }>) => lines.map((line) => line.text);

test("a missing file yields nothing and keeps the state", () =>
  withDir(async (dir) => {
    const result = await readNewLines(join(dir, "none.log"), INITIAL_TAIL_STATE);
    assert.deepEqual(result, { lines: [], state: INITIAL_TAIL_STATE });
  }));

test("reads only new complete lines, numbers them, and leaves a partial line for later", () =>
  withDir(async (dir) => {
    const log = join(dir, "app.log");
    writeFileSync(log, "one\ntwo\n\nthr");
    const first = await readNewLines(log, INITIAL_TAIL_STATE);
    assert.deepEqual(first.lines, [{ n: 1, text: "one" }, { n: 2, text: "two" }]);
    assert.equal(first.state.line, 3);
    appendFileSync(log, "ee\nfour\r\n");
    const second = await readNewLines(log, first.state);
    assert.deepEqual(second.lines, [{ n: 4, text: "three" }, { n: 5, text: "four" }]);
    const third = await readNewLines(log, second.state);
    assert.deepEqual(third.lines, []);
    assert.equal(third.state.generation, 0);
  }));

test("a line without a newline is not consumed", () =>
  withDir(async (dir) => {
    const log = join(dir, "app.log");
    writeFileSync(log, "incomplete");
    const result = await readNewLines(log, INITIAL_TAIL_STATE);
    assert.deepEqual(result.lines, []);
    assert.equal(result.state.offset, 0);
  }));

test("truncation starts a new generation from the top", () =>
  withDir(async (dir) => {
    const log = join(dir, "app.log");
    writeFileSync(log, "aaaa\nbbbb\ncccc\n");
    const first = await readNewLines(log, INITIAL_TAIL_STATE);
    truncateSync(log, 0);
    appendFileSync(log, "new\n");
    const second = await readNewLines(log, first.state);
    assert.deepEqual(second.lines, [{ n: 1, text: "new" }]);
    assert.equal(second.state.generation, 1);
  }));

test("rotation to a new inode starts a new generation", () =>
  withDir(async (dir) => {
    const log = join(dir, "app.log");
    writeFileSync(log, "old1\nold2\n");
    const first = await readNewLines(log, INITIAL_TAIL_STATE);
    renameSync(log, join(dir, "app.log.1"));
    writeFileSync(log, "fresh long enough line one\nfresh two\nfresh three\n");
    const second = await readNewLines(log, first.state);
    assert.deepEqual(texts(second.lines), ["fresh long enough line one", "fresh two", "fresh three"]);
    assert.equal(second.state.generation, 1);
  }));

test("a file rewritten in place, longer than before, is detected by its head", () =>
  withDir(async (dir) => {
    const log = join(dir, "app.log");
    writeFileSync(log, "first generation line\n");
    const first = await readNewLines(log, INITIAL_TAIL_STATE);
    writeFileSync(log, "second generation line that is clearly longer than before\nmore\n");
    const second = await readNewLines(log, first.state);
    assert.equal(second.state.generation, 1);
    assert.deepEqual(texts(second.lines), ["second generation line that is clearly longer than before", "more"]);
  }));

test("maxBytes bounds one read and the rest follows on the next", () =>
  withDir(async (dir) => {
    const log = join(dir, "app.log");
    writeFileSync(log, "aaaa\nbbbb\ncccc\n");
    const first = await readNewLines(log, INITIAL_TAIL_STATE, 10);
    assert.deepEqual(texts(first.lines), ["aaaa", "bbbb"]);
    const second = await readNewLines(log, first.state, 10);
    assert.deepEqual(second.lines, [{ n: 3, text: "cccc" }]);
  }));

test("state is saved atomically and a missing or corrupt file starts from the top", () =>
  withDir(async (dir) => {
    const path = join(dir, "nested", "state.json");
    assert.deepEqual(await loadTailState(path), INITIAL_TAIL_STATE);
    const state = { inode: 5, offset: 10, line: 2, generation: 1, headLen: 4, head: "abc" };
    await saveTailState(path, state);
    assert.deepEqual(await loadTailState(path), state);
    writeFileSync(path, "{not json");
    assert.deepEqual(await loadTailState(path), INITIAL_TAIL_STATE);
    writeFileSync(path, JSON.stringify({ inode: -1 }));
    assert.deepEqual(await loadTailState(path), INITIAL_TAIL_STATE);
    writeFileSync(path, "null");
    assert.deepEqual(await loadTailState(path), INITIAL_TAIL_STATE);
  }));
