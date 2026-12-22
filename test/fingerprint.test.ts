import assert from "node:assert/strict";
import { test } from "node:test";
import { fingerprint, normalizeMessage, parseStack, repoRelative, topRepoFrame } from "../src/watcher/fingerprint.js";

const STACK = [
  "TypeError: boom",
  "    at applyCoupon (/repo/demo-app/src/handlers.ts:40:35)",
  "    at async createOrder (file:///repo/demo-app/src/handlers.ts:68:13)",
  "    at new Thing (/repo/node_modules/dep/index.js:1:1)",
  "    at Server.<anonymous> (node:internal/http:5:5)",
  "    at /repo/demo-app/src/anon.ts:9:9",
  "    not a frame"
].join("\n");

test("parseStack reads named, async, new and anonymous frames and skips other lines", () => {
  const frames = parseStack(STACK);
  assert.deepEqual(
    frames.map((frame) => [frame.fn, frame.file, frame.line, frame.column]),
    [
      ["applyCoupon", "/repo/demo-app/src/handlers.ts", 40, 35],
      ["createOrder", "/repo/demo-app/src/handlers.ts", 68, 13],
      ["Thing", "/repo/node_modules/dep/index.js", 1, 1],
      ["Server.<anonymous>", "node:internal/http", 5, 5],
      [null, "/repo/demo-app/src/anon.ts", 9, 9]
    ]
  );
});

test("repoRelative accepts repository files and rejects internals, dependencies and outside paths", () => {
  assert.equal(repoRelative("/repo/demo-app/src/a.ts", "/repo"), "demo-app/src/a.ts");
  assert.equal(repoRelative("demo-app/src/a.ts", "/repo"), "demo-app/src/a.ts");
  assert.equal(repoRelative("/repo/node_modules/x/y.js", "/repo"), null);
  assert.equal(repoRelative("node:internal/x", "/repo"), null);
  assert.equal(repoRelative("/elsewhere/a.ts", "/repo"), null);
  assert.equal(repoRelative("/repo", "/repo"), null);
});

test("topRepoFrame skips frames outside the repository", () => {
  const frames = parseStack("x\n    at a (node:internal/x:1:1)\n    at b (/repo/src/b.ts:2:3)");
  assert.equal(topRepoFrame(frames, "/repo")?.file, "src/b.ts");
  assert.equal(topRepoFrame(parseStack("x\n    at a (node:internal/x:1:1)"), "/repo"), null);
});

test("normalizeMessage masks numbers, ids and spacing but keeps the meaning", () => {
  assert.equal(normalizeMessage("connect ETIMEDOUT inventory:443"), "connect ETIMEDOUT inventory:<n>");
  assert.equal(normalizeMessage("order 8f14e45f-ceea-467a-9af5-3b8d4f1b2c3d  failed"), "order <id> failed");
  assert.equal(normalizeMessage("token deadbeefcafe1234 expired"), "token <id> expired");
  assert.equal(normalizeMessage("reading 'trim'"), "reading 'trim'");
});

test("fingerprint ignores values that vary, and tells different failures apart", () => {
  const base = fingerprint("TypeError", "user 7 has no address", "getUserProfile");
  assert.equal(base, fingerprint("TypeError", "user 12 has no address", "getUserProfile"));
  assert.notEqual(base, fingerprint("RangeError", "user 7 has no address", "getUserProfile"));
  assert.notEqual(base, fingerprint("TypeError", "user 7 has no address", "otherFunction"));
  assert.notEqual(base, fingerprint("TypeError", "different message", "getUserProfile"));
  assert.equal(base.length, 12);
});
