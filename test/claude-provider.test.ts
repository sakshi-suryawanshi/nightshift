import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ModelRequest } from "@future-agi/omega-core";
import { CallBudget, ClaudeCliProvider, RateLimitError, type ClaudeRunner } from "../src/model/claude-cli-provider.js";

const request = {
  messages: [
    { role: "system", content: "You are a triager." },
    { role: "user", content: [{ type: "text", text: "what broke?" }] }
  ]
} as unknown as ModelRequest;

const okJson = (result: string) => JSON.stringify({ is_error: false, result, usage: { input_tokens: 2, cache_creation_input_tokens: 100, cache_read_input_tokens: 10, output_tokens: 7 } });
const limited = { code: 1, out: JSON.stringify({ is_error: true, result: "Claude usage limit reached. Resets at 5pm." }), err: "" };

function scripted(replies: Array<{ code: number | null; out: string; err: string }>): { runner: ClaudeRunner; seen: Array<{ args: string[]; input: string }> } {
  const seen: Array<{ args: string[]; input: string }> = [];
  const runner: ClaudeRunner = async (_bin, args, input) => {
    seen.push({ args, input });
    return replies[Math.min(seen.length - 1, replies.length - 1)];
  };
  return { runner, seen };
}

test("returns the text and records usage, sending the prompt on stdin with lean flags", async () => {
  const { runner, seen } = scripted([{ code: 0, out: okJson("the note"), err: "" }]);
  const provider = new ClaudeCliProvider({ runner, model: "haiku" });
  const response = await provider.generate(request);
  assert.equal(response.content, "the note");
  assert.deepEqual(response.usage, { inputTokens: 112, outputTokens: 7, totalTokens: 119 });
  assert.deepEqual(provider.stats, { calls: 1, rateLimited: 0, backoffMs: 0, inputTokens: 112, outputTokens: 7 });
  assert.equal(seen[0].input, "user: what broke?");
  const { args } = seen[0];
  assert.ok(args.includes("--strict-mcp-config") && args.includes("--no-session-persistence") && !args.includes("--bare"));
  assert.equal(args[args.indexOf("--model") + 1], "haiku");
  assert.equal(args[args.indexOf("--system-prompt") + 1], "You are a triager.");
  assert.ok(provider.hardBudget.estimateInputTokens(request) > 0);
});

test("a rate limit backs off exponentially and then succeeds, without throwing", async () => {
  const { runner } = scripted([limited, limited, { code: 0, out: okJson("ok"), err: "" }]);
  const sleeps: number[] = [];
  const provider = new ClaudeCliProvider({ runner, sleep: async (ms) => void sleeps.push(ms) });
  assert.equal((await provider.generate(request)).content, "ok");
  assert.deepEqual(sleeps, [1000, 2000]);
  assert.equal(provider.stats.rateLimited, 2);
  assert.equal(provider.stats.backoffMs, 3000);
});

test("backoff is capped, and running out of attempts throws RateLimitError", async () => {
  const { runner } = scripted([limited]);
  const sleeps: number[] = [];
  const provider = new ClaudeCliProvider({ runner, sleep: async (ms) => void sleeps.push(ms), maxAttempts: 4, baseDelayMs: 1000, maxDelayMs: 2500 });
  await assert.rejects(provider.generate(request), (err: unknown) => err instanceof RateLimitError && err.attempts === 4);
  assert.deepEqual(sleeps, [1000, 2000, 2500]);
});

test("other failures are not retried, and secrets are scrubbed from the message", async () => {
  const secret = `${"ghp"}_${"Z".repeat(36)}`;
  const { runner, seen } = scripted([{ code: 2, out: "", err: `boom token=${secret}` }]);
  const provider = new ClaudeCliProvider({ runner });
  await assert.rejects(provider.generate(request), (err: unknown) => err instanceof Error && !(err instanceof RateLimitError) && !err.message.includes(secret) && /claude failed/.test(err.message));
  assert.equal(seen.length, 1);
});

test("unparseable output and is_error replies are failures", async () => {
  await assert.rejects(new ClaudeCliProvider({ runner: scripted([{ code: 0, out: "not json", err: "" }]).runner }).generate(request), /claude failed/);
  await assert.rejects(new ClaudeCliProvider({ runner: scripted([{ code: 0, out: JSON.stringify({ is_error: true, result: "bad request" }), err: "" }]).runner }).generate(request), /bad request/);
  const quiet = new ClaudeCliProvider({ runner: scripted([{ code: 0, out: JSON.stringify({ is_error: false }), err: "" }]).runner });
  assert.equal((await quiet.generate(request)).content, "");
});

test("the call budget makes callers wait for the rolling hour instead of failing", async () => {
  let clock = 0;
  const sleeps: number[] = [];
  const budget = new CallBudget(2, () => clock, async (ms) => {
    sleeps.push(ms);
    clock += ms;
  });
  assert.equal(await budget.acquire(), 0);
  clock += 10 * 60_000;
  assert.equal(await budget.acquire(), 0);
  assert.equal(budget.usedInLastHour(), 2);
  assert.equal(await budget.acquire(), 50 * 60_000);
  assert.deepEqual(sleeps, [50 * 60_000]);
  const { runner } = scripted([{ code: 0, out: okJson("x"), err: "" }]);
  const provider = new ClaudeCliProvider({ runner, budget });
  await provider.generate(request);
  assert.equal(provider.stats.calls, 1);
});

test("the default runner starts the binary, feeds the prompt on stdin, and killChildren stops it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fake-claude-"));
  try {
    const bin = join(dir, "claude");
    writeFileSync(
      bin,
      [
        "#!/usr/bin/env node",
        "let input = '';",
        "process.stdin.on('data', (d) => (input += d));",
        "process.stdin.on('end', () => {",
        "  if (input.includes('hang')) { setTimeout(() => {}, 60000); return; }",
        "  console.log(JSON.stringify({ is_error: false, result: 'got: ' + input, usage: { input_tokens: 1, output_tokens: 1 } }));",
        "});"
      ].join("\n")
    );
    chmodSync(bin, 0o755);
    const provider = new ClaudeCliProvider({ bin });
    assert.equal((await provider.generate(request)).content, "got: user: what broke?");
    const hanging = provider.generate({ messages: [{ role: "user", content: "hang" }] } as unknown as ModelRequest);
    const outcome = assert.rejects(hanging, /claude failed/);
    await new Promise((resolve) => setTimeout(resolve, 400));
    provider.killChildren();
    await outcome;
    await assert.rejects(new ClaudeCliProvider({ bin: join(dir, "missing") }).generate(request), /ENOENT/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
