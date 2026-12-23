# Nightshift: overnight incident watcher

Omega agents watch a demo app's logs overnight, with nobody at the keyboard. They write a short note on each real error. Tirion drafts a fix and a test, SonarQube Cloud checks it, and a draft pull request waits for a person to approve it in the morning. A morning report summarizes the night. Nothing is ever merged automatically.

> **Status:** under construction for the WeMakeDevs Night Shift hackathon. Sections marked *(planned)* are not built yet. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design and [docs/DECISIONS.md](docs/DECISIONS.md) for why.

## How it works

Code finds the facts. Models only explain them, and code checks what they say.

1. **Watcher** (`src/watcher/`): reads the JSON logs, groups duplicate errors into incidents and finds the file and line from the stack trace. No model is involved.
2. **Triager** *(planned)*: an Omega agent writes the incident note from those facts, citing log lines.
3. **Fixer** *(planned)*: Tirion works in an isolated git worktree. It writes a test that fails the way the incident did, then the fix, and a draft PR is opened.
4. **Verifier** *(planned)*: reads the SonarQube Cloud quality gate for that PR.
5. **Reporter** *(planned)*: writes the morning report from the saved journal.

Every step is saved to a durable journal. If the process is killed, restarting it resumes from the last saved step.

## What exists today

- `demo-app/`: a small TypeScript API that logs JSON lines, with 3 seeded runtime bugs, expected-4xx noise and an infrastructure timeout.
- `demo-app/src/traffic.ts`: a seeded traffic script that runs in real time or accelerated.
- `src/watcher/`: the watcher. A log tailer with a saved offset that survives rotation and truncation, a secret and home-path scrubber, error fingerprinting, grouping, and the `watch_logs` Omega tool.
- `src/durable/`: the durable core. A supervisor with a single-instance lock, one Omega durable-task epoch per incident (`detect`, `triage`, `locate`, `fix`, `open_pr`, `sonar_gate`, `report_entry`), a scrubbed run log, and idempotent draft-PR creation. `npm test` kills it with `kill -9` and checks that it resumes.
- `src/model/claude-cli-provider.ts`: an Omega model provider that runs the local `claude` binary, with rate-limit backoff and an hourly call budget.
- `tools.ts`, `skills.ts`: the Omega tools and skill the agent declares in `omega.agent.json`.
- `src/guards/omega-scope.ts`: a check that fails if anything from the forbidden `@omega` package scope is used.

## Run it

Requires Node 24 or newer.

```bash
npm ci
npm test                 # unit tests
npm run test:coverage    # tests plus coverage/lcov.info for SonarQube Cloud
npm run typecheck
npm run check:scaffold   # no generated stubs left
npm run check:omega-scope
```

Try the demo app and its traffic:

```bash
LOG_FILE=runs/demo/app.log npm run demo:server
npm run demo:traffic -- --hours 0.1 --speed 60   # in another terminal
```

## Models

Agents call Claude through the local `claude` binary and a small Omega `ModelProvider` *(planned)*, so no API key is needed. Only `@future-agi/omega-core`, `@future-agi/omega-sdk` and `@future-agi/omega-memory` are used.

## Safety rules

- Agents never merge and never push to `main`.
- At most 6 pull requests per night.
- Secrets and home paths are scrubbed before any model sees a log line.
- External actions wait for a person.

## Omega project files

- `omega.agent.json`: the portable source of truth for the agent.
- `omega.workflow.json`, `omega.eval.json`, `omega.simulation.json`: workflow, evals and rehearsal.
- `omega.capabilities.json`: declares the tools and skills the spec references.
- `.omega/first-run.json`, `.omega/first-run-evidence.json`: the first-run proof record. It never holds secret values.

```bash
omega validate --spec omega.agent.json --json
omega workflow validate omega.workflow.json --json
omega framework check .omega/framework/nightshift/omega.framework.json --json
```
