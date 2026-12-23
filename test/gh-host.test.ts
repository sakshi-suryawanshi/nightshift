import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanEnv, spawnExec, type Exec } from "../src/agents/exec.js";
import { assertAgentBranch, GhHost } from "../src/agents/gh-host.js";
import { createTirionRunner } from "../src/agents/tirion-runner.js";

interface Call {
  command: string;
  args: string[];
}

function fakeExec(respond: (call: Call) => { code?: number; out?: string; err?: string }): { exec: Exec; calls: Call[] } {
  const calls: Call[] = [];
  const exec: Exec = async (command, args) => {
    const call = { command, args };
    calls.push(call);
    const reply = respond(call);
    return { code: reply.code ?? 0, out: reply.out ?? "", err: reply.err ?? "" };
  };
  return { exec, calls };
}

const LISTED = JSON.stringify([{ number: 12, url: "https://github.test/pull/12", headRefName: "agent/aaaaaaaaaaaa", isDraft: true, createdAt: "2026-12-23T04:00:00Z" }]);
const host = (exec: Exec) => new GhHost(exec, { repoRoot: "/repo", since: "2026-12-23T00:00:00Z" });

test("only agent/<fingerprint> branches pass the guard, and main never does", () => {
  assertAgentBranch("agent/0123456789ab");
  for (const branch of ["main", "master", "agent/main", "agent/ABCDEF123456", "agent/0123456789ab/../main", "feature/x", "", "agent/0123456789a"]) {
    assert.throws(() => assertAgentBranch(branch), /refusing to touch branch/, branch);
  }
});

test("opening a PR pushes the agent branch and creates a draft, and never merges", async () => {
  let listed = false;
  const { exec, calls } = fakeExec((call) => {
    if (call.command === "gh" && call.args[1] === "create") {
      listed = true;
      return { out: "https://github.test/pull/12\n" };
    }
    return call.command === "gh" && call.args[1] === "list" ? { out: listed ? LISTED : "[]" } : {};
  });
  const pr = await host(exec).openDraftPr({ fingerprint: "aaaaaaaaaaaa", branch: "agent/aaaaaaaaaaaa", title: "Fix TypeError in getId", body: "token=ghp_notarealtokenvalue000000000000000000" });
  assert.deepEqual(pr, { number: 12, url: "https://github.test/pull/12", branch: "agent/aaaaaaaaaaaa", draft: true });
  const push = calls.find((call) => call.command === "git" && call.args[0] === "push");
  assert.deepEqual(push?.args, ["push", "--force-with-lease=refs/heads/agent/aaaaaaaaaaaa:", "origin", "refs/heads/agent/aaaaaaaaaaaa:refs/heads/agent/aaaaaaaaaaaa"]);
  const create = calls.find((call) => call.args[1] === "create");
  assert.ok(create);
  assert.ok(create.args.includes("--draft"));
  assert.equal(create.args[create.args.indexOf("--head") + 1], "agent/aaaaaaaaaaaa");
  assert.equal(create.args[create.args.indexOf("--base") + 1], "main");
  assert.ok(!create.args.join(" ").includes("ghp_notarealtoken"), "secrets are scrubbed from the body");
  assert.ok(calls.every((call) => !call.args.includes("merge") && !call.args.some((arg) => /^(--force|-f|--delete)$/.test(arg))), "no merge, no force push, no delete");
  assert.ok(calls.every((call) => call.command === "git" || call.command === "gh"));
});

test("an existing PR is reused and nothing is pushed or created", async () => {
  const { exec, calls } = fakeExec(() => ({ out: LISTED }));
  const pr = await host(exec).openDraftPr({ fingerprint: "aaaaaaaaaaaa", branch: "agent/aaaaaaaaaaaa", title: "t", body: "b" });
  assert.equal(pr.number, 12);
  assert.ok(calls.every((call) => call.command === "gh" && call.args[1] === "list"));
  const lookup = calls[0].args;
  assert.equal(lookup[lookup.indexOf("--state") + 1], "open", "a closed PR from an earlier night is never reused");
});

test("the host refuses any branch outside agent/<fingerprint>", async () => {
  const { exec, calls } = fakeExec(() => ({}));
  await assert.rejects(host(exec).openDraftPr({ fingerprint: "aaaaaaaaaaaa", branch: "main", title: "t", body: "b" }), /refusing/);
  await assert.rejects(host(exec).pushBranch("main"), /refusing/);
  await assert.rejects(host(exec).findPr("not-a-fingerprint"), /refusing/);
  assert.equal(calls.length, 0);
});

test("only agent PRs created tonight count toward the nightly cap", async () => {
  const mixed = JSON.stringify([
    { number: 1, url: "u", headRefName: "agent/aaaaaaaaaaaa", isDraft: true, createdAt: "2026-12-23T04:00:00Z" },
    { number: 2, url: "u", headRefName: "agent/bbbbbbbbbbbb", isDraft: true, createdAt: "2026-12-22T04:00:00Z" },
    { number: 3, url: "u", headRefName: "feature/human", isDraft: false, createdAt: "2026-12-23T05:00:00Z" }
  ]);
  assert.equal(await host(fakeExec(() => ({ out: mixed })).exec).countPrs(), 1);
  assert.equal(await host(fakeExec(() => ({ out: "not json" })).exec).countPrs(), 0);
  assert.equal(await host(fakeExec(() => ({ out: "{}" })).exec).countPrs(), 0);
});

test("a failing gh or git command surfaces a scrubbed error", async () => {
  const { exec } = fakeExec((call) => (call.args[0] === "push" ? { code: 1, err: "HTTP 401 token=ghp_abcdefghijklmnopqrstuvwxyz0123456789" } : {}));
  await assert.rejects(host(exec).pushBranch("agent/aaaaaaaaaaaa"), (err: unknown) => err instanceof Error && /git push failed/.test(err.message) && !err.message.includes("ghp_abcdef"));
});

test("the push leases against the branch the remote holds now, so a stale local tracking ref cannot reject it", async () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";
  const { exec, calls } = fakeExec((call) => (call.args[0] === "ls-remote" ? { out: `${sha}\trefs/heads/agent/aaaaaaaaaaaa\n` } : {}));
  await host(exec).pushBranch("agent/aaaaaaaaaaaa");
  assert.deepEqual(calls[0].args, ["ls-remote", "--heads", "origin", "refs/heads/agent/aaaaaaaaaaaa"]);
  assert.equal(calls[1].args[1], `--force-with-lease=refs/heads/agent/aaaaaaaaaaaa:${sha}`);
  const failing = fakeExec((call) => (call.args[0] === "ls-remote" ? { code: 128, err: "network down" } : {}));
  await assert.rejects(host(failing.exec).pushBranch("agent/aaaaaaaaaaaa"), /git ls-remote failed/);
  assert.ok(failing.calls.every((call) => call.args[0] !== "push"), "nothing is pushed when the remote cannot be read");
});

test("a PR that is created but cannot be found is an error", async () => {
  const { exec } = fakeExec((call) => (call.args[1] === "list" ? { out: "[]" } : {}));
  await assert.rejects(host(exec).openDraftPr({ fingerprint: "aaaaaaaaaaaa", branch: "agent/aaaaaaaaaaaa", title: "t", body: "b" }), /could not be found/);
});

test("cleanEnv keeps a short allowlist and drops every token", () => {
  const env = cleanEnv({ PATH: "/bin", HOME: "/h", GH_TOKEN: "x", GITHUB_TOKEN: "x", SONAR_TOKEN: "x", ANTHROPIC_API_KEY: "x", AWS_SECRET_ACCESS_KEY: "x" });
  assert.deepEqual(env, { PATH: "/bin", HOME: "/h" });
});

test("spawnExec runs a program, captures output, and kills it on timeout", async () => {
  const ok = await spawnExec(process.execPath, ["-e", "console.log('hi'); console.error('err')"], { cwd: process.cwd() });
  assert.deepEqual([ok.code, ok.out.trim(), ok.err.trim()], [0, "hi", "err"]);
  const slow = await spawnExec(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { cwd: process.cwd(), timeoutMs: 200 });
  assert.equal(slow.code, null);
  assert.match(slow.err, /timed out/);
  await assert.rejects(spawnExec("no-such-program-xyz", [], { cwd: process.cwd() }), /ENOENT/);
});

test("the Tirion runner runs headless with prompts off and a clean environment, and reads the result", async () => {
  const seen: Array<{ args: string[]; env: Record<string, string> | undefined }> = [];
  const exec: Exec = async (_command, args, options) => {
    seen.push({ args, env: options.env });
    return { code: 0, out: JSON.stringify({ outcome: { status: "completed" }, exit_code: 0, final_text: "all done" }), err: "" };
  };
  process.env.NIGHTSHIFT_TEST_TOKEN = "secret";
  try {
    const result = await createTirionRunner(exec, { model: "claude-haiku-5-5" })("do the thing", "/work");
    assert.deepEqual(result, { ok: true, summary: "all done" });
  } finally {
    delete process.env.NIGHTSHIFT_TEST_TOKEN;
  }
  const { args, env } = seen[0];
  assert.equal(args[args.indexOf("--prompt-permission-mode") + 1], "fail-on-ask");
  assert.ok(args.includes("--no-subagents") && args.includes("--no-memory-auto-save"));
  assert.equal(args[args.indexOf("--build-base-model") + 1], "claude-haiku-5-5");
  assert.ok(env && !("NIGHTSHIFT_TEST_TOKEN" in env));
  const failing: Exec = async () => ({ code: 0, out: JSON.stringify({ outcome: { status: "failed" }, exit_code: 1 }), err: "" });
  assert.equal((await createTirionRunner(failing)("p", "/w")).ok, false);
  const garbage: Exec = async () => ({ code: 0, out: "not json", err: "" });
  assert.deepEqual(await createTirionRunner(garbage)("p", "/w"), { ok: false, summary: "" });
  const crashed: Exec = async () => ({ code: 1, out: JSON.stringify({ outcome: { status: "completed" }, exit_code: 0 }), err: "" });
  assert.equal((await createTirionRunner(crashed)("p", "/w")).ok, false);
});
