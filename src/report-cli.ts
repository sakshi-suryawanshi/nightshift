import { realpathSync } from "node:fs";
import { parseArgs } from "node:util";
import { resolveInside } from "./guards/inside.js";
import { writeMorningReport } from "./report/write.js";

const { values } = parseArgs({
  options: {
    state: { type: "string", default: ".nightshift/state" },
    "run-log": { type: "string", default: "runs/night-shift.log" },
    out: { type: "string", default: "runs" }
  }
});

const repoRoot = realpathSync(process.cwd());
const report = await writeMorningReport({
  stateDir: resolveInside(repoRoot, String(values.state)),
  runLogPath: resolveInside(repoRoot, String(values["run-log"])),
  outDir: resolveInside(repoRoot, String(values.out))
});
process.stdout.write(`${report.files.join("\n")}\n`);
