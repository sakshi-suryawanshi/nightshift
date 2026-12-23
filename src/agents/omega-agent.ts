import { randomUUID } from "node:crypto";
import { OmegaRuntime, ProviderRegistry, type AgentSpec, type ModelProvider } from "@future-agi/omega-core";

/** Runs one Omega agent on one provider. Each call is a fresh session. */
export function createAgentRunner(provider: ModelProvider, spec: Omit<AgentSpec, "model">): (input: string) => Promise<string> {
  const runtime = new OmegaRuntime({ providers: new ProviderRegistry().register(provider) });
  const agent: AgentSpec = { ...spec, model: provider.id };
  return async (input) => {
    const output = await runtime.run(agent, { input, sessionId: `${spec.id}-${randomUUID()}`, userId: "nightshift", workspaceId: "nightshift" });
    const { content } = output;
    return typeof content === "string" ? content : content.map((part) => (part.type === "text" ? part.text : "")).join("");
  };
}
