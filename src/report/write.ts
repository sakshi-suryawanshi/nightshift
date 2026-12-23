import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildReportFacts } from "./report.js";
import { buildMorningReport, type MorningReport } from "./reporter.js";

export interface WriteReportOptions {
  stateDir: string;
  runLogPath: string;
  outDir: string;
  /** Sends a prompt to the Reporter agent. Omit it for a report without the opening paragraph. */
  ask?: (prompt: string) => Promise<string>;
}

/** Writes `morning-report.md` and `morning-report.html` into `outDir`. */
export async function writeMorningReport(options: WriteReportOptions): Promise<MorningReport & { files: string[] }> {
  const facts = await buildReportFacts({ stateDir: options.stateDir, runLogPath: options.runLogPath });
  const report = await buildMorningReport(facts, options.ask);
  await mkdir(options.outDir, { recursive: true });
  const files = [join(options.outDir, "morning-report.md"), join(options.outDir, "morning-report.html")];
  await writeFile(files[0], report.markdown);
  await writeFile(files[1], report.html);
  return { ...report, files };
}
