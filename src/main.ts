import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createFixer } from "./agents/fixer.js";
import { spawnExec } from "./agents/exec.js";
import { GhHost } from "./agents/gh-host.js";
import { createTirionRunner } from "./agents/tirion-runner.js";
import { createAgentRunner } from "./agents/omega-agent.js";
import { createWorkers } from "./agents/workers.js";
import { REPORTER_INSTRUCTIONS } from "./report/reporter.js";
import { writeMorningReport } from "./report/write.js";
import { FileGitHost } from "./durable/git-host.js";
import { resolveInside } from "./guards/inside.js";
import { RunLog } from "./durable/run-log.js";
import { runSupervisor } from "./durable/supervisor.js";
import { CallBudget, ClaudeCliProvider } from "./model/claude-cli-provider.js";

const { values } = parseArgs({
  options: {
    log: { type: "string", default: "runs/demo/app.log" },
    state: { type: "string", default: ".nightshift/state" },
    "run-log": { type: "string", default: "runs/night-shift.log" },
    "dry-run": { type: "boolean", default: false },
    once: { type: "boolean", default: false },
    hours: { type: "string" },
    out: { type: "string", default: "runs" },
    poll: { type: "string", default: "30" },
    "max-calls-per-hour": { type: "string", default: "60" },
    model: { type: "string", default: "haiku" }
  }
});

const repoRoot = realpathSync(process.cwd());
const stateDir = resolveInside(repoRoot, String(values.state));
mkdirSync(stateDir, { recursive: true });

// The nightly PR cap counts PRs created since the night began. The start time is saved, so a restart after a
// stop keeps the same night, and PRs from earlier runs (for example rehearsals) never use up tonight's cap.
const startFile = join(stateDir, "night-started-at.txt");
if (!existsSync(startFile)) {
  writeFileSync(startFile, new Date().toISOString());
}
const nightStart = readFileSync(startFile, "utf8").trim();

const provider = new ClaudeCliProvider({ model: String(values.model), budget: new CallBudget(Number(values["max-calls-per-hour"])) });
const host = values["dry-run"]
  ? new FileGitHost(join(stateDir, "dry-run-prs"))
  : new GhHost(spawnExec, { repoRoot, since: nightStart });
const fixer = createFixer({
  repoRoot,
  worktreeRoot: join(tmpdir(), "nightshift-worktrees"),
  baseRef: "main",
  exec: spawnExec,
  tirion: createTirionRunner(spawnExec, { model: process.env.TIRION_MODEL }),
  testCommand: ["npm", "test"],
  newTestCommand: ["node", "--import", "tsx", "--test"]
});
const workers = createWorkers({
  provider,
  fixer,
  host,
  repoRoot,
  sonar: {
    projectKey: process.env.SONAR_PROJECT_KEY ?? "sakshi-suryawanshi_nightshift",
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    fetchJson: async (url) => {
      const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return response.json();
    }
  }
});

const deadline = values.hours ? Date.now() + Number(values.hours) * 3_600_000 : Infinity;
let stop = false;
// The first signal stops after the current pass, so the morning report is written. A second one forces an exit;
// the stale lock it leaves is taken over on the next start.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (stop) {
      provider.killChildren();
      process.exit(130);
    }
    stop = true;
  });
}

const summary = await runSupervisor({
  stateDir,
  logPath: resolveInside(repoRoot, String(values.log)),
  repoRoot,
  runLogPath: resolveInside(repoRoot, String(values["run-log"])),
  workers,
  host,
  once: values.once,
  pollMs: Number(values.poll) * 1000,
  shouldStop: () => stop || Date.now() >= deadline,
  cleanup: () => provider.killChildren()
});
process.stdout.write(`${JSON.stringify(summary)}\n`);

const reporter = createAgentRunner(provider, { id: "reporter", name: "Reporter", instructions: REPORTER_INSTRUCTIONS }, repoRoot);
const report = await writeMorningReport({
  stateDir,
  runLogPath: resolveInside(repoRoot, String(values["run-log"])),
  outDir: resolveInside(repoRoot, String(values.out)),
  ask: reporter
});
provider.killChildren();
await new RunLog(resolveInside(repoRoot, String(values["run-log"])), { repoRoot }).append("model_stats", { ...provider.stats });
process.stdout.write(`${report.files.join("\n")}\n`);
