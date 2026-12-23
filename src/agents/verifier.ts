import type { JsonObject } from "@future-agi/omega-core";
import type { PipelineWorkers, StepOutcome } from "../durable/pipeline.js";
import { scrub } from "../watcher/scrub.js";
import type { GateFailure } from "./fixer.js";

export interface GateStatus {
  status: "OK" | "ERROR" | "WARN" | "NONE";
  failed: GateFailure[];
}

export type FetchJson = (url: string) => Promise<unknown>;

/** Reads the body of SonarQube's `api/qualitygates/project_status`. */
export function parseGate(json: unknown): GateStatus {
  const project = typeof json === "object" && json !== null ? (json as { projectStatus?: { status?: unknown; conditions?: unknown } }).projectStatus : undefined;
  const raw = project?.status;
  const status = raw === "OK" || raw === "ERROR" || raw === "WARN" ? raw : "NONE";
  const failed: GateFailure[] = [];
  if (Array.isArray(project?.conditions)) {
    for (const condition of project.conditions as Array<Record<string, unknown>>) {
      if (condition.status === "ERROR" && typeof condition.metricKey === "string") {
        failed.push({
          metricKey: condition.metricKey,
          ...(typeof condition.actualValue === "string" ? { actualValue: condition.actualValue } : {}),
          ...(typeof condition.errorThreshold === "string" ? { errorThreshold: condition.errorThreshold } : {})
        });
      }
    }
  }
  return { status, failed };
}

export interface VerifierOptions {
  projectKey: string;
  baseUrl?: string;
  fetchJson: FetchJson;
  sleep: (ms: number) => Promise<void>;
  now?: () => number;
  pollMs?: number;
  timeoutMs?: number;
  /**
   * Called once when the gate fails: asks the fixer to address the failed conditions and push. Returns true
   * when a new commit was pushed, so the verifier waits for the new analysis.
   */
  retry?: (incident: Parameters<PipelineWorkers["sonarGate"]>[0], failed: GateFailure[]) => Promise<boolean>;
}

function failuresJson(failed: readonly GateFailure[]): JsonObject[] {
  return failed.map((failure) => ({ ...failure }));
}

/**
 * The `sonar_gate` step. It polls the quality gate of the pull request, gives the fixer one chance to repair
 * a failed gate, and reports PASSED or FAILED. If SonarQube does not answer in time it is needs_human.
 */
export function createVerifier(options: VerifierOptions): PipelineWorkers["sonarGate"] {
  const base = options.baseUrl ?? "https://sonarcloud.io";
  const now = options.now ?? Date.now;
  const pollMs = options.pollMs ?? 15_000;
  const timeoutMs = options.timeoutMs ?? 15 * 60_000;
  const project = encodeURIComponent(options.projectKey);

  const analysisDate = async (pr: number): Promise<string | undefined> => {
    const json = await options.fetchJson(`${base}/api/project_pull_requests/list?project=${project}`);
    const list = typeof json === "object" && json !== null ? (json as { pullRequests?: unknown }).pullRequests : undefined;
    const found = Array.isArray(list) ? (list as Array<{ key?: unknown; analysisDate?: unknown }>).find((item) => String(item.key) === String(pr)) : undefined;
    return typeof found?.analysisDate === "string" ? found.analysisDate : undefined;
  };

  /** Polls until `ready` accepts the state, or the deadline passes. */
  async function poll(pr: number, previousAnalysis: string | undefined): Promise<GateStatus | undefined> {
    const deadline = now() + timeoutMs;
    for (;;) {
      try {
        const current = previousAnalysis === undefined ? "fresh" : await analysisDate(pr);
        if (previousAnalysis === undefined || (current !== undefined && current !== previousAnalysis)) {
          const gate = parseGate(await options.fetchJson(`${base}/api/qualitygates/project_status?projectKey=${project}&pullRequest=${encodeURIComponent(String(pr))}`));
          if (gate.status !== "NONE") {
            return gate;
          }
        }
      } catch {
        // The pull request is not analysed yet, or the service is briefly unavailable. Poll again.
      }
      if (now() >= deadline) {
        return undefined;
      }
      await options.sleep(pollMs);
    }
  }

  return async (incident, pr): Promise<StepOutcome> => {
    let gate = await poll(pr.number, undefined);
    if (!gate) {
      return { status: "needs_human", reason: "SonarQube did not report a quality gate for the pull request in time" };
    }
    let retried = false;
    if (gate.status === "ERROR" && options.retry) {
      retried = true;
      const before = await analysisDate(pr.number).catch(() => undefined);
      let pushed = false;
      try {
        pushed = await options.retry(incident, gate.failed);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { status: "needs_human", reason: `the repair attempt failed: ${scrub(message).slice(0, 160)}` };
      }
      if (pushed) {
        const again = await poll(pr.number, before ?? "");
        if (!again) {
          return { status: "needs_human", reason: "SonarQube did not analyse the repaired pull request in time" };
        }
        gate = again;
      }
    }
    const verdict = gate.status === "ERROR" ? "FAILED" : "PASSED";
    return { status: "ok", data: { gate: verdict, retried, failedConditions: failuresJson(gate.failed) } };
  };
}
