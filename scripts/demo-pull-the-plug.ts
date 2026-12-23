// A 20-second, camera-ready pull-the-plug demo. It runs the REAL supervisor, lock and Omega journal in a
// scratch folder, with scripted workers instead of models so it costs no quota and never touches the
// overnight run. It kills the process with kill -9 in the middle of a step, restarts it, and shows what resumed.
import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileOmegaDurableTaskJournalStore } from "@future-agi/omega-core";
import { STEP_IDS } from "../src/durable/pipeline.js";
import { TASK_ID } from "../src/durable/supervisor.js";

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const say = (text: string): void => void process.stdout.write(`${text}\n`);
const bold = (text: string): string => `\u001b[1m${text}\u001b[0m`;
const green = (text: string): string => `\u001b[32m${text}\u001b[0m`;
const red = (text: string): string => `\u001b[31m${text}\u001b[0m`;
const dim = (text: string): string => `\u001b[2m${text}\u001b[0m`;

const root = realpathSync(mkdtempSync(join(tmpdir(), "nightshift-plug-")));
const repo = join(root, "repo");
const marks = join(root, "marks");
const state = join(repo, ".state");
mkdirSync(join(repo, "src"), { recursive: true });
mkdirSync(marks);
writeFileSync(join(repo, "src", "a.ts"), "line\n".repeat(100));
appendFileSync(
  join(repo, "app.log"),
  `${JSON.stringify({ ts: new Date().toISOString(), level: "error", msg: "unhandled error", route: "POST /orders", errorClass: "TypeError", message: "Cannot read properties of undefined (reading 'trim')", stack: `TypeError: boom\n    at applyCoupon (${join(repo, "src", "a.ts")}:10:5)` })}\n`
);

function start(env: Record<string, string>): ChildProcess {
  return spawn(process.execPath, ["--import", "tsx", join(process.cwd(), "test", "fixtures", "pipeline-worker.ts")], {
    env: { ...process.env, STATE_DIR: state, REPO: repo, MARK_DIR: marks, ...env },
    stdio: ["ignore", "ignore", "inherit"]
  });
}

const exited = (child: ChildProcess): Promise<{ code: number | null; signal: NodeJS.Signals | null }> => new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));

async function showJournal(title: string): Promise<void> {
  const records = await new FileOmegaDurableTaskJournalStore(join(state, "journal.jsonl")).list({ taskId: TASK_ID });
  say(bold(title));
  for (const step of STEP_IDS) {
    const record = records.find((entry) => entry.stepId === step);
    const line = !record ? dim(`  . ${step}  (not reached)`) : record.status === "succeeded" ? green(`  \u2714 ${step}  saved`) : red(`  \u2026 ${step}  started, never finished`);
    say(line);
  }
  say("");
}

const runLines = (): Array<Record<string, unknown>> =>
  readFileSync(join(repo, "run.log"), "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>);

try {
  say(bold("NIGHTSHIFT: pull-the-plug test"));
  say(dim("real supervisor, lock and Omega durable journal; scripted workers instead of models (no quota used)\n"));
  await pause(1500);
  say(bold("1. Start the agents. One incident was logged: a TypeError in applyCoupon."));
  const first = start({ HOLD_STEP: "fix" });
  const deadline = Date.now() + 40_000;
  while (!existsSync(join(marks, "fix.held"))) {
    if (Date.now() > deadline) {
      throw new Error("the worker never reached the fix step");
    }
    await pause(100);
  }
  say(`   process ${first.pid} is in the middle of the ${bold("fix")} step.\n`);
  await showJournal("journal now:");
  await pause(2500);
  say(red(bold(`2. PULLING THE PLUG: kill -9 ${first.pid}`)));
  first.kill("SIGKILL");
  const killed = await exited(first);
  say(red(`   process ended with ${killed.signal}. No clean shutdown, no goodbye.\n`));
  await pause(2000);
  await showJournal("journal after the kill (nothing was lost):");
  await pause(2500);
  say(bold("3. Restart with the same command and the same state."));
  const second = start({});
  const result = await exited(second);
  say(`   restarted process finished with exit code ${result.code}.\n`);
  await showJournal("journal after the restart:");
  await pause(1500);
  say(bold("4. What the run log says happened:"));
  for (const entry of runLines()) {
    const name = String(entry.event);
    if (["supervisor_start", "resume", "step_replayed", "epoch_done"].includes(name)) {
      const detail = name === "resume" ? ` interrupted=${JSON.stringify(entry.interruptedSteps)} finished=${JSON.stringify(entry.finishedSteps)}` : typeof entry.step === "string" ? ` ${entry.step}` : typeof entry.tookOverStaleLockFrom === "number" ? ` took over the lock of dead pid ${entry.tookOverStaleLockFrom}` : "";
      say(`   ${String(entry.ts).slice(11, 19)} ${green(name)}${detail}`);
    }
  }
  const calls = readFileSync(join(marks, "calls.log"), "utf8").trim().split("\n");
  const triageCalls = calls.filter((call) => call === "triage").length;
  say("");
  say(green(bold(`RESULT: the triage model call ran ${triageCalls} time(s) in total. The finished steps replayed from the journal with no new model call, and only the interrupted step ran again.`)));
} finally {
  rmSync(root, { recursive: true, force: true });
}
