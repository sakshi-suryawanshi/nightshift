// A separate process for the pull-the-plug tests. It runs the real supervisor with fake workers and
// holds still at one step when told to, so the test can kill it there.
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FileGitHost } from "../../src/durable/git-host.js";
import { runSupervisor } from "../../src/durable/supervisor.js";

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) {
    throw new Error(`missing ${name}`);
  }
  return value;
};

const stateDir = env("STATE_DIR");
const repoRoot = env("REPO");
const markDir = env("MARK_DIR");
const holdStep = process.env.HOLD_STEP;
const holdMs = Number(process.env.HOLD_MS ?? 60_000);

const record = (call: string): void => appendFileSync(join(markDir, "calls.log"), `${call}\n`);
const hold = async (step: string): Promise<void> => {
  if (holdStep === step) {
    writeFileSync(join(markDir, `${step}.held`), "1");
    await new Promise((resolve) => setTimeout(resolve, holdMs));
  }
};

await runSupervisor({
  stateDir,
  logPath: join(repoRoot, "app.log"),
  repoRoot,
  runLogPath: join(repoRoot, "run.log"),
  once: true,
  handleSignals: true,
  host: new FileGitHost(join(markDir, "prs"), { afterCreate: () => hold("open_pr") }),
  workers: {
    async triage(incident) {
      record("triage");
      return { status: "ok", data: { note: `note for ${incident.function}` } };
    },
    async fix(incident) {
      record("fix");
      await hold("fix");
      return { status: "ok", data: { branch: `agent/${incident.fingerprint}`, summary: "draft" } };
    },
    async sonarGate() {
      record("sonar");
      return { status: "ok", data: { gate: "PASSED" } };
    }
  }
});
