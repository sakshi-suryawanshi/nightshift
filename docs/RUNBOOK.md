# Runbook

*Skeleton, written in Step 2. Start, stop, pull-the-plug and reboot recovery are filled in with the supervisor in Step 4.*

## Check the repo is healthy

```bash
npm ci
npm run typecheck
npm test
npm run check:scaffold
npm run check:omega-scope
```

## Run the demo app and its traffic

```bash
LOG_FILE=runs/demo/app.log npm run demo:server
npm run demo:traffic -- --hours 6 --speed 1      # real time
npm run demo:traffic -- --hours 0.1 --speed 60   # accelerated
```

## SonarQube Cloud

Project `sakshi-suryawanshi_nightshift` in organization `sakshi-suryawanshi`. CI runs the scan with the `SONAR_TOKEN` repository secret. Automatic Analysis must be off, because CI does the scan.

## Operating the agents

To be written in Step 4: start, stop, pull-the-plug, restart and reboot recovery.
