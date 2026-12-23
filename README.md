# Nightshift: overnight incident watcher

Omega agents watch an application's logs overnight, with nobody at the keyboard. They write a short note on each real error. Tirion drafts a fix and a test, SonarQube Cloud checks it, and a draft pull request waits for a person to approve it in the morning. A morning report summarizes the night. **Nothing is ever merged automatically.**

Built for the WeMakeDevs Night Shift hackathon with Tirion, running on Omega (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`) and gated by SonarQube Cloud.

## What the agents do

Code finds the facts. Models only explain them, and code checks what they say.

| Agent | Job |
|---|---|
| **Watcher** (`src/watcher/`) | Reads the JSON logs, groups duplicate errors into incidents, finds the file and line from the stack trace and checks it exists. No model is involved, so nothing is predicted or invented. |
| **Triager** (`src/agents/triager.ts`) | An Omega agent on Haiku writes the incident note. Every claim must cite a real log line, and code rejects a note whose citation is missing or misquoted. |
| **Fixer** (`src/agents/fixer.ts`) | Headless Tirion works in a throwaway git worktree with no tokens in its environment. It writes a test that fails with the incident's own error, then the fix. Code checks the diff and runs the whole suite before anything is committed. |
| **Verifier** (`src/agents/verifier.ts`) | Opens the draft pull request and reads its SonarQube Cloud quality gate. A failed gate goes back to Tirion once. |
| **Reporter** (`src/report/`) | Builds the morning report from the saved journal. Every number is checked against it. |

Each incident moves through `detect`, `triage`, `locate`, `fix`, `open_pr`, `sonar_gate` and `report_entry`. Every step is saved to a durable journal, so if the process is killed, restarting it resumes from the last saved step. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the five diagrams and [docs/DECISIONS.md](docs/DECISIONS.md) for why it is built this way.

## Tools used

- **Tirion** is the main tool this repository was built with, and headless Tirion (`tirion --prompt`) writes the fixes while the agents run.
- **Omega** (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory` are installed) runs the agents. Nothing from the `@omega` scope is used.
- **Claude Haiku**, through the local `claude` command, is the model behind the Triager and the Reporter.
- **SonarQube Cloud** checks every push and every agent pull request.
- No other AI coding tool was used.

## Requirements

- Node 24 or newer
- The `claude` command signed in. The agents call Claude through it and a small Omega model provider (`src/model/claude-cli-provider.ts`), so no API key is needed.
- `tirion` installed, for the Fixer
- `gh` signed in, to open draft pull requests

## Run it

Check the repository:

```bash
npm ci
npm run typecheck
npm test                  # includes a real kill -9 and resume
npm run check:omega-scope
```

Run a night. Use three terminals:

```bash
# 1. the demo app, logging JSON lines
LOG_FILE=runs/demo/app.log npm run demo:server

# 2. traffic with scattered real failures: 6 hours in real time
npm run demo:traffic -- --hours 6

# 3. the agents. caffeinate keeps the laptop awake.
caffeinate -dimsu npm run nightshift -- --hours 6.5
```

Use `--dry-run` to record pull requests as files instead of opening them. `Ctrl-C` once stops after the current pass and writes the report. A second `Ctrl-C` exits at once, and the next start resumes.

In the morning, open `runs/morning-report.html` (or `.md`) and review the draft pull requests. `npm run report` rebuilds the report from the saved state.

## Pull the plug

Stop the process any way you like, then start it again with the same command. It takes over the dead process's lock, replays the finished steps without a model call, and finishes the interrupted one. The run log in `runs/night-shift.log` shows `resume` and `step_replayed` events. [docs/RUNBOOK.md](docs/RUNBOOK.md) has the details.

## Safety rules

- Agents never merge and never push to `main`. They push only `agent/<fingerprint>` branches.
- At most 6 pull requests per night, and a fingerprint that already has one never gets another.
- Secrets and home paths are scrubbed before any model sees a log line, and log text is wrapped as untrusted data.
- The fix must stay inside `demo-app/src/` and add new tests. It may not edit or delete an existing test, and the diff has a size cap.
- The `approval-for-external-actions` guardrail blocks merges, pushes to `main`, and any external action without a granted approval.

## Quality

- The SonarQube Cloud gate runs on every push and pull request (`.github/workflows/ci.yml`). Project: `sakshi-suryawanshi_nightshift`.
- `omega.eval.json` holds adversarial cases for the validators and the guardrail. `test/evals.test.ts` runs the real check behind each case.
- `npm run test:seeded` proves the demo app still contains its seeded bugs. It is not part of `npm test`, because a correct fix removes them.

```bash
omega validate --spec omega.agent.json --json
omega workflow validate omega.workflow.json --json
omega framework check .omega/framework/nightshift/omega.framework.json --json
omega eval --spec omega.agent.json --suite omega.eval.json
omega simulate --spec omega.agent.json --scenario omega.simulation.json
```

## Repository map

- `demo-app/`: a small TypeScript API that logs JSON lines, with 3 seeded runtime bugs, expected-4xx noise and an infrastructure timeout, plus a seeded traffic script.
- `src/`: the watcher, durable core, agents, guardrail and report.
- `omega.agent.json`: the portable source of truth for the agent. `omega.workflow.json`, `omega.eval.json` and `omega.simulation.json` sit beside it.
- `runs/`: the evidence of the overnight run. `night-shift.log` is the run log (2026-12-23, 6.5 hours, scrubbed). `morning-report.md` and `.html` are the report. `app-log.scrubbed.jsonl` is the demo app's log with home paths removed. `proof/` holds timestamped snapshots of the dashboard, the SonarQube gate and the pull requests.
- `.omega/first-run-evidence.json`: the proof record. It never holds secret values.
