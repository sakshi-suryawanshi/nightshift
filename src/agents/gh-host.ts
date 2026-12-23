import type { GitHost, OpenPrRequest, PrInfo } from "../durable/git-host.js";
import { scrub } from "../watcher/scrub.js";
import type { Exec, ExecResult } from "./exec.js";

const AGENT_BRANCH = /^agent\/[0-9a-f]{12}$/;

/** The only branches the agents may push. `main` can never match, and nothing here merges. */
export function assertAgentBranch(branch: string): void {
  if (!AGENT_BRANCH.test(branch)) {
    throw new Error(`refusing to touch branch "${branch.slice(0, 60)}": agents may only push agent/<fingerprint>`);
  }
}

export interface GhHostOptions {
  repoRoot: string;
  baseBranch?: string;
  /** Only pull requests created at or after this time count toward the nightly cap. */
  since: string;
  remote?: string;
}

interface ListedPr {
  number: number;
  url: string;
  headRefName: string;
  isDraft: boolean;
  createdAt?: string;
}

function parseList(out: string): ListedPr[] {
  try {
    const parsed: unknown = JSON.parse(out);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter((item): item is ListedPr => typeof item === "object" && item !== null && typeof (item as ListedPr).number === "number" && typeof (item as ListedPr).headRefName === "string");
  } catch {
    return [];
  }
}

/**
 * Draft pull requests through git and gh, with the user's own login. It has no merge call and it only
 * pushes `agent/<fingerprint>` branches. Opening a PR is idempotent: an existing one is reused.
 */
export class GhHost implements GitHost {
  private readonly base: string;
  private readonly remote: string;

  constructor(
    private readonly exec: Exec,
    private readonly options: GhHostOptions
  ) {
    this.base = options.baseBranch ?? "main";
    this.remote = options.remote ?? "origin";
  }

  private async run(command: string, args: string[]): Promise<ExecResult> {
    return this.exec(command, args, { cwd: this.options.repoRoot, timeoutMs: 120_000 });
  }

  private async must(command: string, args: string[]): Promise<string> {
    const result = await this.run(command, args);
    if (result.code !== 0) {
      throw new Error(`${command} ${args[0] ?? ""} failed: ${scrub(result.err).slice(0, 200)}`);
    }
    return result.out;
  }

  async findPr(fingerprint: string): Promise<PrInfo | undefined> {
    const branch = `agent/${fingerprint}`;
    assertAgentBranch(branch);
    const listed = parseList(await this.must("gh", ["pr", "list", "--head", branch, "--state", "open", "--limit", "1", "--json", "number,url,headRefName,isDraft"]));
    const found = listed[0];
    return found ? { number: found.number, url: found.url, branch: found.headRefName, draft: found.isDraft } : undefined;
  }

  async countPrs(): Promise<number> {
    const listed = parseList(await this.must("gh", ["pr", "list", "--state", "all", "--limit", "200", "--json", "number,url,headRefName,isDraft,createdAt"]));
    return listed.filter((pr) => AGENT_BRANCH.test(pr.headRefName) && (pr.createdAt ?? "") >= this.options.since).length;
  }

  async pushBranch(branch: string): Promise<void> {
    assertAgentBranch(branch);
    // Lease against what the remote holds right now, never against a local tracking ref: after a PR is closed
    // and its branch deleted, that ref is stale and a bare --force-with-lease is rejected. An empty value means
    // "the branch must not exist yet". Only an agent/<fingerprint> branch can get here.
    const ref = `refs/heads/${branch}`;
    const listed = await this.must("git", ["ls-remote", "--heads", this.remote, ref]);
    const current = /^([0-9a-f]{40})\s/.exec(listed.trim())?.[1] ?? "";
    await this.must("git", ["push", `--force-with-lease=${ref}:${current}`, this.remote, `${ref}:${ref}`]);
  }

  async openDraftPr(request: OpenPrRequest): Promise<PrInfo> {
    assertAgentBranch(request.branch);
    const existing = await this.findPr(request.fingerprint);
    if (existing) {
      return existing;
    }
    await this.pushBranch(request.branch);
    const body = `${scrub(request.body)}\n\n---\nOpened by Nightshift as a draft. It is never merged automatically: a person reviews it.`;
    await this.must("gh", ["pr", "create", "--draft", "--base", this.base, "--head", request.branch, "--title", scrub(request.title).slice(0, 120), "--body", body]);
    const created = await this.findPr(request.fingerprint);
    if (!created) {
      throw new Error("the pull request was created but could not be found afterwards");
    }
    return created;
  }
}
