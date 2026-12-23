import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Incident } from "../watcher/watcher.js";

interface IncidentLine {
  kind: "incident";
  generation: number;
  incident: Incident;
}

interface RecurrenceLine {
  kind: "recurrence";
  key: string;
  fingerprint: string;
  count: number;
  lastSeen: string;
}

export type Registered = "new" | "duplicate" | "replay";

/**
 * The durable list of incidents the watcher has found. It is written before the log offset advances,
 * so a crash between the two leaves a duplicate (dropped here by fingerprint) and never a lost incident.
 * A partial last line from a kill mid-write is skipped when reading.
 */
export class IncidentStore {
  private incidents = new Map<string, Incident>();
  private recurrences = new Set<string>();
  private needsNewline = false;
  private loaded = false;

  constructor(private readonly path: string) {}

  async load(): Promise<void> {
    const raw = await readFile(this.path, "utf8").catch(() => "");
    this.needsNewline = raw !== "" && !raw.endsWith("\n");
    this.incidents.clear();
    this.recurrences.clear();
    for (const text of raw.split("\n")) {
      let parsed: IncidentLine | RecurrenceLine;
      try {
        parsed = JSON.parse(text) as IncidentLine | RecurrenceLine;
      } catch {
        continue;
      }
      if (parsed.kind === "incident") {
        this.incidents.set(parsed.incident.fingerprint, parsed.incident);
        this.recurrences.add(this.key(parsed.incident, parsed.generation ?? 0));
      } else if (parsed.kind === "recurrence") {
        this.recurrences.add(parsed.key);
        const known = this.incidents.get(parsed.fingerprint);
        if (known) {
          this.incidents.set(known.fingerprint, { ...known, count: known.count + parsed.count, lastSeen: parsed.lastSeen });
        }
      }
    }
    this.loaded = true;
  }

  private async write(line: IncidentLine | RecurrenceLine): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    await appendFile(this.path, `${this.needsNewline ? "\n" : ""}${JSON.stringify(line)}\n`);
    this.needsNewline = false;
  }

  /**
   * Records an incident. A known fingerprint is a duplicate: it never starts a new fix, only adds to
   * the count. Re-registering the same scan after a crash is a `replay` and changes nothing.
   */
  async register(incident: Incident, generation: number): Promise<Registered> {
    if (!this.loaded) {
      await this.load();
    }
    const known = this.incidents.get(incident.fingerprint);
    if (!known) {
      await this.write({ kind: "incident", generation, incident });
      this.incidents.set(incident.fingerprint, incident);
      this.recurrences.add(this.key(incident, generation));
      return "new";
    }
    const key = this.key(incident, generation);
    if (this.recurrences.has(key)) {
      return "replay";
    }
    await this.write({ kind: "recurrence", key, fingerprint: incident.fingerprint, count: incident.count, lastSeen: incident.lastSeen });
    this.recurrences.add(key);
    this.incidents.set(known.fingerprint, { ...known, count: known.count + incident.count, lastSeen: incident.lastSeen });
    return "duplicate";
  }

  private key(incident: Incident, generation: number): string {
    const last = incident.evidence[incident.evidence.length - 1];
    return `${incident.fingerprint}:${generation}:${last?.line ?? 0}`;
  }

  get(fingerprint: string): Incident | undefined {
    return this.incidents.get(fingerprint);
  }

  list(): Incident[] {
    return [...this.incidents.values()].sort((a, b) => a.firstSeen.localeCompare(b.firstSeen) || a.fingerprint.localeCompare(b.fingerprint));
  }
}
