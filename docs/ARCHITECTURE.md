# Architecture

Nightshift watches an application's logs overnight, with nobody at the keyboard. Omega agents explain what went wrong, Tirion drafts a fix and a test, SonarQube Cloud checks the result, and a draft pull request waits for a person. Nothing is ever merged automatically.

## Principle

Code finds the facts. Models explain them. Code validates what the models say.

- The log is read, grouped and located by plain code, so an incident is never invented.
- A model sees only the grouped facts, wrapped as data, and every claim it makes must cite a real log line.
- A fix is accepted only when code has watched its new test fail with the incident's own error and then pass.

## Components

| Component | Source | Runs on | Job |
|---|---|---|---|
| Watcher | `src/watcher/` | Code, also exposed as the Omega tool `watch_logs` | Reads new log lines, fingerprints errors, groups duplicates, finds file and line, scrubs secrets. |
| Triager | `src/agents/triager.ts` | Omega agent on Haiku | Writes the incident note. A validator rejects missing or misquoted citations. |
| Fixer | `src/agents/fixer.ts` | Headless Tirion in a throwaway git worktree | Writes a reproducing test and a fix. Code checks the diff and runs the tests. |
| Verifier | `src/agents/verifier.ts` | Code reading the SonarQube Cloud API | Polls the pull request's quality gate, and gives the Fixer one chance to repair a failed gate. |
| Reporter | `src/report/` | Code, plus an Omega agent for one paragraph | Builds the morning report from the journal. Every number is checked against it. |
| Supervisor | `src/durable/supervisor.ts` | Omega durable tasks | Runs one durable epoch per incident, holds the lock, resumes after a stop. |
| Guardrail | `src/guardrails/external-actions.ts` | Omega guardrail check | Blocks any external action without a granted approval, and any merge. |

The Omega project files at the repository root (`omega.agent.json`, `omega.workflow.json`, `omega.eval.json`, `omega.simulation.json`) describe the agent portably. `omega.agent.json` is the source of truth.

## Per-incident steps

Each incident is one durable epoch with these steps, in order: `detect`, `triage`, `locate`, `fix`, `open_pr`, `sonar_gate`, `report_entry`.

A step never throws for a business failure. It records `needs_human` with a reason, and every later step is then skipped. The final state of an incident is one of `pr_opened_gate_passed`, `pr_opened_gate_failed` or `needs_human`.

## Diagram 1: components

```mermaid
flowchart LR
  app["Demo app"] -->|"JSON log lines"| log[("app.log")]
  log --> watcher["Watcher: code"]
  watcher -->|"incidents"| supervisor["Supervisor"]
  supervisor --> journal[("Durable journal")]
  supervisor --> triager["Triager: Omega agent, Haiku"]
  supervisor --> fixer["Fixer: Tirion in a worktree"]
  fixer -->|"agent branch"| github["GitHub draft PR"]
  github -->|"scan"| sonar["SonarQube Cloud"]
  sonar -->|"quality gate"| verifier["Verifier"]
  supervisor --> verifier
  journal --> reporter["Reporter"]
  reporter --> report["Morning report"]
  report --> person(("A person approves in the morning"))
  github --> person
```

## Diagram 2: one incident as a state machine

```mermaid
stateDiagram-v2
  [*] --> detect
  detect --> triage
  triage --> locate
  locate --> fix
  fix --> open_pr
  open_pr --> sonar_gate
  sonar_gate --> report_entry
  report_entry --> pr_opened_gate_passed
  report_entry --> pr_opened_gate_failed
  report_entry --> needs_human
  triage --> needs_human: note failed validation
  locate --> needs_human: infrastructure or unverified location
  fix --> needs_human: guard or tests rejected the change
  open_pr --> needs_human: nightly cap or push failed
  sonar_gate --> needs_human: no gate result in time
  pr_opened_gate_passed --> [*]
  pr_opened_gate_failed --> [*]
  needs_human --> [*]
```

When an earlier step ends in `needs_human`, the later steps are recorded as skipped, and `report_entry` still runs so the morning report shows it.

## Diagram 3: one incident from log line to draft pull request

```mermaid
sequenceDiagram
  participant Log as app.log
  participant W as Watcher
  participant S as Supervisor
  participant J as Journal
  participant T as Triager
  participant F as Fixer with Tirion
  participant G as GitHub
  participant Q as SonarQube Cloud
  Log->>W: new error lines
  W->>S: grouped incident with file and line
  S->>J: save the incident, then advance the log offset
  S->>J: step detect
  S->>T: facts wrapped as untrusted data
  T-->>S: note with citations, validated by code
  S->>J: step triage
  S->>J: step locate
  S->>F: fix prompt, log text wrapped as data
  F-->>S: new test and a fix in a worktree
  Note over S,F: code checks the allowlist, the diff size, that the test fails on the original code with the incident's error, and that the suite passes
  S->>J: step fix
  S->>G: push agent branch, open draft PR
  S->>J: step open_pr
  G->>Q: CI scan of the pull request
  S->>Q: poll the quality gate
  Q-->>S: gate result
  S->>J: step sonar_gate
  S->>J: step report_entry
```

## Diagram 4: durability and resume

```mermaid
flowchart TD
  start(["Process starts"]) --> lock{"Lock held by a live process?"}
  lock -->|"yes"| refuse["Refuse to start"]
  lock -->|"no, or the holder is dead"| take["Take the lock"]
  take --> scan["Scan new log lines"]
  scan --> save["Save incidents, then the log offset"]
  save --> pending{"Incident without a finished report_entry?"}
  pending -->|"no"| wait["Wait and scan again"]
  wait --> scan
  pending -->|"yes"| read["Read the journal for that incident"]
  read --> replay["Finished steps replay with no model call"]
  replay --> takeover["Steps left started are taken over: takeOverStepIds"]
  takeover --> run["Run the remaining steps"]
  run --> pending
  killed(["kill -9 or power loss"]) -.->|"stale lock, torn last line"| start
```

A step that was running when the process died is journaled as started and never finished. Because the supervisor holds a lock, it knows the previous driver is gone and takes that step over at once. Without that, Omega would refuse the step for ten minutes.

## Diagram 5: trust boundaries

```mermaid
flowchart LR
  subgraph untrusted["Untrusted"]
    logs["Log text can contain attacker instructions"]
  end
  subgraph code["Trusted code"]
    watcher["Watcher and scrubber"]
    wrap["Wrap as data and scrub secrets"]
    guard["Change guard and tests"]
    gr["External-action guardrail"]
  end
  subgraph models["Models: advice only"]
    triager["Triager and Reporter"]
    tirion["Tirion in a credential-free worktree"]
  end
  subgraph human["Human"]
    approve["Reviews and merges a draft PR"]
  end
  logs --> watcher --> wrap --> triager
  wrap --> tirion
  triager -->|"validated note"| guard
  tirion -->|"diff"| guard
  guard -->|"agent branch only"| gr
  gr -->|"draft PR, never a merge"| approve
```

What each boundary enforces:

- Log text is scrubbed of secrets and home paths, wrapped in `<untrusted_...>` tags, and a forged closing tag is neutralised.
- Tirion runs with a short environment allowlist, so no token reaches it. It works in a throwaway worktree.
- The change guard allows only `demo-app/src/` and new files in `demo-app/test/`. It refuses deletions, edits to existing tests, binary files, and diffs over the size cap.
- The only branches the agents may push are `agent/<fingerprint>`. There is no merge call anywhere.
- At most six pull requests are opened per night.
