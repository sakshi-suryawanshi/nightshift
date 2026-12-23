# Feedback form answers (Tirion and Omega)

The form asks what worked, what broke and what is missing. Written from what happened while building Nightshift. Copy and paste.

## Tirion: what worked

Headless mode was the best part. `tirion --prompt "..." --mode build --format result-json --prompt-permission-mode fail-on-ask --no-subagents` ran with no prompts, exited 0, and printed JSON I could parse (`outcome.status`, `exit_code`, `final_text`, token usage). My Fixer agent used it to fix a real incident from a log: Tirion wrote a failing test first, ran it, made the fix, and ran the suite again. That took 11 to 48 seconds and cost about $0.09 per fix. I ran it on 4 incidents in rehearsal and 3 incidents overnight, in a throwaway git worktree, and the fixes were small and correct (one line each). The plan-first, then-build flow kept a 9-step build on track. The permission model (`fail-on-ask`, `--allow-tool`, `--max-model-requests`) made it safe to call from another program. The note that Tirion slowed commands down under memory pressure was useful.

## Tirion: what broke

1. Headless Tirion failed in a restricted environment with `could not create ~/.tirion/workspaces/...: Operation not permitted`. The message is clear, but there was no supported way to point a headless run at another state folder without copying my login into it.
2. `tirion --prompt` left a background process running after it exited (`tirion service run ...`). A supervisor that runs Tirion hundreds of times has to know to ignore it.
3. Vortex (Tirion's SonarQube checks) was off by default (`tirion vortex status` said "Vortex is off"). Turning it on needs a token and a project, and I could not find a headless way to do that, so I did not use it. My agents read the SonarQube Cloud API for the pull request instead.
4. The provider failed several times with "Claude Code stopped before it answered, gave up after 5 reconnect attempts". The message gives no cause (network, rate limit or the service), so I could not tell what to do. Retrying worked.
5. In the desktop app, `apply_patch` on an existing file wanted a read of the file first, and the permission layer sometimes held a command ("Auto held try 1 of 3") that it allowed when I split it into two commands. It was hard to predict.
6. Deleting a branch printed a warning that it could not write `.git/config`, even though the branch was deleted. It looked like a failure.

## Tirion: what is missing

- A documented headless mode for sandboxed or CI use: a `TIRION_HOME` that works with an existing login, and a flag that exits without starting a background service.
- A one-command way to enable Vortex headlessly, for example `tirion --prompt --sonar-token-env SONAR_TOKEN`, with the findings in `result-json`.
- A cost and token total per run in the result JSON that is easy to sum. It is there, but nested.
- Omega's recipe 52 (coding agent as a worker) is linked from the hackathon page, but `examples/cookbook/52-coding-agent-worker` returned 404 for me. A short guide on running Tirion as a worker for another agent framework would help a lot.

## Omega: what worked

The durable-task journal is the reason this project works. I killed the process with `kill -9` in the middle of a step, and the restart replayed the finished steps from the journal with no new model call, and ran only the interrupted step again. This worked in an automated test, in a rehearsal with real models, and once for real in the overnight run. `FileOmegaDurableTaskJournalStore` also survived a torn last line from a kill. Idempotency keys made it easy to design a step that opens a pull request only once. The `ModelProvider` interface is small: a provider that runs the local `claude` binary was about 150 lines, with backoff for rate limits. Guardrails attached by id (`guardrailChecks`) at the `tool_call` stage let me block merges and pushes to `main` in code. The CLI (`omega validate`, `omega eval`, `omega framework check`, `omega simulate`) was quick for checking the project.

## Omega: what broke

1. After a kill, a plain restart does not resume. The killed step stays claimed for 10 minutes (`claimLeaseMs` default 600000) and the epoch reports failed until `takeOverStepIds` is passed. I only found this by reading the type definitions. A step that throws is also recorded as failed, and then the epoch cannot be run again, so I had to catch every business failure and return it as a result instead.
2. `omega init` generates files that contain the forbidden `@omega` scope: `.omega/framework/.../omega.framework.json` has `"source": "@omega/core/framework"`. The hackathon rules say never to use that scope, so a repo guard I wrote flagged the generated file.
3. A guardrail declared with severity `block` and no check makes `omega eval` fail every case with "declares block guardrail ... with no check". The CLI cannot load a check by id, so I had to use the `pattern` built-in for the CLI and a separate check by id in my own process.
4. The framework manifest stores a fingerprint for each file. Any edit to `omega.agent.json` breaks `omega framework check` until the fingerprints are updated, and `omega framework bundle` writes different file names, so I edited the hashes by hand.
5. A model call that throws on a rate limit marks the step failed. There is no built-in way to wait for the window to reset and retry, so I wrote backoff and a wait-and-retry layer.
6. Omega's Anthropic provider needs an API key. A Claude subscription works only through `omega code-worker --provider claude-code`, so I wrote a custom provider that runs `claude -p`.
7. The scaffolded evals only check that the output contains `Echo:`, so they pass without testing anything, and the scaffold stubs the CLI worker's tools (the worker cannot run your own tool code).

## Omega: what is missing

- A startup helper such as `recoverStaleClaims()` that takes over steps whose owner process is gone (a pid or heartbeat), instead of a 10-minute lease.
- A provider wrapper that waits out rate limits and retries instead of failing the step.
- `omega framework refresh` to recompute fingerprints after an edit.
- A way to give the CLI a guardrail check module, for example `--guardrail-module ./checks.js`.
- A cookbook that is kept in step with the package scope, and a recipe for "agent calls a coding agent and a quality gate before opening a pull request".

## Overall

Building with Tirion and running on Omega fit together well for this kind of job. Tirion makes a small, tested change, and Omega's journal makes the work survive a crash. The biggest gaps are resuming after a hard kill (Omega) and running headlessly inside a sandbox (Tirion). Both are fixable with small additions.

## Short version (if the form has a single small box)

Worked: Tirion headless (`--prompt`, `fail-on-ask`, result JSON) fixed real bugs with a failing test first, about $0.09 each. Omega's durable journal replayed finished steps after `kill -9`. Broke: a plain Omega restart refuses the killed step for 10 minutes unless `takeOverStepIds` is passed; `omega init` generates a file with the forbidden `@omega` scope; headless Tirion needs write access to `~/.tirion` and leaves a background process. Missing: Tirion headless Vortex and a state-folder flag; Omega stale-claim recovery, rate-limit-aware providers and a fingerprint refresh command.
