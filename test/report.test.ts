import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { FileGitHost } from "../src/durable/git-host.js";
import { runSupervisor } from "../src/durable/supervisor.js";
import { allowedNumbers, buildReportFacts, renderHtml, renderMarkdown, summaryLines, validateNarrative, verifyReport } from "../src/report/report.js";
import { buildMorningReport, buildReporterPrompt } from "../src/report/reporter.js";
import { fakeWorkers, makeFixture, type Fixture } from "./helpers.js";

const NOTE = { whatHappened: [{ text: "alpha threw a TypeError.", citations: [] }], likelyCause: "Hypothesis: a missing value." };

async function withNight(check: (fx: Fixture, facts: Awaited<ReturnType<typeof buildReportFacts>>) => Promise<void>): Promise<void> {
  const fx = makeFixture();
  try {
    fx.error("alpha");
    fx.error("alpha", { ts: "2026-12-23T02:00:00.000Z" });
    fx.error("beta", { errorClass: "RangeError", ts: "2026-12-23T03:00:00.000Z" });
    fx.error("callInventory", { errorClass: "UpstreamTimeoutError", code: "ETIMEDOUT", message: "connect ETIMEDOUT inventory:443" });
    const base = fakeWorkers();
    const workers = fakeWorkers({
      triage: async (incident) => ({ status: "ok", data: { note: incident.function === "alpha" ? NOTE : { whatHappened: [{ text: `${incident.function} failed`, citations: [] }], likelyCause: "Hypothesis: unknown" } } }),
      fix: base.fix,
      sonarGate: async (incident) => ({ status: "ok", data: { gate: incident.function === "beta" ? "FAILED" : "PASSED" } })
    });
    await runSupervisor({ stateDir: fx.state, logPath: fx.log, repoRoot: fx.repo, runLogPath: fx.runLog, workers, host: new FileGitHost(join(fx.repo, "prs")), once: true, sleep: async () => undefined });
    await check(fx, await buildReportFacts({ stateDir: fx.state, runLogPath: fx.runLog }));
  } finally {
    fx.cleanup();
  }
}

test("the facts match the journal: counts, states, pull requests and the run window", () =>
  withNight(async (_fx, facts) => {
    assert.deepEqual(facts.totals, { incidents: 3, errors: 4, passed: 1, gateFailed: 1, needsHuman: 1, inProgress: 0, resumes: 0, replayedSteps: 0, rateLimitWaits: 0, supervisorStarts: 1 });
    const byFunction = new Map(facts.incidents.map((incident) => [incident.function, incident]));
    const alpha = byFunction.get("alpha");
    assert.equal(alpha?.count, 2);
    assert.equal(alpha?.state, "pr_opened_gate_passed");
    assert.equal(alpha?.location, "src/a.ts:10");
    assert.equal(alpha?.pr?.number, 1);
    assert.deepEqual(alpha?.whatHappened, ["alpha threw a TypeError."]);
    assert.equal(byFunction.get("beta")?.state, "pr_opened_gate_failed");
    assert.match(byFunction.get("callInventory")?.reason ?? "", /infrastructure failure/);
    assert.equal(byFunction.get("callInventory")?.pr, undefined);
    assert.ok(facts.window.start && facts.window.end && facts.window.hours >= 0);
  }));

test("a report generated from the journal matches it exactly, and a wrong number is caught", () =>
  withNight(async (_fx, facts) => {
    const markdown = renderMarkdown(facts);
    assert.deepEqual(verifyReport(markdown, facts), []);
    for (const [label, value] of summaryLines(facts)) {
      const wrong = markdown.replace(`- ${label}: ${value}\n`, `- ${label}: ${value + 1}\n`);
      assert.match(verifyReport(wrong, facts).join(), new RegExp(`"${label}" says ${value + 1} but the journal says ${value}`), label);
    }
    assert.match(verifyReport(markdown.replace("- Needs a person: 1\n", ""), facts).join(), /"Needs a person" is missing/);
  }));

test("the report admits what failed and says nothing was merged", () =>
  withNight(async (_fx, facts) => {
    const markdown = renderMarkdown(facts);
    assert.match(markdown, /## Needs your attention/);
    assert.match(markdown, /RangeError in beta \(Draft PR opened, SonarQube gate failed\)/);
    assert.match(markdown, /UpstreamTimeoutError in callInventory \(Needs a person\): .*infrastructure failure/);
    assert.match(markdown, /Nothing was merged/);
    assert.match(markdown, /- Pull request: #1 dry-run:\/\//);
  }));

test("resumes, replayed steps and rate-limit waits come from the run log", () =>
  withNight(async (fx) => {
    appendFileSync(fx.runLog, `${JSON.stringify({ ts: "2026-12-23T04:00:00.000Z", event: "resume", fingerprint: "x" })}\n`);
    for (const step of ["detect", "triage"]) {
      appendFileSync(fx.runLog, `${JSON.stringify({ ts: "2026-12-23T04:00:01.000Z", event: "step_replayed", step })}\n`);
    }
    appendFileSync(fx.runLog, `${JSON.stringify({ ts: "2026-12-23T10:00:00.000Z", event: "rate_limit_wait" })}\nnot json\n`);
    const facts = await buildReportFacts({ stateDir: fx.state, runLogPath: fx.runLog });
    assert.deepEqual([facts.totals.resumes, facts.totals.replayedSteps, facts.totals.rateLimitWaits], [1, 2, 1]);
    assert.match(renderMarkdown(facts), /stopped and restarted 1 time\(s\)/);
    assert.ok(facts.window.hours > 5);
  }));

test("a night with no errors reports nothing instead of inventing something", async () => {
  const dir = mkdtempSync(join(tmpdir(), "report-empty-"));
  try {
    const facts = await buildReportFacts({ stateDir: join(dir, "state"), runLogPath: join(dir, "none.log") });
    assert.equal(facts.totals.incidents, 0);
    assert.deepEqual(facts.window, { start: undefined, end: undefined, hours: 0 });
    const markdown = renderMarkdown(facts);
    assert.match(markdown, /No errors were logged, so nothing is reported/);
    assert.deepEqual(verifyReport(markdown, facts), []);
    assert.match(renderHtml(facts), /No errors were logged/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("HTML escapes anything that came from the log, and the report scrubs secrets", () =>
  withNight(async (_fx, facts) => {
    const secret = `${"ghp"}_${"U".repeat(36)}`;
    const hostile = { ...facts, incidents: facts.incidents.map((incident, index) => (index === 0 ? { ...incident, function: "<script>alert(1)</script>", reason: `bad token=${secret}`, state: "needs_human" as const } : incident)) };
    const html = renderHtml(hostile);
    assert.ok(!html.includes("<script>alert"));
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.ok(!renderMarkdown(hostile).includes(secret) && !html.includes(secret));
  }));

test("a narrative is kept only when every number in it is a fact", () =>
  withNight(async (_fx, facts) => {
    assert.deepEqual(validateNarrative("Three incidents. 3 incidents, 1 passed, 1 need a person.", facts), []);
    assert.deepEqual(validateNarrative("7 incidents and 42 errors", facts), ["the narrative mentions 7, which is not in the journal", "the narrative mentions 42, which is not in the journal"]);
    assert.ok(allowedNumbers(facts).has("4"));
    assert.ok(!buildReporterPrompt(facts).includes("/Users"));

    const good = await buildMorningReport(facts, async () => "Overnight the watcher found 3 incidents; 1 has a passing draft PR.");
    assert.match(good.markdown, /^# Morning report\n\nRun window:.*\n\nOvernight the watcher found 3 incidents/m);
    assert.equal(good.narrativeRejected, undefined);

    const invented = await buildMorningReport(facts, async () => "The watcher found 9 incidents.");
    assert.equal(invented.narrative, undefined);
    assert.match(invented.narrativeRejected?.join() ?? "", /mentions 9/);
    assert.ok(!invented.markdown.includes("9 incidents"));
    assert.deepEqual(verifyReport(invented.markdown, facts), [], "the report is complete without the paragraph");

    assert.match((await buildMorningReport(facts, async () => "  ")).narrativeRejected?.join() ?? "", /empty/);
    assert.match(
      (await buildMorningReport(facts, async () => {
        throw new Error("model offline");
      })).narrativeRejected?.join() ?? "",
      /model offline/
    );
    assert.equal((await buildMorningReport(facts)).narrativeRejected, undefined);
  }));
