import { randomUUID } from "node:crypto";
import { OmegaRuntime, ProviderRegistry, type AgentSpec, type ModelProvider } from "@future-agi/omega-core";
import { createExternalActionCheck, EXTERNAL_ACTION_GUARDRAIL_ID, fileApprovals } from "../guardrails/external-actions.js";

/**
 * Runs one Omega agent on one provider. Each call is a fresh session. Every agent declares the
 * external-action guardrail and has its enforcing check attached, so none of them can act outside
 * the working copy without a granted approval, and none can merge.
 */
export function createAgentRunner(provider: ModelProvider, spec: Omit<AgentSpec, "model">, root: string = process.cwd()): (input: string) => Promise<string> {
  const runtime = new OmegaRuntime({
    providers: new ProviderRegistry().register(provider),
    guardrailChecks: [createExternalActionCheck(fileApprovals(root))]
  });
  const agent: AgentSpec = {
    ...spec,
    model: provider.id,
    guardrails: [
      ...(spec.guardrails ?? []),
      { id: EXTERNAL_ACTION_GUARDRAIL_ID, description: "Require explicit approval before external side effects. Never merge.", severity: "block" }
    ]
  };
  return async (input) => {
    const output = await runtime.run(agent, { input, sessionId: `${spec.id}-${randomUUID()}`, userId: "nightshift", workspaceId: "nightshift" });
    const { content } = output;
    return typeof content === "string" ? content : content.map((part) => (part.type === "text" ? part.text : "")).join("");
  };
}
