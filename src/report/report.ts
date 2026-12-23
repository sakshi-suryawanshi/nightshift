import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { FileOmegaDurableTaskJournalStore, type JsonValue } from "@future-agi/omega-core";
import { IncidentStore } from "../durable/incident-store.js";
import { epochOf, TASK_ID } from "../durable/supervisor.js";
import { scrub } from "../watcher/scrub.js";

export type ReportState = "pr_opened_gate_passed" | "pr_opened_gate_failed" | "needs_human" | "in_progress";

export interface IncidentEntry {
  fingerprint: string;
  errorClass: string;
  function: string;
  category: string;
  count: number;
  firstSeen: string;
  lastSeen: string;
  location?: string;
  state: ReportState;
  reason?: string;
  pr?: { number: number; url: string };
  whatHappened: string[];
  likelyCause?: string;
  resumed: boolean;
}

export interface ReportFacts {
  incidents: IncidentEntry[];
  totals: {
    incidents: number;
    errors: number;
    passed: number;
    gateFailed: number;
    needsHuman: number;
    inProgress: number;
    resumes: number;
    replayedSteps: number;
    rateLimitWaits: number;
    supervisorStarts: number;
  };
  window: { start?: string; end?: string; hours: number };
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

export async function runEvents(path: string): Promise<Json[]> {
  const raw = await readFile(path, "utf8").catch(() => "");
  const events: Json[] = [];
  for (const line of raw.split("\n")) {
    try {
      const parsed: unknown = JSON.parse(line);
      if (isObject(parsed)) {
        events.push(parsed);
      }
    } catch {
      // a torn or blank line
    }
  }
  return events;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** Everything in the report that is a fact, computed from the saved state and never written by a model. */
export async function buildReportFacts(options: { stateDir: string; runLogPath: string }): Promise<ReportFacts> {
  const store = new IncidentStore(join(options.stateDir, "incidents.jsonl"));
  await store.load();
  const journal = new FileOmegaDurableTaskJournalStore(join(options.stateDir, "journal.jsonl"));
  const records = await journal.list({ taskId: TASK_ID });
  const events = await runEvents(options.runLogPath);

  const resumedEpochs = new Set(events.filter((event) => event.event === "resume").map((event) => text(event.fingerprint)));
  const incidents: IncidentEntry[] = store.list().map((incident) => {
    const mine = records.filter((record) => record.epochId === epochOf(incident.fingerprint) && record.status === "succeeded");
    const result = (stepId: string): Json | undefined => {
      const value: JsonValue | undefined = mine.find((record) => record.stepId === stepId)?.result;
      return isObject(value) ? (value as Json) : undefined;
    };
    const dataOf = (stepId: string): Json => (isObject(result(stepId)?.data) ? (result(stepId)?.data as Json) : {});
    const report = dataOf("report_entry");
    const finalState = text(report.finalState);
    const state: ReportState = finalState === "pr_opened_gate_passed" || finalState === "pr_opened_gate_failed" || finalState === "needs_human" ? finalState : "in_progress";
    const pr = dataOf("open_pr");
    const note = isObject(dataOf("triage").note) ? (dataOf("triage").note as Json) : undefined;
    const claims = Array.isArray(note?.whatHappened) ? (note.whatHappened as unknown[]) : [];
    const entry: IncidentEntry = {
      fingerprint: incident.fingerprint,
      errorClass: incident.errorClass,
      function: incident.function,
      category: incident.category,
      count: incident.count,
      firstSeen: incident.firstSeen,
      lastSeen: incident.lastSeen,
      state,
      whatHappened: claims.map((claim) => (isObject(claim) ? text(claim.text) : undefined)).filter((claim): claim is string => claim !== undefined),
      resumed: resumedEpochs.has(incident.fingerprint)
    };
    if (incident.location?.verified) {
      entry.location = `${incident.location.file}:${incident.location.line}`;
    }
    if (state === "needs_human") {
      entry.reason = text(report.reason) ?? "no reason recorded";
    }
    if (typeof pr.number === "number" && typeof pr.url === "string") {
      entry.pr = { number: pr.number, url: pr.url };
    }
    if (typeof note?.likelyCause === "string") {
      entry.likelyCause = note.likelyCause;
    }
    return entry;
  });

  const stamps = events.map((event) => text(event.ts)).filter((ts): ts is string => ts !== undefined && !Number.isNaN(Date.parse(ts))).sort((a, b) => a.localeCompare(b));
  const start = stamps[0];
  const end = stamps[stamps.length - 1];
  const count = (name: string): number => events.filter((event) => event.event === name).length;
  const inState = (state: ReportState): number => incidents.filter((incident) => incident.state === state).length;
  return {
    incidents,
    totals: {
      incidents: incidents.length,
      errors: incidents.reduce((sum, incident) => sum + incident.count, 0),
      passed: inState("pr_opened_gate_passed"),
      gateFailed: inState("pr_opened_gate_failed"),
      needsHuman: inState("needs_human"),
      inProgress: inState("in_progress"),
      resumes: count("resume"),
      replayedSteps: count("step_replayed"),
      rateLimitWaits: count("rate_limit_wait"),
      supervisorStarts: count("supervisor_start")
    },
    window: { start, end, hours: start && end ? round1((Date.parse(end) - Date.parse(start)) / 3_600_000) : 0 }
  };
}

const STATE_LABEL: Record<ReportState, string> = {
  pr_opened_gate_passed: "Draft PR opened, SonarQube gate passed",
  pr_opened_gate_failed: "Draft PR opened, SonarQube gate failed",
  needs_human: "Needs a person",
  in_progress: "Not finished"
};

/** The labelled lines `verifyReport` checks. Each is `- <label>: <number>`. */
export function summaryLines(facts: ReportFacts): Array<[string, number]> {
  const { totals } = facts;
  return [
    ["Incidents found", totals.incidents],
    ["Errors seen in total", totals.errors],
    ["Draft PR opened, SonarQube gate passed", totals.passed],
    ["Draft PR opened, SonarQube gate failed", totals.gateFailed],
    ["Needs a person", totals.needsHuman],
    ["Not finished", totals.inProgress],
    ["Resumes after a stop", totals.resumes],
    ["Steps replayed from the journal", totals.replayedSteps],
    ["Rate-limit waits", totals.rateLimitWaits],
    ["Supervisor starts", totals.supervisorStarts]
  ];
}

function safe(value: string): string {
  return scrub(value).replace(/\s+/g, " ").trim();
}

export function renderMarkdown(facts: ReportFacts, narrative?: string): string {
  const out: string[] = ["# Morning report", ""];
  if (facts.window.start && facts.window.end) {
    out.push(`Run window: ${facts.window.start} to ${facts.window.end} (${facts.window.hours} hours).`, "");
  }
  if (narrative) {
    out.push(safe(narrative), "");
  }
  out.push("## Summary", "", ...summaryLines(facts).map(([label, value]) => `- ${label}: ${value}`), "");
  out.push("Nothing was merged. Every pull request is a draft that waits for a person.", "");
  if (facts.totals.resumes > 0) {
    out.push(`The process was stopped and restarted ${facts.totals.resumes} time(s). It picked up from the last saved step each time.`, "");
  }
  const needs = facts.incidents.filter((incident) => incident.state !== "pr_opened_gate_passed");
  if (needs.length > 0) {
    out.push("## Needs your attention", "");
    for (const incident of needs) {
      out.push(`- ${incident.errorClass} in ${incident.function} (${STATE_LABEL[incident.state]})${incident.reason ? `: ${safe(incident.reason)}` : ""}`);
    }
    out.push("");
  }
  out.push("## Incidents", "");
  if (facts.incidents.length === 0) {
    out.push("No errors were logged, so nothing is reported.", "");
  }
  for (const incident of facts.incidents) {
    out.push(`### ${incident.errorClass} in ${incident.function}`, "");
    out.push(`- Status: ${STATE_LABEL[incident.state]}`);
    out.push(`- Seen ${incident.count} time(s), first ${incident.firstSeen}, last ${incident.lastSeen}`);
    if (incident.location) {
      out.push(`- Location: ${incident.location}`);
    }
    if (incident.pr) {
      out.push(`- Pull request: #${incident.pr.number} ${incident.pr.url}`);
    }
    if (incident.resumed) {
      out.push("- This incident was resumed after a restart.");
    }
    for (const claim of incident.whatHappened) {
      out.push(`- What happened: ${safe(claim)}`);
    }
    if (incident.likelyCause) {
      out.push(`- ${safe(incident.likelyCause)}`);
    }
    out.push("");
  }
  return `${out.join("\n")}\n`;
}

const escapeHtml = (value: string): string => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function renderHtml(facts: ReportFacts, narrative?: string): string {
  const rows = summaryLines(facts).map(([label, value]) => `<tr><th>${escapeHtml(label)}</th><td>${value}</td></tr>`).join("\n");
  const cards = facts.incidents
    .map((incident) => {
      const lines = [
        `<p><strong>${escapeHtml(STATE_LABEL[incident.state])}</strong> &middot; seen ${incident.count} time(s)</p>`,
        incident.location ? `<p>Location: <code>${escapeHtml(incident.location)}</code></p>` : "",
        incident.pr ? `<p>Pull request: #${incident.pr.number}</p>` : "",
        incident.reason ? `<p>Reason: ${escapeHtml(safe(incident.reason))}</p>` : "",
        ...incident.whatHappened.map((claim) => `<p>${escapeHtml(safe(claim))}</p>`),
        incident.likelyCause ? `<p><em>${escapeHtml(safe(incident.likelyCause))}</em></p>` : ""
      ].filter((line) => line !== "");
      return `<section class="${incident.state}"><h3>${escapeHtml(incident.errorClass)} in ${escapeHtml(incident.function)}</h3>${lines.join("")}</section>`;
    })
    .join("\n");
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8"><title>Morning report</title>',
    "<style>body{font:16px system-ui;max-width:46rem;margin:2rem auto;padding:0 1rem;color:#1b1f23}th{text-align:left;padding-right:1.5rem}section{border-left:4px solid #888;padding:0 1rem;margin:1rem 0}section.pr_opened_gate_passed{border-color:#2da44e}section.needs_human,section.pr_opened_gate_failed{border-color:#d29922}code{background:#f0f0f0;padding:0 .25rem}</style>",
    "</head><body>",
    "<h1>Morning report</h1>",
    facts.window.start && facts.window.end ? `<p>Run window: ${escapeHtml(facts.window.start)} to ${escapeHtml(facts.window.end)} (${facts.window.hours} hours).</p>` : "",
    narrative ? `<p>${escapeHtml(safe(narrative))}</p>` : "",
    "<h2>Summary</h2>",
    `<table>${rows}</table>`,
    "<p>Nothing was merged. Every pull request is a draft that waits for a person.</p>",
    "<h2>Incidents</h2>",
    cards || "<p>No errors were logged, so nothing is reported.</p>",
    "</body></html>",
    ""
  ].join("\n");
}

/** Compares the labelled summary lines of a rendered report with the facts. Returns the lines that are wrong or missing. */
export function verifyReport(markdown: string, facts: ReportFacts): string[] {
  const problems: string[] = [];
  for (const [label, expected] of summaryLines(facts)) {
    const match = new RegExp(`^- ${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: (\\d+)$`, "m").exec(markdown);
    if (!match) {
      problems.push(`"${label}" is missing`);
    } else if (Number(match[1]) !== expected) {
      problems.push(`"${label}" says ${match[1]} but the journal says ${expected}`);
    }
  }
  return problems;
}

/** Every number a narrative may mention: the totals, the window length and each incident's count. */
export function allowedNumbers(facts: ReportFacts): Set<string> {
  const numbers = new Set<string>([...Object.values(facts.totals), facts.window.hours, ...facts.incidents.map((incident) => incident.count)].map(String));
  numbers.add("0");
  return numbers;
}

/** A narrative is accepted only if every number in it is one of the facts. */
export function validateNarrative(narrative: string, facts: ReportFacts): string[] {
  const allowed = allowedNumbers(facts);
  const found = narrative.match(/\d+(?:\.\d+)?/g) ?? [];
  return [...new Set(found)].filter((number) => !allowed.has(number)).map((number) => `the narrative mentions ${number}, which is not in the journal`);
}
