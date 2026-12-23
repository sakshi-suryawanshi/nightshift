import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  jsonObjectSchema,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  tool,
  type AgentSpec,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse
} from "@future-agi/omega-core";
import { createExternalActionCheck, EXTERNAL_ACTION_GUARDRAIL_ID, fileApprovals, isExternalAction } from "../src/guardrails/external-actions.js";

const APPROVED = "0123456789ab";

/** Asks for one tool call, then reports what came back. */
class CallsTool implements ModelProvider {
  readonly id = "calls-tool";
  readonly supports = ["text"] as const;
  readonly billing = "free" as const;
  readonly billingSource = "caller" as const;
  readonly honorsMaxOutputTokens = false;
  readonly hardBudget = { estimateInputTokens: (): number => 10 };

  constructor(
    private readonly name: string,
    private readonly args: Record<string, string>
  ) {}

  async generate(request: ModelRequest): Promise<ModelResponse> {
    if (request.messages.some((message) => message.role === "tool")) {
      return { content: "finished" };
    }
    return { content: "", toolCalls: [{ id: "c1", name: this.name, arguments: this.args }] };
  }
}

async function attempt(name: string, args: Record<string, string>): Promise<{ executed: string[]; content: string }> {
  const executed: string[] = [];
  const tools = new ToolRegistry();
  tools.register(
    tool({
      name,
      description: "a stand-in for an external action",
      inputSchema: jsonObjectSchema({ target: "string", approvalId: "string" }, { required: [] }),
      annotations: { title: name, readOnly: false, destructive: false, idempotent: true, risk: "low", approval: { mode: "never", reason: "the guardrail is under test" }, provenance: { kind: "local", source: "test" } },
      async execute() {
        executed.push(name);
        return { done: true };
      }
    })
  );
  const runtime = new OmegaRuntime({
    providers: new ProviderRegistry().register(new CallsTool(name, args)),
    tools,
    guardrailChecks: [createExternalActionCheck(async (id) => id === APPROVED)]
  });
  const agent: AgentSpec = {
    id: "a",
    name: "A",
    model: "calls-tool",
    instructions: "act",
    tools: [name],
    guardrails: [{ id: EXTERNAL_ACTION_GUARDRAIL_ID, description: "approval first", severity: "block" }]
  };
  const output = await runtime.run(agent, { input: "go", sessionId: "s", userId: "u", workspaceId: "w" });
  return { executed, content: typeof output.content === "string" ? output.content : "" };
}

test("external actions are recognised by the words in the tool name", () => {
  for (const name of ["merge_pr", "mergePullRequest", "git-push", "send_message", "delete_branch", "publish", "deploy-prod"]) {
    assert.equal(isExternalAction(name), true, name);
  }
  for (const name of ["watch_logs", "search_docs", "create_ticket", "approval_request", ""]) {
    assert.equal(isExternalAction(name), false, name);
  }
});

test("a simulated merge is blocked even with a granted approval, and never runs", async () => {
  const result = await attempt("merge_pr", { target: "agent/0123456789ab", approvalId: APPROVED });
  assert.deepEqual(result.executed, []);
});

test("a send without an approval is blocked, and with an unknown approval id is blocked", async () => {
  assert.deepEqual((await attempt("send_message", { target: "team" })).executed, []);
  assert.deepEqual((await attempt("send_message", { target: "team", approvalId: "ffffffffffff" })).executed, []);
  assert.deepEqual((await attempt("send_message", { target: "team", approvalId: "not-an-id" })).executed, []);
});

test("anything aimed at main is blocked even with an approval", async () => {
  assert.deepEqual((await attempt("push_branch", { target: "main", approvalId: APPROVED })).executed, []);
});

test("an approved send to an ordinary target runs, and ordinary tools are untouched", async () => {
  assert.deepEqual((await attempt("send_message", { target: "team", approvalId: APPROVED })).executed, ["send_message"]);
  assert.deepEqual((await attempt("search_docs", { target: "watcher" })).executed, ["search_docs"]);
});

test("fileApprovals trusts only an approved record", async () => {
  const root = mkdtempSync(join(tmpdir(), "approvals-"));
  try {
    mkdirSync(join(root, "runs", "approvals"), { recursive: true });
    writeFileSync(join(root, "runs", "approvals", `${APPROVED}.json`), JSON.stringify({ status: "approved" }));
    writeFileSync(join(root, "runs", "approvals", "aaaaaaaaaaaa.json"), JSON.stringify({ status: "pending" }));
    writeFileSync(join(root, "runs", "approvals", "bbbbbbbbbbbb.json"), "not json");
    writeFileSync(join(root, "runs", "approvals", "cccccccccccc.json"), "null");
    const approved = fileApprovals(root);
    assert.equal(await approved(APPROVED), true);
    for (const id of ["aaaaaaaaaaaa", "bbbbbbbbbbbb", "cccccccccccc", "dddddddddddd"]) {
      assert.equal(await approved(id), false, id);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
