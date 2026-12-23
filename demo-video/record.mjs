// Records the Nightshift demo video with no human in front of the screen.
// It drives Chrome with Playwright and records one continuous .webm. Everything on screen is real:
// the terminal pages stream the actual output of this repository's own commands and the actual run log,
// and the browser pages are the public GitHub and SonarQube Cloud pages of the project.
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import http from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const SLUG = process.env.REPO_SLUG ?? "sakshi-suryawanshi/nightshift";
const SONAR = process.env.SONAR_PROJECT ?? "sakshi-suryawanshi_nightshift";
const GITHUB = `https://github.com/${SLUG}`;
// QUICK=1 shortens every pause so you can test the script in about a minute. The real video uses 1.
const SPEED = process.env.QUICK ? 0.2 : 1;
const CHANNEL = process.env.CHROME_CHANNEL ?? "chrome";

// Only these fixed commands can be streamed. Nothing from the URL is ever run.
const COMMANDS = {
  plug: ["npm", "run", "--silent", "demo:plug"],
  status: ["npm", "run", "--silent", "status"]
};

const readRows = () =>
  readFileSync(join(REPO, "runs", "night-shift.log"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const clock = (ts) => String(ts).slice(11, 19);

function detail(row) {
  const bits = [];
  for (const key of ["pid", "tookOverStaleLockFrom", "fingerprint", "step", "status", "interruptedSteps", "finishedSteps", "finalState"]) {
    if (row[key] !== undefined) bits.push(`${key}=${typeof row[key] === "string" ? row[key].slice(0, 12) : JSON.stringify(row[key])}`);
  }
  return bits.join(" ");
}

/** The first and last events of the real overnight log. */
async function* logEnds() {
  const rows = readRows();
  const first = rows[0];
  const last = rows[rows.length - 1];
  const hours = ((Date.parse(last.ts) - Date.parse(first.ts)) / 3_600_000).toFixed(1);
  yield `runs/night-shift.log: ${rows.length} events\n\n`;
  await sleep(500);
  yield `first event  ${first.ts}  ${first.event}\n`;
  await sleep(900);
  yield `last event   ${last.ts}  ${last.event}\n\n`;
  await sleep(700);
  yield `\u001b[32m\u001b[1m${hours} hours between the first and last timestamp, no human input.\u001b[0m\n`;
}

/** The kill -9 and the resume from the real overnight log, in order, from the killed step to its completion. */
async function* logPlug() {
  const rows = readRows();
  const resume = rows.findIndex((row) => row.event === "resume");
  if (resume < 0) {
    yield "no resume event found in runs/night-shift.log\n";
    return;
  }
  const fp = rows[resume].fingerprint;
  const takeover = rows.findIndex((row) => row.event === "supervisor_start" && row.tookOverStaleLockFrom);
  const killed = rows.slice(0, resume).reverse().find((row) => row.fingerprint === fp && row.event === "step_start" && row.step === "fix");
  yield "events from the real overnight run, around the kill -9:\n\n";
  await sleep(600);
  if (killed) yield `${clock(killed.ts)}Z  step_start      step=fix   \u001b[31m<- kill -9 hits the process here\u001b[0m\n`;
  await sleep(1400);
  if (takeover >= 0) yield `${clock(rows[takeover].ts)}Z  supervisor_start ${detail(rows[takeover])}\n`;
  await sleep(900);
  for (let i = resume; i < rows.length; i++) {
    const row = rows[i];
    if (row.fingerprint !== fp || !["resume", "step_replayed", "step_start", "step_done"].includes(row.event)) continue;
    const color = row.event === "resume" || row.event === "step_replayed" ? "\u001b[32m" : "";
    yield `${color}${clock(row.ts)}Z  ${row.event.padEnd(16)} ${detail(row)}\u001b[0m\n`;
    await sleep(700);
    if (row.event === "step_done" && row.step === "fix") break;
  }
  yield "\n\u001b[32m\u001b[1mdetect, triage and locate replayed from the journal with no model call. Only fix ran again.\u001b[0m\n";
}

const STREAMS = { logends: logEnds, logplug: logPlug };

function startServer() {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const text = { "content-type": "text/plain; charset=utf-8", "cache-control": "no-cache" };
    if (url.pathname === "/term") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(readFileSync(join(HERE, "terminal.html")));
    } else if (url.pathname === "/report") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(readFileSync(join(REPO, "runs", "morning-report.html")));
    } else if (url.pathname.startsWith("/stream/")) {
      const name = decodeURIComponent(url.pathname.slice("/stream/".length));
      res.writeHead(200, text);
      if (Object.hasOwn(COMMANDS, name)) {
        const [cmd, ...args] = COMMANDS[name];
        const child = spawn(cmd, args, { cwd: REPO, env: { ...process.env, FORCE_COLOR: "1" } });
        child.stdout.on("data", (chunk) => res.write(chunk));
        child.stderr.on("data", (chunk) => res.write(chunk));
        child.on("close", () => res.end());
        res.on("close", () => child.kill());
      } else if (Object.hasOwn(STREAMS, name)) {
        for await (const piece of STREAMS[name]()) res.write(piece);
        res.end();
      } else {
        res.end("unknown stream\n");
      }
    } else {
      res.writeHead(404, text);
      res.end("not found\n");
    }
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done({ server, port: server.address().port })));
}

function reportNumbers() {
  const path = join(REPO, "runs", "morning-report.md");
  const md = existsSync(path) ? readFileSync(path, "utf8") : "";
  const get = (label) => (new RegExp(`^- ${label}: (\\d+)$`, "m").exec(md) ?? [])[1] ?? "?";
  return { incidents: get("Incidents found"), errors: get("Errors seen in total"), passed: get("Draft PR opened, SonarQube gate passed"), needs: get("Needs a person") };
}

async function main() {
  const { server, port } = await startServer();
  const base = `http://127.0.0.1:${port}`;
  const nums = reportNumbers();
  const outDir = join(HERE, "out");
  mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch({ channel: CHANNEL, headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, recordVideo: { dir: join(outDir, "raw"), size: { width: 1280, height: 720 } } });
  const page = await context.newPage();
  const started = Date.now();
  const beat = (ms) => page.waitForTimeout(ms * SPEED);

  async function caption(text) {
    await page.evaluate((message) => {
      let el = document.getElementById("__cap");
      if (!el) {
        el = document.createElement("div");
        el.id = "__cap";
        el.style.cssText = "position:fixed;left:0;right:0;bottom:0;z-index:2147483647;background:rgba(1,4,9,.86);color:#fff;font:600 24px -apple-system,system-ui,sans-serif;padding:14px 28px;text-align:center;letter-spacing:.2px";
        document.documentElement.appendChild(el);
      }
      el.textContent = message;
    }, text).catch(() => undefined);
  }

  async function go(url, text) {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch((err) => console.warn(`  could not load ${url}: ${String(err.message).split("\n")[0]}`));
    await page.getByRole("button", { name: /^(accept all|accept|reject all|got it)$/i }).first().click({ timeout: 1500 }).catch(() => undefined);
    await caption(text);
  }

  async function scroll(px, ms) {
    await page.evaluate(async ({ px: distance, ms: duration }) => {
      const from = window.scrollY;
      const t0 = performance.now();
      await new Promise((done) => {
        const step = () => {
          const p = Math.min(1, (performance.now() - t0) / duration);
          window.scrollTo(0, from + distance * p);
          if (p < 1) requestAnimationFrame(step); else done();
        };
        step();
      });
    }, { px, ms: ms * SPEED }).catch(() => undefined);
  }

  async function card(title, lines) {
    await page.setContent(`<body style="margin:0;background:#010409;color:#e6edf3;font-family:-apple-system,system-ui,sans-serif;display:flex;flex-direction:column;justify-content:center;align-items:center;height:100vh;text-align:center"><div style="font-size:60px;font-weight:800;letter-spacing:1px">${title}</div>${lines.map((line) => `<div style="font-size:28px;margin-top:20px;color:#8b949e">${line}</div>`).join("")}</body>`);
  }

  /** Runs a segment and pads it to its time budget, so the whole video stays under three minutes. */
  async function segment(name, seconds, run) {
    const t0 = Date.now();
    await run();
    const left = seconds * 1000 * SPEED - (Date.now() - t0);
    if (left > 0) await page.waitForTimeout(left);
    else console.warn(`  ${name} ran ${Math.round(-left / 1000)}s over its budget`);
    console.log(`  ${name}: ${Math.round((Date.now() - t0) / 1000)}s`);
  }

  async function terminal(name, label, text, waitDone = 30_000) {
    await page.goto(`${base}/term?cmd=${name}&label=${encodeURIComponent(label)}`, { waitUntil: "domcontentloaded" });
    await caption(text);
    await page.waitForFunction("window.__done === true", null, { timeout: waitDone }).catch(() => console.warn(`  ${name} did not finish in time`));
  }

  console.log(`recording${SPEED < 1 ? " (QUICK test run)" : ""}...`);

  await segment("title", 5, async () => {
    await card("Nightshift", ["An overnight incident watcher.", "Built with Tirion. Runs on Omega. Gated by SonarQube."]);
  });

  await segment("A. built with Tirion", 32, async () => {
    await go(`${GITHUB}/commits/main`, "Built with Tirion: planned first, then built in gated steps, every step tested and pushed");
    await beat(3000);
    await scroll(500, 6000);
    await go(`${GITHUB}/pull/7/files`, "Written by headless Tirion at 3 AM: a new test that fails first, then a 1-line fix");
    await beat(3500);
    await scroll(300, 4000);
    await go(`${GITHUB}/blob/main/docs/ARCHITECTURE.md`, "Architecture: code finds the facts, models only explain them");
    await beat(3000);
    await scroll(1400, 6000);
  });

  await segment("B1. agents at work", 22, async () => {
    await terminal("status", "npm run status", `The night: ${nums.incidents} incidents from ${nums.errors} real logged errors. ${nums.passed} draft PRs passed the SonarQube gate`, 20_000);
    await beat(1500);
    await terminal("logends", "runs/night-shift.log", "The agents ran unattended for 6+ hours, with a timestamped log", 20_000);
  });

  await segment("B2. morning report", 24, async () => {
    await page.goto(`${base}/report`, { waitUntil: "domcontentloaded" });
    await caption(`Morning report: what happened, what failed, and ${nums.needs} thing that needs a person`);
    await beat(5000);
    await scroll(450, 7000);
    await beat(1500);
    await go(`${GITHUB}/pulls`, "Three draft pull requests wait for approval. Nothing is ever merged automatically");
    await beat(3000);
  });

  await segment("C. pull the plug", 52, async () => {
    await terminal("logplug", "runs/night-shift.log (pull-the-plug events)", "In the real overnight run: kill -9 mid-job, then the restart resumed from the last saved step", 25_000);
    await beat(2500);
    await terminal("plug", "npm run demo:plug", "Pull-the-plug test: kill -9 in the middle of the fix step, then restart. Finished steps replay with no new model call", 45_000);
  });

  await segment("D. SonarQube", 22, async () => {
    await go(`https://sonarcloud.io/summary/overall?id=${SONAR}&branch=main`, "SonarQube Cloud: the quality gate passes on main");
    await beat(9000);
    await go(`https://sonarcloud.io/summary/new_code?id=${SONAR}&pullRequest=7`, "And on the agent's pull request: Tirion's fix passes the gate before anyone merges it");
    await beat(6000);
  });

  await segment("outro", 6, async () => {
    await card("Nightshift", ["Facts from code. Explanations from models. Merges from people.", GITHUB.replace("https://", "")]);
  });

  const seconds = Math.round((Date.now() - started) / 1000);
  const video = page.video();
  await context.close();
  await browser.close();
  server.close();
  const raw = await video.path();
  const target = join(outDir, SPEED < 1 ? "quick-test.webm" : "nightshift-demo.webm");
  copyFileSync(raw, target);
  console.log(`done: ${seconds}s total${seconds > 170 && SPEED === 1 ? "  WARNING: close to or over 3 minutes, trim the segment budgets" : ""}\nvideo: ${target}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
