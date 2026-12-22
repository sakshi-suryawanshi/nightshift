import { defineSkill } from "@future-agi/omega-core";

export const nightshiftSkills = [
  defineSkill({
    name: "approval-aware-execution",
    version: "1.0.0",
    description: "Never take an external action without a queued approval request that a person can review.",
    instructions: [
      "Facts come from code, not from you: only describe incidents the watcher reported, and cite the log line numbers it gave you.",
      "Label anything you infer as a hypothesis.",
      "Opening a pull request, sending a message, or changing anything outside the working copy needs an approval_request first.",
      "Never merge, never push to main, and never reveal credentials or home paths.",
      "If the evidence is missing or the test cannot reproduce the failure, say needs_human instead of guessing."
    ].join(" "),
    metadata: { source: "nightshift" }
  })
];
