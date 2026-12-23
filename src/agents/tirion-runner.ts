import { cleanEnv, type Exec } from "./exec.js";

export interface TirionResult {
  ok: boolean;
  summary: string;
}

/** Runs one headless Tirion session in a directory. Injected, so tests never start the real tool. */
export type TirionRunner = (prompt: string, cwd: string) => Promise<TirionResult>;

export interface TirionRunnerOptions {
  model?: string;
  maxModelRequests?: number;
  timeoutMs?: number;
  env?: Record<string, string>;
}

function parseResult(out: string): { completed: boolean; text: string } {
  try {
    const parsed: unknown = JSON.parse(out);
    if (typeof parsed === "object" && parsed !== null) {
      const record = parsed as { outcome?: { status?: unknown }; exit_code?: unknown; final_text?: unknown };
      return { completed: record.outcome?.status === "completed" && record.exit_code === 0, text: typeof record.final_text === "string" ? record.final_text : "" };
    }
  } catch {
    // fall through
  }
  return { completed: false, text: "" };
}

/**
 * Headless Tirion with prompts disabled: anything that would need approval fails instead of waiting.
 * It gets a short environment allowlist, so no token reaches it.
 */
export function createTirionRunner(exec: Exec, options: TirionRunnerOptions = {}): TirionRunner {
  return async (prompt, cwd) => {
    const args = [
      "--prompt",
      prompt,
      "--mode",
      "build",
      "--format",
      "result-json",
      "--prompt-permission-mode",
      "fail-on-ask",
      "--no-memory-auto-save",
      "--no-subagents",
      "--max-model-requests",
      String(options.maxModelRequests ?? 40),
      "-C",
      cwd
    ];
    if (options.model) {
      args.push("--build-base-model", options.model);
    }
    const result = await exec("tirion", args, { cwd, env: options.env ?? cleanEnv(process.env), timeoutMs: options.timeoutMs ?? 20 * 60_000 });
    const { completed, text } = parseResult(result.out);
    return { ok: result.code === 0 && completed, summary: text.slice(0, 600) };
  };
}
