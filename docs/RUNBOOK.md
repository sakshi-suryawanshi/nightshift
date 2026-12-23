# Runbook

How to start, stop and recover the overnight run.

## Check the repo is healthy

```bash
npm ci
npm run typecheck
npm test
npm run check:scaffold
npm run check:omega-scope
```

## Run the demo app and its traffic

```bash
LOG_FILE=runs/demo/app.log npm run demo:server
npm run demo:traffic -- --hours 6 --speed 1      # real time
npm run demo:traffic -- --hours 0.1 --speed 60   # accelerated
```

## SonarQube Cloud

Project `sakshi-suryawanshi_nightshift` in organization `sakshi-suryawanshi`. CI runs the scan with the `SONAR_TOKEN` repository secret. Automatic Analysis must be off, because CI does the scan.

## Start the night

Use three terminals from the repository root.

```bash
LOG_FILE=runs/demo/app.log npm run demo:server
npm run demo:traffic -- --hours 6
caffeinate -dimsu npm run nightshift -- --hours 6.5
```

Before you leave: plug the laptop in, keep the lid open, and check that `claude`, `tirion` and `gh` are signed in. `--hours 6.5` makes the agents stop after 6.5 hours and write the morning report. Without it they run until you press `Ctrl-C`.

After a reboot, run the same three commands. The agents resume from the saved state.

## Morning

The agents write `runs/morning-report.md` and `runs/morning-report.html` when they stop. `npm run report` rebuilds them from the saved state. Review each draft pull request, and merge or close it yourself. The agents never merge.

## State files

The supervisor keeps everything it needs to resume in one state directory:

| File | What it holds |
|---|---|
| `journal.jsonl` | One record per step per incident (Omega durable-task journal). |
| `incidents.jsonl` | Every incident found, written before the log offset advances. |
| `tail-state.json` | Where the log reader stopped. Saved after the incidents above. |
| `supervisor.lock` | The pid of the running supervisor. |

The human-readable record of what happened is the run log (JSON lines, scrubbed, size-capped), for example `runs/night-shift.log`.

## Pull the plug

1. Stop the process any way you like: `kill -9 <pid>`, close the lid, pull the cable.
2. Start it again with the same state directory.
3. The restart finds the dead pid in `supervisor.lock` and takes the lock over. It logs `supervisor_start` with `tookOverStaleLockFrom`.
4. For each unfinished incident it logs `resume`, listing the `finishedSteps` and the `interruptedSteps`. Finished steps are logged as `step_replayed` and cost no model call. The interrupted step runs again.
5. An interrupted `open_pr` step looks for an existing pull request for the incident first, so a kill never leaves two.

`npm test` proves this with a real `kill -9` of a separate process (`test/pull-the-plug.test.ts`).

## Stop cleanly

`SIGINT` or `SIGTERM` releases the lock, stops any `claude` process the supervisor started, and exits. The next start resumes the same step.

## Troubleshooting

- **"another supervisor (pid N) holds ..."**: a supervisor is already running. Stop it first. If nothing is running, a reboot may have given that pid to another program: delete `supervisor.lock` and start again.
- **Rate limit**: the provider backs off, and if the limit lasts, the step waits for the usage window to reset and tries again. The run log shows `rate_limit_wait`. After the maximum number of waits the incident ends as `needs_human`. The journal never records a failed step, so the incident stays runnable.
- **Journal cut off mid-line**: a kill during a write can leave half a line. It is skipped on read. Nothing to do.
- **Leftover `claude` processes**: the supervisor kills the ones it started on exit. After a `kill -9` they can survive for a few seconds. `pkill -f "claude -p"` removes them.
