import { UNTRUSTED_RULE } from "../agents/untrusted.js";
import { renderHtml, renderMarkdown, validateNarrative, verifyReport, type ReportFacts } from "./report.js";

export const REPORTER_INSTRUCTIONS = [
  "You are the Reporter of an overnight incident watcher. You write the opening paragraph of the morning report.",
  "Write two or three plain sentences for a developer who just woke up: what happened overnight and what needs them first.",
  "Use only the numbers in the facts you are given. Do not add, estimate or round any number. Do not mention anything not in the facts.",
  UNTRUSTED_RULE,
  "Reply with the paragraph only."
].join(" ");

/** The prompt holds counts and states only. No log text and no model-written text goes back in. */
export function buildReporterPrompt(facts: ReportFacts): string {
  const { totals } = facts;
  return [
    `incidents found: ${totals.incidents}`,
    `draft PRs with a passing gate: ${totals.passed}`,
    `draft PRs with a failing gate: ${totals.gateFailed}`,
    `needing a person: ${totals.needsHuman}`,
    `not finished: ${totals.inProgress}`,
    `resumes after a stop: ${totals.resumes}`,
    `run window in hours: ${facts.window.hours}`,
    ...facts.incidents.map((incident) => `- ${incident.errorClass} in ${incident.function}, seen ${incident.count} times: ${incident.state}`)
  ].join("\n");
}

export interface MorningReport {
  markdown: string;
  html: string;
  narrative?: string;
  /** Why the model's paragraph was left out, when it was. */
  narrativeRejected?: string[];
}

/**
 * Builds the report. The summary and every incident come from the facts. The model's paragraph is
 * added only if every number in it is a known fact; otherwise the report is complete without it.
 */
export async function buildMorningReport(facts: ReportFacts, ask?: (prompt: string) => Promise<string>): Promise<MorningReport> {
  let narrative: string | undefined;
  let narrativeRejected: string[] | undefined;
  if (ask) {
    try {
      const reply = (await ask(buildReporterPrompt(facts))).trim();
      const problems = validateNarrative(reply, facts);
      if (reply === "") {
        narrativeRejected = ["the reply was empty"];
      } else if (problems.length > 0) {
        narrativeRejected = problems;
      } else {
        narrative = reply;
      }
    } catch (err) {
      narrativeRejected = [`the reporter could not answer: ${err instanceof Error ? err.message.slice(0, 120) : "error"}`];
    }
  }
  const markdown = renderMarkdown(facts, narrative);
  const problems = verifyReport(markdown, facts);
  if (problems.length > 0) {
    throw new Error(`the rendered report disagrees with the journal: ${problems.join("; ")}`);
  }
  return { markdown, html: renderHtml(facts, narrative), ...(narrative ? { narrative } : {}), ...(narrativeRejected ? { narrativeRejected } : {}) };
}
