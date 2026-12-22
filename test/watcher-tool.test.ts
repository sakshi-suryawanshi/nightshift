import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  type AgentSpec,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse
} from "@future-agi/omega-core";
import { saveTailState } from "../src/watcher/tailer.js";
import { createWatcherTool } from "../src/watcher/tool.js";

function fixture(): { repo: string; log: string; cleanup: () => void } {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "watcher-tool-")));
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src", "a.ts"), "line\n".repeat(50));
  const entry = (fn: string) =>
    JSON.stringify({
      ts: "2026-12-23T01:00:00.000Z",
      level: "error",
      route: "GET /x",
      errorClass: "TypeError",
      message: "boom",
      stack: `TypeError: boom\n    at ${fn} (${join(repo, "src", "a.ts")}:7:3)`
    });
  const log = join(repo, "app.log");
  writeFileSync(log, `${entry("alpha")}\n${entry("alpha")}\n${entry("beta")}\n`);
  return { repo, log, cleanup: () => rmSync(repo, { recursive: true, force: true }) };
}

/** A model that asks for the watcher tool once, then reports what the tool returned. */
class ScriptedProvider implements ModelProvider {
  readonly id = "scripted";
  readonly supports = ["text"] as const;
  readonly billing = "free" as const;
  readonly billingSource = "caller" as const;
  readonly honorsMaxOutputTokens = false;
  readonly hardBudget = { estimateInputTokens: () => 100 };
  toolOutputs: string[] = [];

  async generate(request: ModelRequest): Promise<ModelResponse> {
    const toolMessages = request.messages.filter((message) => message.role === "tool");
    if (toolMessages.length === 0) {
      return { content: "", toolCalls: [{ id: "call-1", name: "watch_logs", arguments: {} }] };
    }
    this.toolOutputs = toolMessages.map((message) => (typeof message.content === "string" ? message.content : JSON.stringify(message.content)));
    return { content: "done" };
  }
}

async function runAgent(tool: ReturnType<typeof createWatcherTool>) {
  const provider = new ScriptedProvider();
  const tools = new ToolRegistry();
  tools.register(tool);
  const runtime = new OmegaRuntime({ providers: new ProviderRegistry().register(provider), tools });
  const agent: AgentSpec = { id: "watcher", name: "Watcher", model: "scripted", instructions: "Call watch_logs and report.", tools: ["watch_logs"] };
  const output = await runtime.run(agent, { input: "scan", sessionId: "s", userId: "u", workspaceId: "w" });
  return { output, provider };
}

test("an Omega agent run calls the watcher tool and receives the incidents", async () => {
  const { repo, log, cleanup } = fixture();
  try {
    const { output, provider } = await runAgent(createWatcherTool({ repoRoot: repo, logPath: log }));
    assert.equal(output.content, "done");
    assert.equal(provider.toolOutputs.length, 1);
    const payload = JSON.parse(provider.toolOutputs[0]) as { incidentCount: number; incidents: Array<{ function: string; count: number }> };
    assert.equal(payload.incidentCount, 2);
    assert.deepEqual(payload.incidents.map((incident) => [incident.function, incident.count]).sort(), [["alpha", 2], ["beta", 1]]);
    assert.equal(output.toolResults.length, 1);
  } finally {
    cleanup();
  }
});

test("the tool honours maxIncidents and a saved offset, and never writes the offset", async () => {
  const { repo, log, cleanup } = fixture();
  try {
    const statePath = join(repo, "state.json");
    const tool = createWatcherTool({ repoRoot: repo, logPath: log, statePath });
    const context = {} as Parameters<typeof tool.execute>[1];
    const limited = (await tool.execute({ maxIncidents: 1 }, context)) as { incidentCount: number; incidents: unknown[] };
    assert.equal(limited.incidentCount, 2);
    assert.equal(limited.incidents.length, 1);
    const ignoredInput = (await tool.execute({ maxIncidents: -3 }, context)) as { incidents: unknown[] };
    assert.equal(ignoredInput.incidents.length, 2);
    await saveTailState(statePath, (await tool.execute({}, context) as { nextState: never }).nextState);
    const resumed = (await tool.execute({}, context)) as { incidentCount: number };
    assert.equal(resumed.incidentCount, 0);
  } finally {
    cleanup();
  }
});

test("the tool is read-only and needs no approval", () => {
  const tool = createWatcherTool({ repoRoot: "/r", logPath: "/r/app.log" });
  assert.equal(tool.annotations?.readOnly, true);
  assert.equal(tool.annotations?.approval?.mode, "never");
});
