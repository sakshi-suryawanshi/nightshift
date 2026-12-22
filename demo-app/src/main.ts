import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createLogger, type LogSink } from "./logger.js";
import { createApp } from "./server.js";

const port = Number(process.env.PORT ?? 3000);
const logFile = process.env.LOG_FILE;

let sink: LogSink = (line) => {
  process.stdout.write(`${line}\n`);
};
if (logFile) {
  mkdirSync(dirname(logFile), { recursive: true });
  sink = (line) => appendFileSync(logFile, `${line}\n`);
}

createApp(createLogger(sink)).listen(port, "127.0.0.1", () => {
  process.stderr.write(`demo-app listening on :${port}${logFile ? `, logging to ${logFile}` : ""}\n`);
});
