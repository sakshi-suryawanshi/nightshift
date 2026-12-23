import { realpathSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { resolveInside } from "./guards/inside.js";
import { buildReportFacts, runEvents } from "./report/report.js";
import { readSupervisor, renderStatus } from "./status/status.js";

const { values } = parseArgs({
  options: {
    state: { type: "string", default: ".nightshift/state" },
    "run-log": { type: "string", default: "runs/night-shift.log" }
  }
});

const repoRoot = realpathSync(process.cwd());
const stateDir = resolveInside(repoRoot, String(values.state));
const runLogPath = resolveInside(repoRoot, String(values["run-log"]));
process.stdout.write(
  renderStatus({
    now: new Date(),
    supervisor: await readSupervisor(join(stateDir, "supervisor.lock")),
    facts: await buildReportFacts({ stateDir, runLogPath }),
    events: await runEvents(runLogPath)
  })
);
