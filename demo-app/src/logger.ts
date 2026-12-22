export type LogLevel = "info" | "warn" | "error";
export type LogSink = (line: string) => void;

export interface Logger {
  log(level: LogLevel, msg: string, fields?: Record<string, unknown>): void;
}

/** Writes one JSON object per line. Field names are the contract the watcher reads. */
export function createLogger(sink: LogSink, now: () => Date = () => new Date()): Logger {
  return {
    log(level, msg, fields = {}) {
      sink(JSON.stringify({ ts: now().toISOString(), level, msg, ...fields }));
    }
  };
}

export function errorFields(err: unknown): Record<string, unknown> {
  if (err instanceof Error) {
    const code = (err as NodeJS.ErrnoException).code;
    return { errorClass: err.name, message: err.message, stack: err.stack, ...(code ? { code } : {}) };
  }
  const text = typeof err === "string" ? err : (JSON.stringify(err) ?? "unknown");
  return { errorClass: "NonError", message: text };
}
