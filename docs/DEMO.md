# Demo video guide (3 minutes or less)

Every shot below uses a command or page that already exists. Record the screen while you run it.
Nothing here needs the agents to be touched.

## Commands for the shots

| Command | What it shows |
|---|---|
| `npm run status` | A dashboard of the night: supervisor up time, incidents, draft PRs, gate results, resumes. |
| `npm run demo:plug` | A 20-second pull-the-plug test with `kill -9` and the resume. Uses no model quota. |
| `npm run proof` | Saves a timestamped evidence folder under `runs/proof/`. |
| `tail -f runs/night-shift.log` | The agents' step-by-step log. |
| `open runs/morning-report.html` | The morning report, once the run has finished. |

## Shot list

### 0:00 to 0:40. Tirion building
- Show the Tirion session scrolling back through the build: the plan, the nine gated steps, the tests passing.
- Run `git log --oneline` to show the commits Tirion made.
- Open pull request #1 on GitHub. It was written by headless Tirion: the new test, the one-line fix and the green SonarQube check.
- Say: "Tirion built this repo, and Tirion also writes the fixes while the agents run."

### 0:40 to 1:30. Agents working, then the morning report
- Run `npm run status` and let the dashboard fill the screen.
- Show `runs/night-shift.log` with the steps `detect`, `triage`, `locate`, `fix`, `open_pr`, `sonar_gate`, `report_entry`.
- Open an open draft PR on GitHub. Point at the SonarQube Cloud check.
- Open `runs/morning-report.html`. Point at the opening paragraph and the "Needs your attention" list.
- Say: "Code found the facts. The model only explained them, and every number in the report is checked against the journal."

### 1:30 to 2:30. Pull the plug
- Run `npm run demo:plug` and let it play.
- The beats on screen: the journal with three steps saved, `kill -9`, the journal after the kill, the restart, the `resume` and `step_replayed` lines, and the closing result line.
- If you did a real kill during the overnight run, show its `resume` event in `runs/night-shift.log` as well.
- Say: "Finished steps replay with no new model call. Only the interrupted step runs again."

### 2:30 to 3:00. The SonarQube gate
- Open the SonarQube Cloud project `sakshi-suryawanshi_nightshift`: the main branch gate is green.
- Open a pull request analysis, also green.
- Say: "Nothing merges until a person approves it. The gate runs on every fix the agents propose."

## Capture checklist

- [ ] Screen-record `npm run demo:plug` (20 seconds).
- [ ] Screen-record `npm run status` at two different times of the run.
- [ ] Screenshot an open draft PR with its green SonarQube check.
- [ ] Screenshot the SonarQube Cloud gate on `main`.
- [ ] Screenshot `runs/morning-report.html` after the run ends.
- [ ] Run `npm run proof` once during the run and once after it. Commit `runs/proof/`.

## What the evidence proves

| Claim | Where to see it |
|---|---|
| It ran unattended for at least 6 hours | First and last timestamps in `runs/night-shift.log`, and the "Run window" line of the report. |
| Real errors only | The watcher reads the log with plain code. `src/watcher/` has no model call. |
| The fix really reproduces the bug | `reproduced` in the `fix` step result: the new test failed with the incident's own error on the original code. |
| Nothing is merged | Every PR is a draft. There is no merge call in `src/`. |
| Pull-the-plug works | `npm run demo:plug`, and `test/pull-the-plug.test.ts` which runs a real `kill -9`. |
