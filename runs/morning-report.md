# Morning report

Run window: 2026-12-23T03:07:25.052Z to 2026-12-23T09:37:24.518Z (6.5 hours).

Overnight the watcher found 4 incidents in a 6.5-hour run window, opened 3 draft PRs that passed their gate, and had none that failed or went unfinished. The run resumed once after a stop. The first thing to look at is the UpstreamTimeoutError in callInventoryService, seen 6 times, which needs a person.

## Summary

- Incidents found: 4
- Errors seen in total: 32
- Draft PR opened, SonarQube gate passed: 3
- Draft PR opened, SonarQube gate failed: 0
- Needs a person: 1
- Not finished: 0
- Resumes after a stop: 1
- Steps replayed from the journal: 3
- Rate-limit waits: 0
- Supervisor starts: 3

Nothing was merged. Every pull request is a draft that waits for a person.

The process was stopped and restarted 1 time(s). It picked up from the last saved step each time.

## Needs your attention

- UpstreamTimeoutError in callInventoryService (Needs a person): locate: infrastructure failure, not a code bug

## Incidents

### UpstreamTimeoutError in callInventoryService

- Status: Needs a person
- Seen 6 time(s), first 2026-12-23T03:27:57.879Z, last 2026-12-23T08:46:45.607Z
- Location: demo-app/src/handlers.ts:90
- What happened: An UpstreamTimeoutError was raised in callInventoryService with the message 'connect ETIMEDOUT inventory-service:443'.
- What happened: The error was seen 2 times on the GET /inventory route, first at 2026-12-23T03:27:57.879Z and last at 2026-12-23T03:27:59.666Z.
- What happened: The stack trace places the error at demo-app/src/handlers.ts:90:9 in callInventoryService, called from getInventory.
- Hypothesis: inventory-service on port 443 was unreachable or not accepting connections during the 03:27 window, so connection attempts from callInventoryService timed out.

### TypeError in applyCoupon

- Status: Draft PR opened, SonarQube gate passed
- Seen 11 time(s), first 2026-12-23T03:47:41.448Z, last 2026-12-23T07:58:35.210Z
- Location: demo-app/src/handlers.ts:40
- Pull request: #7 https://github.com/sakshi-suryawanshi/nightshift/pull/7
- This incident was resumed after a restart.
- What happened: A TypeError was thrown in applyCoupon at demo-app/src/handlers.ts line 40, column 35.
- What happened: The error message was: Cannot read properties of undefined (reading 'trim').
- What happened: The same error was seen 4 times, first at 2026-12-23T03:47:41.448Z and last at 2026-12-23T03:47:52.637Z.
- Hypothesis: applyCoupon calls .trim() on a value that is undefined, probably a coupon field that is missing from some POST /orders requests, and the code has no guard for that case.

### RangeError in buildPage

- Status: Draft PR opened, SonarQube gate passed
- Seen 8 time(s), first 2026-12-23T03:47:44.024Z, last 2026-12-23T08:21:36.823Z
- Location: demo-app/src/handlers.ts:75
- Pull request: #8 https://github.com/sakshi-suryawanshi/nightshift/pull/8
- What happened: A RangeError with the message "Invalid array length" was thrown in buildPage at demo-app/src/handlers.ts:75 while handling GET /orders.
- What happened: The error was seen 3 times, with first seen at 2026-12-23T03:47:44.024Z and last seen at 2026-12-23T03:47:51.166Z.
- Hypothesis: buildPage passes an invalid value, such as a negative, non-integer, or very large number, to an array constructor or array length setter on the orders listing path, and that value may come from the request or the order data.

### TypeError in getUserProfile

- Status: Draft PR opened, SonarQube gate passed
- Seen 7 time(s), first 2026-12-23T04:40:52.055Z, last 2026-12-23T07:27:43.596Z
- Location: demo-app/src/handlers.ts:34
- Pull request: #9 https://github.com/sakshi-suryawanshi/nightshift/pull/9
- What happened: A TypeError with the message "Cannot read properties of undefined (reading 'city')" was raised in the getUserProfile function.
- What happened: The error is located at demo-app/src/handlers.ts line 34, column 82, in getUserProfile.
- What happened: The error was seen 2 times on the route GET /users/7, first at 2026-12-23T04:40:52.055Z and last at 2026-12-23T04:40:53.519Z.
- Hypothesis: getUserProfile reads a 'city' property from a value that is undefined for user 7, such as a missing user record or a missing nested address object. This has not been verified against the code or data.

