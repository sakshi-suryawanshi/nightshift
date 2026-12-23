import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { STEP_IDS } from "../src/durable/pipeline.js";

const read = (path: string): string => readFileSync(path, "utf8");
const architecture = read("docs/ARCHITECTURE.md");
const FINAL_STATES = ["pr_opened_gate_passed", "pr_opened_gate_failed", "needs_human"];

function diagrams(): string[] {
  return [...architecture.matchAll(/```mermaid\n([\s\S]*?)```/g)].map((match) => match[1]);
}

test("the architecture document has the five diagrams of the plan", () => {
  const kinds = diagrams().map((diagram) => diagram.trim().split(/\s/)[0]);
  assert.deepEqual(kinds, ["flowchart", "stateDiagram-v2", "sequenceDiagram", "flowchart", "flowchart"]);
  for (const heading of ["Diagram 1", "Diagram 2", "Diagram 3", "Diagram 4", "Diagram 5"]) {
    assert.ok(architecture.includes(`## ${heading}`), heading);
  }
});

test("the step list in the docs is exactly the step list in the code", () => {
  const line = architecture.split("\n").find((entry) => entry.startsWith("Each incident is one durable epoch with these steps"));
  assert.ok(line, "the step list sentence exists");
  assert.deepEqual([...line.matchAll(/`([a-z_]+)`/g)].map((match) => match[1]), [...STEP_IDS]);
});

test("the state machine and the sequence diagram name every step, and the states match the code", () => {
  const [, state, sequence] = diagrams();
  for (const step of STEP_IDS) {
    assert.match(state, new RegExp(`\\b${step}\\b`), `state diagram: ${step}`);
    assert.match(sequence, new RegExp(`step ${step}\\b`), `sequence diagram: ${step}`);
  }
  const order = STEP_IDS.map((step) => state.search(new RegExp(`${step} -->`)));
  assert.ok(order.every((position, index) => position >= 0 && (index === 0 || position > order[index - 1])), "the steps appear in order");
  for (const finalState of FINAL_STATES) {
    assert.ok(state.includes(finalState), `state diagram: ${finalState}`);
    assert.ok(architecture.includes(`\`${finalState}\``), `text: ${finalState}`);
  }
});

test("the final states in the docs are the ones the code produces", () => {
  const pipeline = read("src/durable/pipeline.ts");
  for (const finalState of FINAL_STATES) {
    assert.ok(pipeline.includes(`"${finalState}"`), finalState);
  }
});

test("every repository path the docs mention exists", () => {
  const missing: string[] = [];
  for (const file of ["README.md", "docs/ARCHITECTURE.md", "docs/DECISIONS.md", "docs/RUNBOOK.md"]) {
    for (const match of read(file).matchAll(/`((?:src|test|demo-app|docs|scripts|seeded)\/[A-Za-z0-9_./-]*[A-Za-z0-9_])\/?`/g)) {
      if (!existsSync(match[1])) {
        missing.push(`${file}: ${match[1]}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});

test("the README and runbook describe how to run it, and the safety rules are stated", () => {
  const readme = read("README.md");
  assert.match(readme, /npm run nightshift/);
  assert.match(readme, /never merge/i);
  assert.match(read("docs/RUNBOOK.md"), /kill -9/);
  assert.match(read("docs/DECISIONS.md"), /Code finds the facts/);
});
