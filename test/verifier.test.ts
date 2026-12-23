import assert from "node:assert/strict";
import { test } from "node:test";
import { createVerifier, parseGate } from "../src/agents/verifier.js";
import { makeIncident } from "./helpers.js";

const PR = { number: 7, url: "https://example.test/pull/7", branch: "agent/aaaaaaaaaaaa", draft: true };
const gateJson = (status: string, conditions: unknown[] = []) => ({ projectStatus: { status, conditions } });
const failing = [
  { status: "ERROR", metricKey: "new_security_rating", actualValue: "4", errorThreshold: "1" },
  { status: "OK", metricKey: "new_coverage", actualValue: "99", errorThreshold: "80" }
];

interface Sim {
  clock: number;
  urls: string[];
  sleeps: number[];
}

function sim(): Sim {
  return { clock: 0, urls: [], sleeps: [] };
}

function options(state: Sim, respond: (url: string) => unknown, extra: Partial<Parameters<typeof createVerifier>[0]> = {}): Parameters<typeof createVerifier>[0] {
  return {
    projectKey: "org_proj",
    pollMs: 1000,
    timeoutMs: 5000,
    now: () => state.clock,
    sleep: async (ms) => {
      state.sleeps.push(ms);
      state.clock += ms;
    },
    fetchJson: async (url) => {
      state.urls.push(url);
      return respond(url);
    },
    ...extra
  };
}

test("parseGate reads the status and only the failed conditions", () => {
  assert.deepEqual(parseGate(gateJson("ERROR", failing)), { status: "ERROR", failed: [{ metricKey: "new_security_rating", actualValue: "4", errorThreshold: "1" }] });
  assert.deepEqual(parseGate(gateJson("OK")), { status: "OK", failed: [] });
  assert.deepEqual(parseGate({}), { status: "NONE", failed: [] });
  assert.deepEqual(parseGate(null), { status: "NONE", failed: [] });
  assert.equal(parseGate(gateJson("WARN")).status, "WARN");
  assert.deepEqual(parseGate(gateJson("ERROR", [{ status: "ERROR", metricKey: "m" }])).failed, [{ metricKey: "m" }]);
});

test("a passing gate is PASSED, read for this pull request", async () => {
  const state = sim();
  const outcome = await createVerifier(options(state, () => gateJson("OK")))(makeIncident(), PR);
  assert.deepEqual(outcome, { status: "ok", data: { gate: "PASSED", retried: false, failedConditions: [] } });
  assert.match(state.urls[0], /api\/qualitygates\/project_status\?projectKey=org_proj&pullRequest=7$/);
});

test("it keeps polling while SonarQube has no answer yet, then reports", async () => {
  const state = sim();
  let calls = 0;
  const outcome = await createVerifier(
    options(state, () => {
      calls++;
      if (calls === 1) {
        throw new Error("404");
      }
      return calls === 2 ? gateJson("NONE") : gateJson("OK");
    })
  )(makeIncident(), PR);
  assert.equal(outcome.data?.gate, "PASSED");
  assert.deepEqual(state.sleeps, [1000, 1000]);
});

test("no answer before the timeout is needs_human, never a guess", async () => {
  const state = sim();
  const outcome = await createVerifier(options(state, () => gateJson("NONE")))(makeIncident(), PR);
  assert.equal(outcome.status, "needs_human");
  assert.match(outcome.reason ?? "", /did not report/);
  assert.ok(state.clock >= 5000);
});

test("a failed gate with no repair is FAILED and lists the failed conditions", async () => {
  const outcome = await createVerifier(options(sim(), () => gateJson("ERROR", failing)))(makeIncident(), PR);
  assert.deepEqual(outcome.data, { gate: "FAILED", retried: false, failedConditions: [{ metricKey: "new_security_rating", actualValue: "4", errorThreshold: "1" }] });
});

test("a failed gate gets one repair, waits for the new analysis, and then passes", async () => {
  const state = sim();
  let repaired = false;
  let analyses = 0;
  const received: string[] = [];
  const outcome = await createVerifier(
    options(
      state,
      (url) => {
        if (url.includes("project_pull_requests")) {
          analyses++;
          return { pullRequests: [{ key: "7", analysisDate: repaired && analyses > 3 ? "T2" : "T1" }] };
        }
        return repaired ? gateJson("OK") : gateJson("ERROR", failing);
      },
      {
        retry: async (_incident, failed) => {
          received.push(...failed.map((item) => item.metricKey));
          repaired = true;
          return true;
        }
      }
    )
  )(makeIncident(), PR);
  assert.deepEqual(received, ["new_security_rating"]);
  assert.equal(outcome.data?.gate, "PASSED");
  assert.equal(outcome.data?.retried, true);
});

test("a repair that changes nothing leaves the original verdict, and a repair that throws is needs_human", async () => {
  const unchanged = await createVerifier(options(sim(), () => gateJson("ERROR", failing), { retry: async () => false }))(makeIncident(), PR);
  assert.equal(unchanged.data?.gate, "FAILED");
  assert.equal(unchanged.data?.retried, true);
  const token = `${"ghp"}_${"S".repeat(36)}`;
  const thrown = await createVerifier(
    options(sim(), () => gateJson("ERROR", failing), {
      retry: async () => {
        throw new Error(`push failed token=${token}`);
      }
    })
  )(makeIncident(), PR);
  assert.equal(thrown.status, "needs_human");
  assert.ok(!(thrown.reason ?? "").includes(token));
});

test("a repaired pull request that is never re-analysed is needs_human", async () => {
  const state = sim();
  const outcome = await createVerifier(
    options(
      state,
      (url) => (url.includes("project_pull_requests") ? { pullRequests: [{ key: "7", analysisDate: "T1" }] } : gateJson("ERROR", failing)),
      { retry: async () => true }
    )
  )(makeIncident(), PR);
  assert.equal(outcome.status, "needs_human");
  assert.match(outcome.reason ?? "", /did not analyse/);
});
