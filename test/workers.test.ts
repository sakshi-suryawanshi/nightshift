import assert from "node:assert/strict";
import { test } from "node:test";
import type { StepOutcome } from "../src/durable/pipeline.js";
import type { GitHost } from "../src/durable/git-host.js";
import type { createFixer } from "../src/agents/fixer.js";
import { createWorkers } from "../src/agents/workers.js";
import { ReplyProvider, makeIncident } from "./helpers.js";

const PR = { number: 3, url: "u", branch: "agent/aaaaaaaaaaaa", draft: true };
const NOTE = JSON.stringify({ whatHappened: [{ text: "x", citations: [{ line: 4, quote: "GET /users/7" }] }], likelyCause: "Hypothesis: y" });
const failing = { projectStatus: { status: "ERROR", conditions: [{ status: "ERROR", metricKey: "m", actualValue: "4", errorThreshold: "1" }] } };

function build(amend: StepOutcome, gate: () => unknown) {
  const pushed: string[] = [];
  const amended: string[] = [];
  const fixer = {
    fix: async (): Promise<StepOutcome> => ({ status: "ok", data: { branch: "agent/aaaaaaaaaaaa" } }),
    amend: async (_incident, failed) => {
      amended.push(...failed.map((item) => item.metricKey));
      return amend;
    }
  } as ReturnType<typeof createFixer>;
  const host: GitHost = {
    findPr: async () => undefined,
    countPrs: async () => 0,
    openDraftPr: async () => PR,
    pushBranch: async (branch) => void pushed.push(branch)
  };
  const workers = createWorkers({
    provider: new ReplyProvider([NOTE]),
    fixer,
    host,
    repoRoot: "/repo",
    sonar: { projectKey: "p", pollMs: 1, timeoutMs: 50, sleep: async () => undefined, fetchJson: async () => gate() }
  });
  return { workers, pushed, amended };
}

test("the triage worker is an Omega agent whose note is validated", async () => {
  const { workers } = build({ status: "ok" }, () => failing);
  assert.equal((await workers.triage(makeIncident())).status, "ok");
});

test("the fix worker is the fixer", async () => {
  const { workers } = build({ status: "ok" }, () => failing);
  assert.equal((await workers.fix(makeIncident(), {})).data?.branch, "agent/aaaaaaaaaaaa");
});

test("a failed gate sends the failed conditions to Tirion once and pushes the agent branch", async () => {
  let analysed = 0;
  const { workers, pushed, amended } = build({ status: "ok" }, () => {
    analysed++;
    return failing;
  });
  const outcome = await workers.sonarGate(makeIncident(), PR);
  assert.deepEqual(amended, ["m"]);
  assert.deepEqual(pushed, ["agent/aaaaaaaaaaaa"]);
  assert.ok(analysed >= 1);
  assert.equal(outcome.status, "needs_human", "the repaired PR was never re-analysed within the timeout");
});

test("if the repair does not produce a commit, nothing is pushed", async () => {
  const { workers, pushed } = build({ status: "needs_human", reason: "no change" }, () => failing);
  const outcome = await workers.sonarGate(makeIncident(), PR);
  assert.deepEqual(pushed, []);
  assert.equal(outcome.data?.gate, "FAILED");
});
