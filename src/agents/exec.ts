import { spawn } from "node:child_process";

export interface ExecResult {
  code: number | null;
  out: string;
  err: string;
}

export interface ExecOptions {
  cwd: string;
  env?: Record<string, string>;
  timeoutMs?: number;
}

/** Runs a program with no shell. Injected everywhere so tests never touch git, gh or tirion. */
export type Exec = (command: string, args: string[], options: ExecOptions) => Promise<ExecResult>;

const SAFE_ENV = ["PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "TERM", "USER", "SHELL"];
const MAX_CAPTURE = 400_000;

/**
 * The environment a model-driven process gets: a short allowlist and nothing else, so tokens such as
 * GH_TOKEN, SONAR_TOKEN or ANTHROPIC_API_KEY never reach it, whatever the parent has set.
 */
export function cleanEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const name of SAFE_ENV) {
    const value = env[name];
    if (value !== undefined) {
      clean[name] = value;
    }
  }
  return clean;
}

export const spawnExec: Exec = (command, args, options) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, env: options.env ?? process.env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    let timedOut = false;
    const timer = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          child.kill("SIGKILL");
        }, options.timeoutMs)
      : undefined;
    child.stdout.on("data", (chunk: Buffer) => {
      out = (out + chunk.toString()).slice(-MAX_CAPTURE);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      err = (err + chunk.toString()).slice(-MAX_CAPTURE);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: timedOut ? null : code, out, err: timedOut ? `${err}\ntimed out after ${options.timeoutMs}ms` : err });
    });
  });
