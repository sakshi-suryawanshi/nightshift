#!/usr/bin/env bash
# Saves a timestamped snapshot of the evidence for the demo video and the submission: the dashboard,
# the SonarQube gate, the pull requests, CI runs and the tail of the run log. It only reads.
set -u
cd "$(dirname "$0")/.."
stamp=$(date -u +%Y%m%dT%H%M%SZ)
out="runs/proof/$stamp"
mkdir -p "$out"
project="sakshi-suryawanshi_nightshift"

npm run --silent status > "$out/status.txt" 2>&1
curl -s -m 20 "https://sonarcloud.io/api/qualitygates/project_status?projectKey=$project" > "$out/sonar-main-gate.json"
curl -s -m 20 "https://sonarcloud.io/api/issues/search?componentKeys=$project&resolved=false&ps=1" > "$out/sonar-open-issues.json"
gh pr list --state all --limit 30 --json number,title,headRefName,isDraft,state,createdAt,url > "$out/pull-requests.json" 2> /dev/null
gh run list --branch main --limit 5 --json headSha,status,conclusion,createdAt,url > "$out/ci-runs.json" 2> /dev/null
git log --oneline -20 > "$out/git-log.txt"
tail -n 200 runs/night-shift.log > "$out/run-log-tail.jsonl" 2> /dev/null

echo "saved $out"
cat "$out/status.txt"
