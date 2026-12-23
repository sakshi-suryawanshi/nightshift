import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { GuardrailCheck } from "@future-agi/omega-core";

export const EXTERNAL_ACTION_GUARDRAIL_ID = "approval-for-external-actions";

// Words in a tool name that mean it changes something outside the working copy.
const EXTERNAL_WORDS = new Set(["merge", "push", "send", "post", "publish", "delete", "remove", "purchase", "deploy", "force", "release", "commit"]);
const PROTECTED_BRANCH = /\b(?:main|master|production|release)\b/i;
const NEVER = new Set(["merge"]);

export type IsApproved = (approvalId: string) => boolean | Promise<boolean>;

function words(name: string): string[] {
  return name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((word) => word !== "");
}

/** True when a tool's name says it acts outside the working copy. */
export function isExternalAction(toolName: string): boolean {
  return words(toolName).some((word) => EXTERNAL_WORDS.has(word));
}

function approvalIdOf(argumentsText: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(argumentsText);
    const id = typeof parsed === "object" && parsed !== null ? (parsed as { approvalId?: unknown }).approvalId : undefined;
    return typeof id === "string" && /^[0-9a-f]{12}$/.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Enforces the "approval-for-external-actions" guardrail on every tool call. A tool that acts outside the
 * working copy needs the id of an approval a person granted. Merging is never allowed, and neither is
 * anything aimed at a protected branch, whatever the approval says.
 */
export function createExternalActionCheck(isApproved: IsApproved): GuardrailCheck {
  return {
    id: EXTERNAL_ACTION_GUARDRAIL_ID,
    stages: ["tool_call"],
    async check(context) {
      const name = context.tool?.name;
      if (!name || !isExternalAction(name)) {
        return { action: "pass" };
      }
      if (words(name).some((word) => NEVER.has(word))) {
        return { action: "block", reason: `${name} merges, and agents never merge`, message: "Merging is done by a person, never by an agent." };
      }
      if (PROTECTED_BRANCH.test(context.text)) {
        return { action: "block", reason: `${name} targets a protected branch`, message: "Agents may not act on main or other protected branches." };
      }
      const approvalId = approvalIdOf(context.text);
      if (approvalId === undefined || !(await isApproved(approvalId))) {
        return { action: "block", reason: `${name} is an external action without a granted approval`, message: "This needs a person's approval first. Queue an approval_request and wait." };
      }
      return { action: "pass" };
    }
  };
}

/** Reads approvals a person granted: `runs/approvals/<id>.json` with `"status": "approved"`. */
export function fileApprovals(root: string): IsApproved {
  return async (id) => {
    try {
      const record: unknown = JSON.parse(await readFile(join(root, "runs", "approvals", `${id}.json`), "utf8"));
      return typeof record === "object" && record !== null && (record as { status?: unknown }).status === "approved";
    } catch {
      return false;
    }
  };
}
