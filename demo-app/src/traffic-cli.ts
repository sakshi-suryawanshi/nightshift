import { parseArgs } from "node:util";
import { planTraffic, runTraffic } from "./traffic.js";

const { values } = parseArgs({
  options: {
    base: { type: "string", default: "http://localhost:3000" },
    hours: { type: "string", default: "6" },
    speed: { type: "string", default: "1" },
    seed: { type: "string", default: "42" }
  }
});

const plan = planTraffic({ seed: Number(values.seed), durationMs: Number(values.hours) * 3_600_000 });
const controller = new AbortController();
process.on("SIGINT", () => controller.abort());
process.on("SIGTERM", () => controller.abort());

process.stderr.write(`traffic: ${plan.length} requests over ${values.hours}h at speed x${values.speed} against ${values.base}\n`);
const summary = await runTraffic(plan, {
  baseUrl: String(values.base),
  speed: Number(values.speed),
  signal: controller.signal,
  onResult: (result) => {
    if (!result.kind.startsWith("healthy")) {
      process.stdout.write(`${new Date().toISOString()} ${result.kind} ${result.method} ${result.path} -> ${result.status ?? result.error}\n`);
    }
  }
});
process.stdout.write(`${JSON.stringify(summary)}\n`);
