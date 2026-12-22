import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createNightshiftTools, draftTicket, queueApproval, searchDocs, stableId } from "../tools.js";

function withRoot(check: (root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "nightshift-tools-"));
  return check(root).finally(() => rmSync(root, { recursive: true, force: true }));
}

test("stableId is deterministic and depends on every part", () => {
  assert.equal(stableId("a", "b"), stableId("a", "b"));
  assert.notEqual(stableId("a", "b"), stableId("ab", ""));
  assert.equal(stableId("a").length, 12);
});

test("queueApproval writes a pending record once and reuses it on repeat", () =>
  withRoot(async (root) => {
    const input = { action: "open pull request", subject: "agent/abc123", evidence: "test fails then passes" };
    const first = await queueApproval(root, input, () => new Date("2026-12-23T01:00:00.000Z"));
    await queueApproval(root, input, () => new Date("2026-12-23T05:00:00.000Z"));
    const files = readdirSync(join(root, "runs", "approvals"));
    assert.deepEqual(files, [`${first.id}.json`]);
    const saved = JSON.parse(readFileSync(join(root, "runs", "approvals", files[0]), "utf8")) as { status: string; createdAt: string };
    assert.equal(saved.status, "pending");
    assert.equal(saved.createdAt, "2026-12-23T01:00:00.000Z");
  }));

test("queueApproval rejects missing fields and surfaces non-EEXIST errors", () =>
  withRoot(async (root) => {
    await assert.rejects(queueApproval(root, { subject: "x" }), /action must be a non-empty string/);
    await assert.rejects(queueApproval(root, { action: "   ", subject: "x" }), /action must be a non-empty string/);
    writeFileSync(join(root, "runs"), "not a directory");
    await assert.rejects(queueApproval(root, { action: "a", subject: "b" }));
  }));

test("searchDocs finds lines in README and docs, case-insensitively, and tolerates no docs dir", () =>
  withRoot(async (root) => {
    assert.deepEqual(await searchDocs(root, "anything"), []);
    writeFileSync(join(root, "README.md"), "# Title\nThe Watcher reads logs\n");
    mkdirSync(join(root, "docs"));
    writeFileSync(join(root, "docs", "A.md"), "nothing\nwatcher again\n");
    writeFileSync(join(root, "docs", "skip.txt"), "watcher hidden\n");
    const hits = await searchDocs(root, "WATCHER");
    assert.deepEqual(hits.map((hit) => [hit.file, hit.line]), [["README.md", 2], ["docs/A.md", 2]]);
  }));

test("searchDocs caps the number of hits", () =>
  withRoot(async (root) => {
    writeFileSync(join(root, "README.md"), "hit\n".repeat(50));
    assert.equal((await searchDocs(root, "hit")).length, 20);
  }));

test("draftTicket writes a markdown file and is stable per content", () =>
  withRoot(async (root) => {
    const first = await draftTicket(root, { title: "TypeError in getUserProfile", body: "3 occurrences" });
    const again = await draftTicket(root, { title: "TypeError in getUserProfile", body: "3 occurrences" });
    assert.equal(first.id, again.id);
    assert.equal(readFileSync(join(root, first.path), "utf8"), "# TypeError in getUserProfile\n\n3 occurrences\n");
    await assert.rejects(draftTicket(root, { body: "no title" }), /title must be a non-empty string/);
  }));

test("the Omega tools execute against a root and keep their approval policy", () =>
  withRoot(async (root) => {
    const tools = createNightshiftTools(root);
    assert.deepEqual(tools.map((t) => t.name), ["approval_request", "search_docs", "create_ticket"]);
    const byName = new Map(tools.map((t) => [t.name, t]));
    assert.equal(byName.get("approval_request")?.annotations?.approval?.mode, "always");
    const context = {} as Parameters<NonNullable<(typeof tools)[number]["execute"]>>[1];
    const approval = await byName.get("approval_request")!.execute({ action: "merge", subject: "pr 1" }, context);
    assert.equal((approval as { status: string }).status, "pending");
    writeFileSync(join(root, "README.md"), "needle here\n");
    const found = await byName.get("search_docs")!.execute({ query: "needle" }, context);
    assert.equal((found as { count: number }).count, 1);
    const ticket = await byName.get("create_ticket")!.execute({ title: "t" }, context);
    assert.match((ticket as { path: string }).path, /^runs\/tickets\/[0-9a-f]{12}\.md$/);
  }));
