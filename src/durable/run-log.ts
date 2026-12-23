import { appendFile, mkdir, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { scrub } from "../watcher/scrub.js";

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;

type Fields = Record<string, unknown>;

/** Scrubs every string in a value, so secrets and home paths never reach the run log. */
export function scrubDeep(value: unknown, repoRoot?: string): unknown {
  if (typeof value === "string") {
    return scrub(value, { repoRoot });
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubDeep(item, repoRoot));
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scrubDeep(item, repoRoot)]));
  }
  return value;
}

/** An append-only JSONL log of what the supervisor did. It is scrubbed and size-capped. */
export class RunLog {
  private size: number | undefined;
  private capped = false;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly path: string,
    private readonly options: { maxBytes?: number; repoRoot?: string; now?: () => Date } = {}
  ) {}

  /** Writes are serialized, so lines stay in the order they were requested. */
  append(event: string, fields: Fields = {}): Promise<void> {
    const run = this.chain.then(() => this.write(event, fields));
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** Like `append`, for callers that cannot await. A failed write is dropped. */
  fire(event: string, fields: Fields = {}): void {
    this.append(event, fields).catch(() => undefined);
  }

  private async write(event: string, fields: Fields): Promise<void> {
    if (this.capped) {
      return;
    }
    const maxBytes = this.options.maxBytes ?? DEFAULT_MAX_BYTES;
    if (this.size === undefined) {
      await mkdir(dirname(this.path), { recursive: true });
      this.size = await stat(this.path).then((info) => info.size, () => 0);
    }
    const ts = (this.options.now ?? (() => new Date()))().toISOString();
    let line = `${JSON.stringify({ ts, event, ...(scrubDeep(fields, this.options.repoRoot) as Fields) })}\n`;
    if (this.size + line.length > maxBytes) {
      this.capped = true;
      line = `${JSON.stringify({ ts, event: "log_capped", maxBytes })}\n`;
    }
    this.size += line.length;
    await appendFile(this.path, line);
  }
}
