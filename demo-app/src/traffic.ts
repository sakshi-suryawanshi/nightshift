export type TrafficKind =
  | "healthy_user"
  | "healthy_order"
  | "healthy_list"
  | "noise_404"
  | "noise_400"
  | "bug_profile"
  | "bug_coupon"
  | "bug_pagination"
  | "timeout_inventory";

export interface PlannedRequest {
  atMs: number;
  kind: TrafficKind;
  method: "GET" | "POST";
  path: string;
  body?: unknown;
}

export interface PlanOptions {
  seed: number;
  durationMs: number;
  healthyEveryMs?: number;
  burstEveryMs?: number;
}

export const BUG_KINDS: readonly TrafficKind[] = ["bug_profile", "bug_coupon", "bug_pagination", "timeout_inventory"];

const HEALTHY_USER_IDS = [1, 2, 3, 4, 5, 6, 8, 9, 10, 11] as const;
const BAD_ADDRESS_USER_IDS = [7, 12] as const;
const BAD_COUPONS = ["SAVE10", "WELCOME"] as const;
const NEGATIVE_LIMITS = [-1, -5] as const;

/** Deterministic PRNG so a seed always produces the same night. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rand: () => number, values: readonly T[]): T {
  return values[Math.floor(rand() * values.length)];
}

function healthyRequest(rand: () => number, atMs: number): PlannedRequest {
  const roll = rand();
  if (roll < 0.6) {
    return { atMs, kind: "healthy_user", method: "GET", path: `/users/${pick(rand, HEALTHY_USER_IDS)}` };
  }
  if (roll < 0.85) {
    const coupon = rand() < 0.5 ? { coupon: "PCT:10" } : {};
    return { atMs, kind: "healthy_order", method: "POST", path: "/orders", body: { items: [{ sku: "A1", price: 10, qty: 2 }], ...coupon } };
  }
  return { atMs, kind: "healthy_list", method: "GET", path: `/orders?limit=${1 + Math.floor(rand() * 10)}` };
}

function bugRequest(kind: TrafficKind, rand: () => number, atMs: number): PlannedRequest {
  switch (kind) {
    case "bug_profile":
      return { atMs, kind, method: "GET", path: `/users/${pick(rand, BAD_ADDRESS_USER_IDS)}` };
    case "bug_coupon":
      return { atMs, kind, method: "POST", path: "/orders", body: { items: [{ sku: "B2", price: 25, qty: 1 }], coupon: pick(rand, BAD_COUPONS) } };
    case "bug_pagination":
      return { atMs, kind, method: "GET", path: `/orders?limit=${pick(rand, NEGATIVE_LIMITS)}` };
    default:
      return { atMs, kind: "timeout_inventory", method: "GET", path: "/inventory" };
  }
}

/**
 * A mostly healthy night with scattered bursts of the seeded failures. Each failure kind gets at
 * least one burst of 2-4 requests, so the watcher has duplicates to group.
 */
export function planTraffic(options: PlanOptions): PlannedRequest[] {
  const rand = mulberry32(options.seed);
  const every = options.healthyEveryMs ?? 20_000;
  const plan: PlannedRequest[] = [];
  for (let at = 0; at < options.durationMs; at += every) {
    plan.push(healthyRequest(rand, at + Math.floor(rand() * every * 0.5)));
  }
  plan.push({ atMs: Math.floor(options.durationMs * 0.25), kind: "noise_404", method: "GET", path: "/users/9999" });
  plan.push({ atMs: Math.floor(options.durationMs * 0.6), kind: "noise_400", method: "GET", path: "/orders?limit=abc" });
  const bursts = Math.max(1, Math.round(options.durationMs / (options.burstEveryMs ?? 2 * 3_600_000)));
  for (const kind of BUG_KINDS) {
    for (let burst = 0; burst < bursts; burst++) {
      let at = Math.floor(((burst + 0.15 + rand() * 0.7) / bursts) * options.durationMs);
      const size = 2 + Math.floor(rand() * 3);
      for (let i = 0; i < size; i++) {
        plan.push(bugRequest(kind, rand, at));
        at += 1000 + Math.floor(rand() * 4000);
      }
    }
  }
  return plan.sort((a, b) => a.atMs - b.atMs);
}

export interface RequestResult {
  kind: TrafficKind;
  method: string;
  path: string;
  status: number | null;
  error?: string;
}

export interface TrafficSummary {
  sent: number;
  networkErrors: number;
  byKind: Record<string, number>;
  byStatus: Record<string, number>;
  aborted: boolean;
}

export interface RunOptions {
  baseUrl: string;
  /** 1 = real time, 60 = one simulated minute per real second. */
  speed?: number;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  signal?: AbortSignal;
  onResult?: (result: RequestResult) => void;
}

export async function runTraffic(plan: readonly PlannedRequest[], options: RunOptions): Promise<TrafficSummary> {
  const speed = options.speed ?? 1;
  const fetchFn = options.fetchFn ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? Date.now;
  const summary: TrafficSummary = { sent: 0, networkErrors: 0, byKind: {}, byStatus: {}, aborted: false };
  const start = now();
  for (const planned of plan) {
    if (options.signal?.aborted) {
      summary.aborted = true;
      break;
    }
    const wait = start + planned.atMs / speed - now();
    if (wait > 0) {
      await sleep(wait);
    }
    const result: RequestResult = { kind: planned.kind, method: planned.method, path: planned.path, status: null };
    try {
      const init: RequestInit = { method: planned.method, signal: AbortSignal.timeout(10_000) };
      if (planned.body !== undefined) {
        init.body = JSON.stringify(planned.body);
        init.headers = { "content-type": "application/json" };
      }
      const response = await fetchFn(new URL(planned.path, options.baseUrl), init);
      result.status = response.status;
      summary.byStatus[String(response.status)] = (summary.byStatus[String(response.status)] ?? 0) + 1;
    } catch (err) {
      result.error = err instanceof Error ? err.message : "request failed";
      summary.networkErrors++;
    }
    summary.sent++;
    summary.byKind[planned.kind] = (summary.byKind[planned.kind] ?? 0) + 1;
    options.onResult?.(result);
  }
  return summary;
}
