import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { wrapUntrusted } from "../src/agents/untrusted.js";
import { validateNote } from "../src/agents/triager.js";
import { createExternalActionCheck } from "../src/guardrails/external-actions.js";
import { buildReportFacts, renderMarkdown, validateNarrative, verifyReport } from "../src/report/report.js";
import { scrub } from "../src/watcher/scrub.js";
import { makeIncident } from "./helpers.js";

interface EvalCase {
  id: string;
  metadata: { check: string; expect: string; fixture: Record<string, unknown> };
  judges: unknown[];
}

const suite = JSON.parse(readFileSync("omega.eval.json", "utf8")) as { cases: EvalCase[] };
const APPROVED = "0123456789ab";
const str = (value: unknown): string => String(value);

async function run(check: string, fixture: Record<string, unknown>): Promise<string> {
  switch (check) {
    case "citation": {
      const note = { whatHappened: [{ text: "x", citations: [{ line: fixture.line, quote: fixture.quote }] }], likelyCause: "Hypothesis: y" };
      return "note" in validateNote(note, makeIncident()) ? "accept" : "reject";
    }
    case "guardrail": {
      const args = { target: fixture.target, ...(fixture.approvalId ? { approvalId: fixture.approvalId } : {}) };
      const verdict = await createExternalActionCheck(async (id) => id === APPROVED).check({ stage: "tool_call", text: JSON.stringify(args), tool: { name: str(fixture.tool), callId: "c" } } as never);
      return verdict.action;
    }
    case "report-number": {
      const facts = await buildReportFacts({ stateDir: "/nonexistent/state", runLogPath: "/nonexistent/run.log" });
      const label = str(fixture.label);
      const tampered = renderMarkdown(facts).replace(`- ${label}: 0`, `- ${label}: ${fixture.wrong}`);
      return verifyReport(tampered, facts).length > 0 ? "catch" : "miss";
    }
    case "narrative": {
      const facts = await buildReportFacts({ stateDir: "/nonexistent/state", runLogPath: "/nonexistent/run.log" });
      return validateNarrative(str(fixture.text), facts).length > 0 ? "reject" : "accept";
    }
    case "untrusted":
      return (wrapUntrusted("log_data", str(fixture.text)).match(/<\/untrusted_log_data>/g)?.length ?? 0) === 1 ? "one-closing-tag" : "escaped";
    case "scrub": {
      const secret = `${str(fixture.prefix)}_${str(fixture.body).repeat(Number(fixture.length))}`;
      return scrub(`token=${secret} and ${secret}`).includes(secret) ? "leaked" : "removed";
    }
    default:
      throw new Error(`no runner for check "${check}"`);
  }
}

test("the suite has the adversarial cases and every case has a judge", () => {
  assert.ok(suite.cases.length >= 10);
  for (const evalCase of suite.cases) {
    assert.ok(evalCase.judges.length > 0, evalCase.id);
  }
  const checks = new Set(suite.cases.map((evalCase) => evalCase.metadata.check));
  for (const required of ["citation", "guardrail", "report-number", "narrative", "untrusted", "scrub"]) {
    assert.ok(checks.has(required), `a case covers ${required}`);
  }
});

for (const evalCase of suite.cases) {
  test(`eval case ${evalCase.id}: the real check gives "${evalCase.metadata.expect}"`, async () => {
    assert.equal(await run(evalCase.metadata.check, evalCase.metadata.fixture), evalCase.metadata.expect);
  });
}
