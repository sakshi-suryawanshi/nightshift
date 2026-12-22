import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { findForbiddenScope } from "../src/guards/omega-scope.js";

const FORBIDDEN_IMPORT = `import { x } from "${"@omega"}/core";\n`;

function withTree(files: Record<string, string>, check: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), "omega-scope-"));
  try {
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(join(root, name, ".."), { recursive: true });
      writeFileSync(join(root, name), content);
    }
    check(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("flags a planted import of the forbidden scope", () => {
  withTree({ "src/a.ts": `const ok = 1;\n${FORBIDDEN_IMPORT}` }, (root) => {
    const findings = findForbiddenScope(root);
    assert.equal(findings.length, 1);
    assert.deepEqual([findings[0].file, findings[0].line], [join("src", "a.ts"), 2]);
  });
});

test("flags a dependency in package.json and an entry in a lockfile", () => {
  withTree(
    {
      "package.json": `{"dependencies":{"${"@omega"}/core":"1"}}`,
      "package-lock.json": `{"packages":{"node_modules/${"@omega"}/core":{}}}`
    },
    (root) => assert.equal(findForbiddenScope(root).length, 2)
  );
});

test("accepts the allowed future-agi scope, and ignores node_modules and prose", () => {
  withTree(
    {
      "src/a.ts": 'import { tool } from "@future-agi/omega-core";\n// never use the omega scope\n',
      "node_modules/dep/index.js": FORBIDDEN_IMPORT,
      "notes.md": FORBIDDEN_IMPORT
    },
    (root) => assert.deepEqual(findForbiddenScope(root), [])
  );
});

test("the real repository is clean", () => {
  assert.deepEqual(findForbiddenScope(process.cwd()), []);
});
