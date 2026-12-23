import type { ModelProvider } from "@future-agi/omega-core";
import type { PipelineWorkers } from "../durable/pipeline.js";
import type { GitHost } from "../durable/git-host.js";
import { branchFor, type createFixer } from "./fixer.js";
import { createAgentRunner } from "./omega-agent.js";
import { createTriager, TRIAGER_INSTRUCTIONS } from "./triager.js";
import { createVerifier, type VerifierOptions } from "./verifier.js";

export interface WorkersConfig {
  /** The model the Triager agent runs on. */
  provider: ModelProvider;
  fixer: ReturnType<typeof createFixer>;
  host: GitHost;
  repoRoot: string;
  sonar: Omit<VerifierOptions, "retry">;
}

/** The three workers the durable pipeline calls: an Omega agent, Tirion, and the SonarQube gate reader. */
export function createWorkers(config: WorkersConfig): PipelineWorkers {
  const ask = createAgentRunner(config.provider, { id: "triager", name: "Triager", instructions: TRIAGER_INSTRUCTIONS });
  return {
    triage: createTriager({ ask, repoRoot: config.repoRoot }),
    fix: config.fixer.fix,
    sonarGate: createVerifier({
      ...config.sonar,
      // One repair: Tirion addresses the failed conditions, then the branch is pushed so the PR is analysed again.
      retry: async (incident, failed) => {
        const amended = await config.fixer.amend(incident, failed);
        if (amended.status !== "ok") {
          return false;
        }
        await config.host.pushBranch?.(branchFor(incident.fingerprint));
        return true;
      }
    })
  };
}
