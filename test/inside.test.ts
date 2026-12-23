import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { resolveInside } from "../src/guards/inside.js";

const ROOT = join("/", "work", "repo");

test("relative paths and the root itself resolve inside the root", () => {
  assert.equal(resolveInside(ROOT, ".nightshift/state"), join(ROOT, ".nightshift", "state"));
  assert.equal(resolveInside(ROOT, "./runs/../runs/a.log"), join(ROOT, "runs", "a.log"));
  assert.equal(resolveInside(ROOT, "."), ROOT);
  assert.equal(resolveInside(ROOT, join(ROOT, "runs")), join(ROOT, "runs"));
});

test("parent traversal and absolute paths elsewhere are refused", () => {
  for (const value of ["..", "../x", "runs/../../x", "/etc/passwd", join("/", "work", "repo-other")]) {
    assert.throws(() => resolveInside(ROOT, value), /outside the repository/, value);
  }
});
