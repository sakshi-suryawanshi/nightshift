import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { jsonObjectSchema, tool, type JsonObject, type ToolEvidencePolicy } from "@future-agi/omega-core";

const MAX_TEXT = 2000;
const MAX_HITS = 20;

function text(input: JsonObject, key: string, fallback?: string): string {
  const value = input[key];
  if (typeof value === "string" && value.trim() !== "") {
    return value.trim().slice(0, MAX_TEXT);
  }
  if (fallback !== undefined) {
    return fallback;
  }
  throw new Error(`${key} must be a non-empty string`);
}

/** A stable id, so asking twice for the same thing reuses the same file instead of duplicating it. */
export function stableId(...parts: string[]): string {
  return createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 12);
}

export interface ApprovalRecord {
  id: string;
  status: "pending";
  action: string;
  subject: string;
  evidence: string;
  createdAt: string;
}

/** Queues a human approval request under runs/approvals. Nothing happens until a person acts on it. */
export async function queueApproval(root: string, input: JsonObject, now: () => Date = () => new Date()): Promise<ApprovalRecord> {
  const action = text(input, "action");
  const subject = text(input, "subject");
  const record: ApprovalRecord = {
    id: stableId(action, subject),
    status: "pending",
    action,
    subject,
    evidence: text(input, "evidence", ""),
    createdAt: now().toISOString()
  };
  const dir = join(root, "runs", "approvals");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${record.id}.json`), `${JSON.stringify(record, null, 2)}\n`, { flag: "wx" }).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== "EEXIST") {
      throw err;
    }
  });
  return record;
}

export interface DocHit {
  file: string;
  line: number;
  text: string;
}

/** Case-insensitive line search over README.md and docs/*.md. */
export async function searchDocs(root: string, query: string): Promise<DocHit[]> {
  const needle = query.toLowerCase();
  const docsDir = join(root, "docs");
  const names = await readdir(docsDir).catch(() => [] as string[]);
  const files = ["README.md", ...names.filter((name) => name.endsWith(".md")).sort((a, b) => a.localeCompare(b)).map((name) => `docs/${name}`)];
  const hits: DocHit[] = [];
  for (const file of files) {
    const content = await readFile(join(root, file), "utf8").catch(() => "");
    for (const [index, line] of content.split("\n").entries()) {
      if (line.toLowerCase().includes(needle) && hits.length < MAX_HITS) {
        hits.push({ file, line: index + 1, text: line.trim().slice(0, 300) });
      }
    }
  }
  return hits;
}

/** Writes a draft ticket under runs/tickets. It is a file for a human to file, never an external call. */
export async function draftTicket(root: string, input: JsonObject): Promise<{ id: string; path: string }> {
  const title = text(input, "title");
  const body = text(input, "body", "");
  const id = stableId(title, body);
  const path = join("runs", "tickets", `${id}.md`);
  await mkdir(join(root, "runs", "tickets"), { recursive: true });
  await writeFile(join(root, path), `# ${title}\n\n${body}\n`);
  return { id, path };
}

const evidence: ToolEvidencePolicy = { required: true, kinds: ["argument_keys", "content_preview"], maxPreviewChars: 1200 };
const provenance = { kind: "local", source: "nightshift" } as const;

export function createNightshiftTools(root: string = process.cwd()) {
  return [
    tool({
      name: "approval_request",
      description: "Queue a reviewable approval request for a person before any external action. It only records the request.",
      inputSchema: jsonObjectSchema(
        { action: "string", subject: "string", evidence: "string" },
        { required: ["action", "subject"], description: "What needs approval, for what, and the evidence for it." }
      ),
      annotations: {
        title: "Approval Request",
        readOnly: false,
        destructive: false,
        idempotent: true,
        risk: "high",
        approval: { mode: "always", reason: "External actions such as opening a pull request wait for a person." },
        evidence,
        provenance
      },
      async execute(input: JsonObject) {
        return { ...(await queueApproval(root, input)) };
      }
    }),
    tool({
      name: "search_docs",
      description: "Search the repository README and docs/ for a phrase. Returns file, line and text.",
      inputSchema: jsonObjectSchema({ query: "string" }, { description: "The phrase to look for." }),
      annotations: {
        title: "Search Docs",
        readOnly: true,
        destructive: false,
        idempotent: true,
        risk: "low",
        approval: { mode: "never", reason: "Read-only search of local documentation." },
        evidence,
        provenance
      },
      async execute(input: JsonObject) {
        const hits = await searchDocs(root, text(input, "query"));
        return { count: hits.length, hits: hits.map((hit) => ({ ...hit })) };
      }
    }),
    tool({
      name: "create_ticket",
      description: "Draft an incident ticket as a markdown file under runs/tickets for a person to file.",
      inputSchema: jsonObjectSchema(
        { title: "string", body: "string" },
        { required: ["title"], description: "Ticket title and body." }
      ),
      annotations: {
        title: "Create Ticket",
        readOnly: false,
        destructive: false,
        idempotent: true,
        risk: "low",
        approval: { mode: "never", reason: "Writes a local draft file only." },
        evidence,
        provenance
      },
      async execute(input: JsonObject) {
        return { ...(await draftTicket(root, input)) };
      }
    })
  ];
}

export const nightshiftTools = createNightshiftTools();
