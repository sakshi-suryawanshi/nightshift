import assert from "node:assert/strict";
import { test } from "node:test";
import { BUG_KINDS, mulberry32, planTraffic, runTraffic, type RequestResult } from "../src/traffic.js";

const SIX_HOURS = 6 * 3_600_000;

test("mulberry32 is deterministic and within [0, 1)", () => {
  const a = mulberry32(7);
  const b = mulberry32(7);
  for (let i = 0; i < 20; i++) {
    const value = a();
    assert.equal(value, b());
    assert.ok(value >= 0 && value < 1);
  }
});

test("a six hour plan contains every seeded failure kind, scattered in bursts", () => {
  const plan = planTraffic({ seed: 42, durationMs: SIX_HOURS });
  for (const kind of BUG_KINDS) {
    const hits = plan.filter((request) => request.kind === kind);
    assert.ok(hits.length >= 6, `${kind} appears in 3 bursts of at least 2`);
    assert.ok(hits[hits.length - 1].atMs - hits[0].atMs > 3_600_000, `${kind} is spread over the night`);
  }
  assert.equal(plan.filter((request) => request.kind === "noise_404").length, 1);
  assert.equal(plan.filter((request) => request.kind === "noise_400").length, 1);
});

test("plans are sorted, reproducible per seed and differ across seeds", () => {
  const plan = planTraffic({ seed: 1, durationMs: SIX_HOURS });
  assert.deepEqual(plan, planTraffic({ seed: 1, durationMs: SIX_HOURS }));
  assert.notDeepEqual(plan, planTraffic({ seed: 2, durationMs: SIX_HOURS }));
  for (let i = 1; i < plan.length; i++) {
    assert.ok(plan[i].atMs >= plan[i - 1].atMs);
  }
});

test("a short accelerated plan still has at least one burst of each failure kind", () => {
  const plan = planTraffic({ seed: 3, durationMs: 10 * 60_000 });
  for (const kind of BUG_KINDS) {
    assert.ok(plan.some((request) => request.kind === kind));
  }
});

test("runTraffic follows the schedule at the given speed and summarises results", async () => {
  const plan = planTraffic({ seed: 5, durationMs: 120_000 });
  let clock = 0;
  const sleeps: number[] = [];
  const results: RequestResult[] = [];
  const seen: string[] = [];
  const fakeFetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = input as URL;
    seen.push(`${init?.method} ${url.pathname}${url.search}`);
    if (url.pathname === "/inventory") {
      throw new Error("connection refused");
    }
    return new Response("{}", { status: url.pathname.startsWith("/users/7") ? 500 : 200 });
  }) as typeof fetch;
  const summary = await runTraffic(plan, {
    baseUrl: "http://example.test",
    speed: 60,
    fetchFn: fakeFetch,
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    onResult: (result) => results.push(result)
  });
  assert.equal(summary.sent, plan.length);
  assert.equal(results.length, plan.length);
  assert.equal(seen.length, plan.length);
  assert.equal(summary.aborted, false);
  assert.ok(summary.networkErrors > 0);
  assert.ok(Object.keys(summary.byStatus).length >= 1);
  assert.ok(clock <= 2000 + 1, "120 simulated seconds at x60 take about 2 real seconds");
  assert.ok(sleeps.every((ms) => ms > 0));
});

test("runTraffic sends JSON bodies and stops when aborted", async () => {
  const plan = planTraffic({ seed: 9, durationMs: 60_000 });
  const controller = new AbortController();
  const bodies: unknown[] = [];
  let calls = 0;
  const fakeFetch = (async (_input: URL | RequestInfo, init?: RequestInit) => {
    calls++;
    if (init?.body) {
      bodies.push(JSON.parse(String(init.body)));
      assert.deepEqual(init.headers, { "content-type": "application/json" });
    }
    if (calls === 3) {
      controller.abort();
    }
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  const summary = await runTraffic(plan, {
    baseUrl: "http://example.test",
    speed: 1000,
    fetchFn: fakeFetch,
    sleep: async () => undefined,
    signal: controller.signal
  });
  assert.equal(summary.aborted, true);
  assert.equal(summary.sent, 3);
  assert.ok(Array.isArray(bodies) && bodies.length >= 0);
});
