import { jsonObjectSchema, tool, type JsonObject, type ToolEvidencePolicy } from "@future-agi/omega-core";
import { loadTailState } from "./tailer.js";
import { scanLog } from "./watcher.js";

export interface WatcherToolOptions {
  repoRoot: string;
  /** Fixed by configuration. The model cannot choose which file is read. */
  logPath: string;
  /** Optional saved offset to start from. The tool never writes it. */
  statePath?: string;
}

const DEFAULT_MAX_INCIDENTS = 20;
const evidence: ToolEvidencePolicy = { required: true, kinds: ["argument_keys", "content_preview"], maxPreviewChars: 1200 };

/** The watcher as an Omega tool: read-only, and it reports facts the log contains. */
export function createWatcherTool(options: WatcherToolOptions) {
  return tool({
    name: "watch_logs",
    description:
      "Scan the application log for new real errors. Returns grouped incidents with counts, first and last seen, log line numbers and the file and line from the stack trace. Everything returned comes from the log; nothing is predicted.",
    inputSchema: jsonObjectSchema(
      { maxIncidents: "integer" },
      { required: [], description: "Optionally limit how many incidents are returned." }
    ),
    annotations: {
      title: "Watch Logs",
      readOnly: true,
      destructive: false,
      idempotent: true,
      risk: "low",
      approval: { mode: "never", reason: "Reads one configured log file and changes nothing." },
      evidence,
      provenance: { kind: "local", source: "nightshift" }
    },
    async execute(input: JsonObject) {
      const requested = input.maxIncidents;
      const limit = typeof requested === "number" && Number.isInteger(requested) && requested > 0 ? requested : DEFAULT_MAX_INCIDENTS;
      const state = options.statePath ? await loadTailState(options.statePath) : undefined;
      const result = await scanLog({ logPath: options.logPath, repoRoot: options.repoRoot, state });
      const payload = {
        incidentCount: result.incidents.length,
        incidents: result.incidents.slice(0, limit),
        ignored: result.ignored,
        linesRead: result.linesRead,
        generation: result.generation,
        nextState: result.state
      };
      return JSON.parse(JSON.stringify(payload)) as JsonObject;
    }
  });
}
