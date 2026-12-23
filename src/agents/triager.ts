import type { JsonObject } from "@future-agi/omega-core";
import type { PipelineWorkers, StepOutcome } from "../durable/pipeline.js";
import type { Incident } from "../watcher/watcher.js";
import { UNTRUSTED_RULE, wrapUntrusted } from "./untrusted.js";

export interface Citation {
  line: number;
  quote: string;
}

export interface Claim {
  text: string;
  citations: Citation[];
}

export interface TriageNote {
  whatHappened: Claim[];
  likelyCause: string;
}

export const TRIAGER_INSTRUCTIONS = [
  "You are the Triager of an overnight incident watcher. You write a short incident note.",
  "Code has already found the facts: the error, the file and line, the counts and the times. State only what the evidence shows.",
  UNTRUSTED_RULE,
  'Reply with one JSON object and nothing else: {"whatHappened":[{"text":"...","citations":[{"line":<log line number>,"quote":"<exact text copied from the log data>"}]}],"likelyCause":"Hypothesis: ..."}.',
  "Every claim in whatHappened needs at least one citation, and each quote must be copied exactly from the log data. Give at most four claims.",
  'likelyCause is a guess, so it must start with "Hypothesis:".'
].join(" ");

const MAX_CLAIMS = 4;
const MAX_TEXT = 400;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function squash(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** The text the model is allowed to quote from: what the log said about this incident. */
function quotable(incident: Incident): string {
  return squash([incident.message, incident.stack, ...incident.routes, incident.errorClass, incident.function].join("\n"));
}

export function buildTriagePrompt(incident: Incident, repoRoot?: string, problems: string[] = []): string {
  const where = incident.location?.verified ? `${incident.location.file}:${incident.location.line}` : "unknown";
  const lines = incident.evidence.map((item) => item.line).join(", ");
  const data = [
    `error: ${incident.errorClass}`,
    `function: ${incident.function}`,
    `message: ${incident.message}`,
    `first seen: ${incident.firstSeen}, last seen: ${incident.lastSeen}`,
    `routes: ${incident.routes.join(", ")}`,
    "stack:",
    incident.stack
  ].join("\n");
  const parts = [
    "Facts computed by code (do not question them). Everything copied from the log is inside the data block:",
    `- location checked against the repository: ${where}`,
    `- seen ${incident.count} times`,
    `- log lines you may cite: ${lines}`,
    "",
    wrapUntrusted("log_data", data, repoRoot)
  ];
  if (problems.length > 0) {
    parts.push("", "Your previous note was rejected for these reasons. Fix them:", ...problems.map((problem) => `- ${problem}`));
  }
  return parts.join("\n");
}

/** Pulls the JSON object out of a reply, tolerating code fences and surrounding prose. */
export function extractJson(reply: string): unknown {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start === -1 || end <= start) {
    return undefined;
  }
  try {
    return JSON.parse(reply.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

/** Returns the note, or the reasons it cannot be trusted. Nothing the model cites is taken on faith. */
export function validateNote(raw: unknown, incident: Incident): { note: TriageNote } | { problems: string[] } {
  if (!isRecord(raw) || !Array.isArray(raw.whatHappened) || typeof raw.likelyCause !== "string") {
    return { problems: ["the reply must be a JSON object with whatHappened (an array) and likelyCause (a string)"] };
  }
  const problems: string[] = [];
  const knownLines = new Set(incident.evidence.map((item) => item.line));
  const source = quotable(incident);
  const claims: Claim[] = [];
  if (raw.whatHappened.length === 0 || raw.whatHappened.length > MAX_CLAIMS) {
    problems.push(`whatHappened must have between 1 and ${MAX_CLAIMS} claims`);
  }
  for (const [index, entry] of raw.whatHappened.slice(0, MAX_CLAIMS).entries()) {
    const label = `claim ${index + 1}`;
    if (!isRecord(entry) || typeof entry.text !== "string" || entry.text.trim() === "" || !Array.isArray(entry.citations)) {
      problems.push(`${label} needs text and a citations array`);
      continue;
    }
    if (entry.citations.length === 0) {
      problems.push(`${label} has no citation`);
    }
    const citations: Citation[] = [];
    for (const citation of entry.citations) {
      if (!isRecord(citation) || typeof citation.line !== "number" || typeof citation.quote !== "string" || citation.quote.trim() === "") {
        problems.push(`${label} has a citation without a line number and a quote`);
        continue;
      }
      if (!knownLines.has(citation.line)) {
        problems.push(`${label} cites log line ${citation.line}, which is not one of the incident's lines`);
      } else if (!source.includes(squash(citation.quote))) {
        problems.push(`${label} quotes text that is not in the log data: "${citation.quote.slice(0, 60)}"`);
      } else {
        citations.push({ line: citation.line, quote: squash(citation.quote) });
      }
    }
    claims.push({ text: squash(entry.text).slice(0, MAX_TEXT), citations });
  }
  const cause = squash(raw.likelyCause);
  if (cause === "") {
    problems.push("likelyCause is empty");
  }
  if (problems.length > 0) {
    return { problems };
  }
  return { note: { whatHappened: claims, likelyCause: (/^hypothesis/i.test(cause) ? cause : `Hypothesis: ${cause}`).slice(0, MAX_TEXT) } };
}

export interface TriagerOptions {
  /** Sends one prompt to the Triager agent and returns its reply. */
  ask: (prompt: string) => Promise<string>;
  repoRoot?: string;
  attempts?: number;
}

export function noteToJson(note: TriageNote): JsonObject {
  return JSON.parse(JSON.stringify(note)) as JsonObject;
}

/** The `triage` step. A note that fails validation twice becomes needs_human, never a guess. */
export function createTriager(options: TriagerOptions): PipelineWorkers["triage"] {
  const attempts = options.attempts ?? 2;
  return async (incident): Promise<StepOutcome> => {
    let problems: string[] = [];
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const reply = await options.ask(buildTriagePrompt(incident, options.repoRoot, problems));
      const result = validateNote(extractJson(reply), incident);
      if ("note" in result) {
        return { status: "ok", data: { note: noteToJson(result.note), attempts: attempt } };
      }
      problems = result.problems;
    }
    return { status: "needs_human", reason: `the incident note failed validation: ${problems.slice(0, 3).join("; ")}`.slice(0, 300) };
  };
}
