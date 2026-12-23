import { readFile } from "node:fs/promises";
import { processIsAlive } from "../durable/lock.js";
import type { IncidentEntry, ReportFacts } from "../report/report.js";

export interface SupervisorInfo {
  pid: number;
  startedAt: string;
  alive: boolean;
}

type Event = Record<string, unknown>;

/** Reads the supervisor lock without changing it. Returns undefined when nobody holds one. */
export async function readSupervisor(lockPath: string, isAlive: (pid: number) => boolean = processIsAlive): Promise<SupervisorInfo | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(lockPath, "utf8"));
    if (typeof parsed !== "object" || parsed === null) {
      return undefined;
    }
    const { pid, startedAt } = parsed as { pid?: unknown; startedAt?: unknown };
    return typeof pid === "number" && typeof startedAt === "string" ? { pid, startedAt, alive: isAlive(pid) } : undefined;
  } catch {
    return undefined;
  }
}

export function formatDuration(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours}h ${String(minutes % 60).padStart(2, "0")}m` : `${minutes}m`;
}

const TAG: Record<IncidentEntry["state"], string> = {
  pr_opened_gate_passed: "PR + GATE PASSED",
  pr_opened_gate_failed: "PR + GATE FAILED",
  needs_human: "NEEDS A PERSON",
  in_progress: "WORKING"
};

function supervisorLine(supervisor: SupervisorInfo | undefined, now: Date): string {
  if (!supervisor) {
    return "not running (finished, or never started)";
  }
  if (!supervisor.alive) {
    return `STOPPED: a stale lock from pid ${supervisor.pid} is left. The next start resumes from the last saved step.`;
  }
  return `running, pid ${supervisor.pid}, up ${formatDuration(now.getTime() - Date.parse(supervisor.startedAt))}`;
}

function eventLine(event: Event): string {
  const ts = typeof event.ts === "string" ? event.ts.slice(11, 19) : "--:--:--";
  const parts = [ts, String(event.event)];
  for (const key of ["fingerprint", "step", "status", "finalState"]) {
    const value = event[key];
    if (typeof value === "string") {
      parts.push(key === "fingerprint" ? value.slice(0, 6) : value);
    }
  }
  return `  ${parts.join(" ")}`;
}

/** A plain-text dashboard of the night, built only from saved state. Nothing in it is written by a model. */
export function renderStatus(input: { now: Date; supervisor?: SupervisorInfo; facts: ReportFacts; events: readonly Event[]; recent?: number }): string {
  const { facts, now } = input;
  const { totals } = facts;
  const lines = [
    `NIGHTSHIFT STATUS  ${now.toISOString()}`,
    `supervisor:  ${supervisorLine(input.supervisor, now)}`,
    facts.window.start && facts.window.end ? `run log:     ${facts.window.start} to ${facts.window.end} (${facts.window.hours} hours, ${input.events.length} events)` : "run log:     empty",
    `incidents:   ${totals.incidents} found from ${totals.errors} logged errors`,
    `  draft PR, SonarQube gate passed: ${totals.passed}`,
    `  draft PR, SonarQube gate failed: ${totals.gateFailed}`,
    `  needs a person:                  ${totals.needsHuman}`,
    `  not finished:                    ${totals.inProgress}`,
    `resilience:  ${totals.resumes} resume(s), ${totals.replayedSteps} step(s) replayed from the journal, ${totals.rateLimitWaits} rate-limit wait(s), ${totals.supervisorStarts} supervisor start(s)`,
    "nothing is merged automatically: every PR is a draft for a person"
  ];
  if (facts.incidents.length > 0) {
    lines.push("", "per incident:");
    for (const incident of facts.incidents) {
      lines.push(`  [${TAG[incident.state]}] ${incident.errorClass} in ${incident.function} x${incident.count}${incident.pr ? `, PR #${incident.pr.number}` : ""}${incident.resumed ? ", resumed after a stop" : ""}`);
    }
  }
  const recent = input.events.slice(-(input.recent ?? 8));
  if (recent.length > 0) {
    lines.push("", "latest events:", ...recent.map(eventLine));
  }
  return `${lines.join("\n")}\n`;
}
