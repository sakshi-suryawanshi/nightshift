import { normalizeMessage } from "../watcher/fingerprint.js";

const MAX_OUTPUT = 200_000;

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * True when a test run's output shows the same failure the incident logged: the same error class and the
 * same message, ignoring numbers and ids. A compile error or a typo in the test does not match.
 */
export function matchesSignature(output: string, incident: { errorClass: string; message: string }): boolean {
  const body = normalizeMessage(incident.message)
    .split(/<n>|<id>/)
    .map(escapeRegex)
    .join(".*");
  const pattern = new RegExp(`${escapeRegex(incident.errorClass)}\\b.*?${body}`);
  return pattern.test(output.slice(-MAX_OUTPUT).replace(/\s+/g, " "));
}
