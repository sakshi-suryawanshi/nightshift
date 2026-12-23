import { join } from "node:path";
import { FileOmegaDurableTaskJournalStore, runOmegaDurableTaskEpoch, type OmegaDurableTaskJournalStore } from "@future-agi/omega-core";
import { scanLog, type Incident } from "../watcher/watcher.js";
import { loadTailState, saveTailState } from "../watcher/tailer.js";
import type { GitHost } from "./git-host.js";
import { IncidentStore } from "./incident-store.js";
import { acquireLock } from "./lock.js";
import { buildIncidentSteps, STEP_IDS, type PipelineWorkers } from "./pipeline.js";
import { RunLog } from "./run-log.js";

export const TASK_ID = "nightshift-incident";
const SIX_HOURS_MS = 6 * 3_600_000;

export interface SupervisorOptions {
  /** Where the journal, lock, saved offset and incident list live. */
  stateDir: string;
  logPath: string;
  repoRoot: string;
  runLogPath: string;
  workers: PipelineWorkers;
  host: GitHost;
  maxPrsPerNight?: number;
  pollMs?: number;
  /** Do one pass (ingest, then finish every pending incident) and return. */
  once?: boolean;
  shouldStop?: () => boolean;
  sleep?: (ms: number) => Promise<void>;
  /** Wait between retries of a step after a rate limit. */
  rateLimitWaitMs?: number;
  maxRateLimitWaits?: number;
  /** Stops leftover child processes (for example `provider.killChildren`). */
  cleanup?: () => void;
  /** Release the lock and run `cleanup` on SIGINT and SIGTERM, then exit. */
  handleSignals?: boolean;
}

export interface SupervisorSummary {
  ingested: { new: number; duplicate: number; replay: number };
  epochs: Array<{ fingerprint: string; status: string; resumed: boolean; finalState?: string }>;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs the overnight loop. It holds a single-instance lock, saves each new incident before it advances
 * the log offset, runs one durable epoch per incident, and on restart takes over any step the previous
 * process was in the middle of. Finished steps replay from the journal with no new model call.
 */
export async function runSupervisor(options: SupervisorOptions): Promise<SupervisorSummary> {
  const sleep = options.sleep ?? defaultSleep;
  const log = new RunLog(options.runLogPath, { repoRoot: options.repoRoot });
  const lock = await acquireLock(join(options.stateDir, "supervisor.lock"));
  const signalHandlers: Array<[NodeJS.Signals, () => void]> = [];
  if (options.handleSignals) {
    for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
      const handler = (): void => {
        options.cleanup?.();
        lock.releaseSync();
        process.exit(code);
      };
      process.on(signal, handler);
      signalHandlers.push([signal, handler]);
    }
  }
  const summary: SupervisorSummary = { ingested: { new: 0, duplicate: 0, replay: 0 }, epochs: [] };
  try {
    await log.append("supervisor_start", { pid: process.pid, ...(lock.previousPid === undefined ? {} : { tookOverStaleLockFrom: lock.previousPid }) });
    const journal: OmegaDurableTaskJournalStore = new FileOmegaDurableTaskJournalStore(join(options.stateDir, "journal.jsonl"));
    const store = new IncidentStore(join(options.stateDir, "incidents.jsonl"));
    await store.load();
    const tailPath = join(options.stateDir, "tail-state.json");
    const failedThisRun = new Set<string>();

    const ingest = async (): Promise<void> => {
      const scan = await scanLog({ logPath: options.logPath, repoRoot: options.repoRoot, state: await loadTailState(tailPath) });
      for (const incident of scan.incidents) {
        const outcome = await store.register(incident, scan.generation);
        summary.ingested[outcome]++;
        await log.append(`incident_${outcome}`, { fingerprint: incident.fingerprint, errorClass: incident.errorClass, function: incident.function, count: incident.count });
      }
      // The offset moves only now, after every incident above is saved.
      await saveTailState(tailPath, scan.state);
    };

    const isFinished = async (fingerprint: string): Promise<boolean> =>
      (await journal.list({ taskId: TASK_ID, epochId: epochOf(fingerprint), stepId: "report_entry", status: "succeeded" })).length > 0;

    const runIncident = async (incident: Incident): Promise<void> => {
      const epochId = epochOf(incident.fingerprint);
      const records = await journal.list({ taskId: TASK_ID, epochId });
      const interrupted = records.filter((record) => record.status === "started").map((record) => record.stepId);
      const resumed = records.length > 0;
      if (resumed) {
        await log.append("resume", {
          fingerprint: incident.fingerprint,
          interruptedSteps: interrupted,
          finishedSteps: records.filter((record) => record.status === "succeeded").map((record) => record.stepId),
          note: "the previous process stopped; finished steps replay with no new model call"
        });
      }
      const steps = buildIncidentSteps(incident, {
        workers: options.workers,
        host: options.host,
        maxPrsPerNight: options.maxPrsPerNight ?? 6,
        rateLimit: {
          waitMs: options.rateLimitWaitMs ?? 10 * 60_000,
          maxWaits: options.maxRateLimitWaits ?? 100,
          sleep,
          onWait: (waits, waitMs) => log.fire("rate_limit_wait", { fingerprint: incident.fingerprint, waits, waitMs })
        },
        onStep: (event) => log.fire(`step_${event.phase}`, { fingerprint: incident.fingerprint, step: event.stepId, ...(event.status ? { status: event.status } : {}) })
      });
      // The lock proves the process that started these steps is gone, so taking them over is safe.
      const receipt = await runOmegaDurableTaskEpoch({
        taskId: TASK_ID,
        epochId,
        journal,
        steps,
        takeOverStepIds: interrupted,
        claimLeaseMs: SIX_HOURS_MS
      });
      for (const stepReceipt of receipt.steps) {
        if (stepReceipt.replayed) {
          await log.append("step_replayed", { fingerprint: incident.fingerprint, step: stepReceipt.stepId });
        }
      }
      const report = receipt.steps.find((stepReceipt) => stepReceipt.stepId === "report_entry");
      const finalState = reportState(report?.result);
      if (receipt.status === "failed") {
        failedThisRun.add(incident.fingerprint);
      }
      summary.epochs.push({ fingerprint: incident.fingerprint, status: receipt.status, resumed, ...(finalState ? { finalState } : {}) });
      await log.append("epoch_done", { fingerprint: incident.fingerprint, status: receipt.status, resumed, ...(finalState ? { finalState } : {}), summary: receipt.summary });
    };

    for (;;) {
      await ingest();
      for (const incident of store.list()) {
        if (failedThisRun.has(incident.fingerprint) || (await isFinished(incident.fingerprint))) {
          continue;
        }
        await runIncident(incident);
      }
      if (options.once || options.shouldStop?.()) {
        break;
      }
      await sleep(options.pollMs ?? 30_000);
    }
    await log.append("supervisor_stop", { pid: process.pid, steps: STEP_IDS.length });
    return summary;
  } finally {
    for (const [signal, handler] of signalHandlers) {
      process.off(signal, handler);
    }
    options.cleanup?.();
    await lock.release();
  }
}

export function epochOf(fingerprint: string): string {
  return `incident-${fingerprint}`;
}

function reportState(result: unknown): string | undefined {
  if (typeof result !== "object" || result === null) {
    return undefined;
  }
  const data = (result as { data?: { finalState?: unknown } }).data;
  return typeof data?.finalState === "string" ? data.finalState : undefined;
}
