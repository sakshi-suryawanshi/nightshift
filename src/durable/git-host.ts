import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface PrInfo {
  number: number;
  url: string;
  branch: string;
  draft: boolean;
}

export interface OpenPrRequest {
  fingerprint: string;
  branch: string;
  title: string;
  body: string;
}

/** The only way the agents touch a remote. There is no merge and no push to `main` on this port. */
export interface GitHost {
  findPr(fingerprint: string): Promise<PrInfo | undefined>;
  countPrs(): Promise<number>;
  openDraftPr(request: OpenPrRequest): Promise<PrInfo>;
  /** Pushes new commits on an existing `agent/*` branch, so an open PR picks them up. */
  pushBranch?(branch: string): Promise<void>;
}

function isPrInfo(value: unknown): value is PrInfo {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return typeof record.number === "number" && typeof record.url === "string" && typeof record.branch === "string" && record.draft === true;
}

/**
 * A dry-run host that records each draft PR as a file named after the fingerprint. It touches no
 * remote, and a second request for the same fingerprint returns the first PR instead of making another.
 */
export class FileGitHost implements GitHost {
  constructor(
    private readonly dir: string,
    private readonly hooks: { afterCreate?: (pr: PrInfo) => Promise<void> } = {}
  ) {}

  private file(fingerprint: string): string {
    return join(this.dir, `${fingerprint}.json`);
  }

  async findPr(fingerprint: string): Promise<PrInfo | undefined> {
    try {
      const parsed: unknown = JSON.parse(await readFile(this.file(fingerprint), "utf8"));
      return isPrInfo(parsed) ? parsed : undefined;
    } catch {
      return undefined;
    }
  }

  async countPrs(): Promise<number> {
    const names = await readdir(this.dir).catch(() => [] as string[]);
    return names.filter((name) => name.endsWith(".json")).length;
  }

  async pushBranch(): Promise<void> {
    // A dry run has no remote to push to.
  }

  async openDraftPr(request: OpenPrRequest): Promise<PrInfo> {
    const existing = await this.findPr(request.fingerprint);
    if (existing) {
      return existing;
    }
    await mkdir(this.dir, { recursive: true });
    const pr: PrInfo = {
      number: (await this.countPrs()) + 1,
      url: `dry-run://pull/${request.fingerprint}`,
      branch: request.branch,
      draft: true
    };
    await writeFile(this.file(request.fingerprint), `${JSON.stringify(pr)}\n`);
    await this.hooks.afterCreate?.(pr);
    return pr;
  }
}
