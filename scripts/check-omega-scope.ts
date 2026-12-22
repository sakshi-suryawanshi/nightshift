import { findForbiddenScope } from "../src/guards/omega-scope.js";

const findings = findForbiddenScope(process.cwd());
if (findings.length > 0) {
  console.error("Forbidden package scope found. Use only @future-agi/omega-core, omega-sdk and omega-memory.");
  for (const finding of findings) {
    console.error(`- ${finding.file}:${finding.line}: ${finding.text}`);
  }
  process.exitCode = 1;
} else {
  console.log("No forbidden package scope found.");
}
