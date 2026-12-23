# Automatic demo video

One command records the whole demo video, so nobody has to screen-record anything.

```bash
cd demo-video
npm install
node record.mjs          # about 3 minutes, writes out/nightshift-demo.webm
QUICK=1 node record.mjs  # same flow with short pauses, for a test (out/quick-test.webm)
```

It needs Google Chrome installed (set `CHROME_CHANNEL=chromium` to use Playwright's own Chromium after `npx playwright-core install chromium`).
It opens a visible-to-nobody headless Chrome, so you can keep working while it records.

## What the video shows (everything on screen is real)

| Time | Segment | Source |
|---|---|---|
| 0:00 | Title card | |
| 0:05 | Built with Tirion | GitHub commits page, pull request #7 (the fix written by headless Tirion), `docs/ARCHITECTURE.md` |
| 0:37 | Agents at work | live output of `npm run status`, first and last events of `runs/night-shift.log` |
| 0:59 | Morning report | `runs/morning-report.html`, then the draft pull requests on GitHub |
| 1:23 | Pull the plug | the real `kill -9` and resume events from the overnight log, then a live `npm run demo:plug` |
| 2:15 | SonarQube | the quality gate on `main` and on pull request #7 |
| 2:37 | Closing card | |

Captions are drawn on the page, so no voice-over is needed. Add your own voice or music in any editor.

## How it works

- `record.mjs` starts a tiny web server bound to `127.0.0.1`. It can stream only two fixed commands (`npm run status` and `npm run demo:plug`) and two views of `runs/night-shift.log`. Nothing from a URL is ever run.
- Playwright drives Chrome with video recording on and walks through the segments. Each segment has a time budget, so the total stays under 3 minutes. If a page loads slowly, the script prints a warning and keeps going.
- If the script prints `WARNING: over 3 minutes`, shorten the budgets passed to `segment(...)` in `record.mjs`.

## Limits

- The Tirion desktop or terminal session cannot be captured by a browser. The "built with Tirion" segment shows the repository and the Tirion-written pull request instead. If you want to show the Tirion session itself, record 15 seconds of it and put it at the start in any video editor.
- The output is `.webm`. YouTube and most editors accept it. To get an mp4, convert it with any tool you have, for example QuickTime Player's export or `ffmpeg -i out/nightshift-demo.webm out/nightshift-demo.mp4`.
- `npm run status` reads the local `.nightshift/state` folder, which is git-ignored. Run the script on the machine that did the overnight run.
- The GitHub and SonarQube pages are loaded live, so the video shows their state at the time you record.
