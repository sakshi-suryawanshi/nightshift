// Not part of `npm test`: it needs the seeded bugs to exist, which a correct fix removes.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createLogger } from "../demo-app/src/logger.js";
import { createApp } from "../demo-app/src/server.js";
import { planTraffic, runTraffic } from "../demo-app/src/traffic.js";
import { scanLog } from "../src/watcher/watcher.js";

test("acceptance: a real demo-app night yields exactly 3 code incidents and the timeout, nothing invented", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "watcher-sample-")));
  const logPath = join(dir, "app.log");
  const server = createApp(createLogger((line) => appendFileSync(logPath, `${line}\n`)));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const plan = planTraffic({ seed: 42, durationMs: 30 * 60_000 });
    await runTraffic(plan, {
      baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      sleep: async () => undefined
    });
    const result = await scanLog({ logPath, repoRoot: process.cwd() });
    const summary = result.incidents
      .map((incident) => `${incident.category}:${incident.errorClass}:${incident.function}:${incident.location?.file}:${incident.location?.verified}`)
      .sort();
    assert.deepEqual(summary, [
      "code:RangeError:buildPage:demo-app/src/handlers.ts:true",
      "code:TypeError:applyCoupon:demo-app/src/handlers.ts:true",
      "code:TypeError:getUserProfile:demo-app/src/handlers.ts:true",
      "infrastructure:UpstreamTimeoutError:callInventoryService:demo-app/src/handlers.ts:true"
    ]);
    const sent = plan.filter((request) => request.kind.startsWith("bug_") || request.kind === "timeout_inventory").length;
    assert.equal(result.incidents.reduce((sum, incident) => sum + incident.count, 0), sent);
    assert.ok(result.ignored.errorWithoutClass >= sent, "the follow-up 'request failed' lines are ignored");
    assert.ok(result.ignored.nonError > 0);
    assert.ok(!JSON.stringify(result.incidents).includes(process.cwd()), "no absolute repository path leaks");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});
