# Decisions

Short records of why the system is built this way. Each is final unless a later entry replaces it.

## 1. Code finds the facts; models only explain them

A model asked to find errors in logs will sometimes invent them. So plain code reads the logs, groups the errors and finds the file and line. The model writes prose from those facts, and code rejects any note that cites a line that does not exist.

## 2. Models run through the `claude` binary, using Haiku

There is no API key. A small Omega `ModelProvider` calls `claude -p` with lean flags that cut the per-call overhead from about 61,000 tokens to about 600. Haiku is about 16 times cheaper than Sonnet per call. `--bare` cannot be used because it skips the login.

## 3. Incidents are processed one at a time

Tirion and the agents share one subscription quota. Serial processing keeps usage predictable and makes the journal easy to reason about.

## 4. Fingerprints ignore line numbers

A fingerprint is the error class, the normalized message and the function name. A fix that shifts lines must not make the same incident look new.

## 5. The incident is journaled before the log offset advances

If the process dies between the two, a restart sees a duplicate and drops it by fingerprint. The other order would lose an incident.

## 6. A step never throws for a business failure

Omega marks a step that throws as failed, and that epoch cannot be run again. So each step catches its own failures and records `needs_human` with a reason. A rate limit is different: the step waits for the usage window to reset and tries again, so it never ends as a failure.

## 7. A lockfile, not a retry, protects against two supervisors

Omega refuses to re-run a step claimed by another driver for 10 minutes. The supervisor holds a pid lock, so when it starts it knows the previous driver is gone and can take over the interrupted step at once.

## 8. The guardrail is enforced twice

A declared `block` guardrail with no check makes Omega refuse the run. So `approval-for-external-actions` has a `pattern` built-in in the spec, which refuses merges, force pushes and pushes to `main` for the `omega` CLI. The agents the supervisor runs attach a stronger check by id (`src/guardrails/external-actions.ts`) that also requires a granted approval for any external action. A check attached by id wins over the built-in.

## 9. Models never write a number

The morning report's counts come from the journal. The Reporter agent adds one opening paragraph, and it is dropped if it mentions any number that is not a fact. The finished report is checked against the journal before it is written.

## 10. Only the `@future-agi` Omega packages

The hackathon forbids the `@omega` scope. `npm run check:omega-scope` fails the build if it appears in code, `package.json` or the lockfile.
