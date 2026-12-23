import assert from "node:assert/strict";
import { test } from "node:test";
import { addedTestFiles, checkChanges, DEFAULT_POLICY, parseChanges, type Change } from "../src/agents/fixer-guard.js";

const change = (path: string, status = "A", added = 5, deleted = 0): Change => ({ path, status, added, deleted, binary: false });
const GOOD = [change("demo-app/test/repro.test.ts"), change("demo-app/src/handlers.ts", "M", 2, 1)];

test("parseChanges joins name-status and numstat, including binary files", () => {
  const changes = parseChanges("A\tdemo-app/test/a.test.ts\nM\tdemo-app/src/b.ts\nM\timg.png\n", "10\t0\tdemo-app/test/a.test.ts\n2\t1\tdemo-app/src/b.ts\n-\t-\timg.png\n");
  assert.deepEqual(changes, [
    { path: "demo-app/test/a.test.ts", status: "A", added: 10, deleted: 0, binary: false },
    { path: "demo-app/src/b.ts", status: "M", added: 2, deleted: 1, binary: false },
    { path: "img.png", status: "M", added: 0, deleted: 0, binary: true }
  ]);
  assert.deepEqual(parseChanges("", ""), []);
  assert.equal(parseChanges("A\tx", "")[0].added, 0);
});

test("a new test plus a source fix inside the allowlist is accepted", () => {
  assert.deepEqual(checkChanges(GOOD), []);
  assert.deepEqual(addedTestFiles(GOOD), ["demo-app/test/repro.test.ts"]);
});

test("a file outside the allowlist is rejected, whatever it is", () => {
  for (const path of [".github/workflows/ci.yml", "package.json", "tools.ts", "src/durable/supervisor.ts", "demo-app/other.ts"]) {
    assert.match(checkChanges([...GOOD, change(path, "M")]).join(), /outside the allowlist/, path);
  }
});

test("unsafe paths are rejected even under an allowed prefix", () => {
  assert.match(checkChanges([...GOOD, change("demo-app/src/../../.github/x.yml")]).join(), /unsafe path/);
  assert.match(checkChanges([...GOOD, change("/etc/passwd")]).join(), /unsafe path/);
  assert.match(checkChanges([...GOOD, change("demo-app/src/.git/hooks/pre-commit")]).join(), /unsafe path/);
});

test("an existing test may not be edited or deleted, and nothing may be deleted", () => {
  assert.match(checkChanges([...GOOD, change("demo-app/test/handlers.test.ts", "M")]).join(), /existing test edited/);
  assert.match(checkChanges([...GOOD, change("demo-app/test/handlers.test.ts", "D")]).join(), /deleted/);
  assert.match(checkChanges([...GOOD, change("demo-app/src/old.ts", "D")]).join(), /deleted/);
});

test("the diff caps hold: file count and changed lines", () => {
  const many = Array.from({ length: 5 }, (_, i) => change(`demo-app/src/f${i}.ts`, "M", 1, 0));
  assert.match(checkChanges([...GOOD, ...many]).join(), /files changed, more than the limit of 4/);
  assert.match(checkChanges([change("demo-app/test/r.test.ts", "A", 100, 0), change("demo-app/src/a.ts", "M", 21, 0)]).join(), /changed lines, more than the limit of 120/);
  assert.deepEqual(checkChanges([change("demo-app/test/r.test.ts"), change("demo-app/src/a.ts", "M", 1, 0)], { ...DEFAULT_POLICY, maxChangedLines: 6 }), []);
  assert.match(checkChanges(GOOD, { ...DEFAULT_POLICY, maxChangedLines: 6 }).join(), /changed lines/);
});

test("a fix needs both a new test and a source change, and a binary file is refused", () => {
  assert.match(checkChanges([change("demo-app/src/a.ts", "M")]).join(), /no new test was added/);
  assert.match(checkChanges([change("demo-app/test/r.test.ts")]).join(), /no source file was changed/);
  assert.deepEqual(checkChanges([]), ["the change is empty"]);
  assert.match(checkChanges([...GOOD, { ...change("demo-app/src/blob.bin", "A"), binary: true }]).join(), /binary file/);
});
