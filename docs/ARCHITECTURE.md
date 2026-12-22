# Architecture

*Skeleton, written in Step 2. The five diagrams are added in Step 6, once the code they describe exists.*

## Principle

Code finds the facts. Models explain them. Code validates what the models say.

## Components

| Component | Runs on | Job |
|---|---|---|
| Watcher | Code, exposed as an Omega tool | Tails logs, fingerprints errors, groups duplicates, finds file and line. |
| Triager | Omega agent | Writes the incident note from grouped facts, with log-line citations. |
| Fixer | Tirion in an isolated worktree | Writes a reproducing test and a fix, opens a draft PR. |
| Verifier | Code plus a small Omega agent | Reads the SonarQube Cloud gate for the PR. |
| Reporter | Omega agent | Writes the morning report from the journal. |

## Per-incident steps

`detect`, `triage`, `locate`, `fix`, `open_pr`, `sonar_gate`, `report_entry`.

Each incident is one durable task epoch. Finished steps replay from the journal after a restart, and an interrupted step is taken over by the supervisor.

## Diagrams (Step 6)

1. Component view
2. Per-incident state machine
3. One incident through Omega, Tirion, SonarQube and the PR
4. Durability and resume flow
5. Trust boundaries
