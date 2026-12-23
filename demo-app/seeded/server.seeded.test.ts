// Not part of `npm test`: see handlers.seeded.test.ts.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { createLogger } from "../src/logger.js";
import { createApp } from "../src/server.js";

const lines: string[] = [];
const server = createApp(createLogger((line) => lines.push(line)));
let base = "";

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function errorLogs(): Array<Record<string, unknown>> {
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((entry) => entry.level === "error" && entry.msg === "unhandled error");
}

async function call(path: string, init?: RequestInit): Promise<number> {
  const response = await fetch(`${base}${path}`, init);
  await response.text();
  return response.status;
}

const post = (body: string): RequestInit => ({ method: "POST", headers: { "content-type": "application/json" }, body });

test("each seeded bug logs a real error with class, message and a stack frame in handlers.ts", async () => {
  assert.equal(await call("/users/7"), 500);
  assert.equal(await call("/orders", post(JSON.stringify({ items: [{ sku: "B2", price: 25, qty: 1 }], coupon: "SAVE10" }))), 500);
  assert.equal(await call("/orders?limit=-1"), 500);
  const expected = [
    ["TypeError", "getUserProfile"],
    ["TypeError", "applyCoupon"],
    ["RangeError", "buildPage"]
  ] as const;
  for (const [errorClass, fn] of expected) {
    const frame = new RegExp(`at ${fn} .*handlers\\.ts:\\d+:\\d+`);
    const entry = errorLogs().find((candidate) => candidate.errorClass === errorClass && frame.test(String(candidate.stack)));
    assert.ok(entry, `${errorClass} in ${fn} logged`);
  }
  assert.ok(errorLogs().some((entry) => /reading 'trim'/.test(String(entry.message))));
});

test("inventory timeout logs an ETIMEDOUT error", async () => {
  assert.equal(await call("/inventory"), 500);
  const entry = errorLogs().find((candidate) => candidate.errorClass === "UpstreamTimeoutError");
  assert.ok(entry);
  assert.equal(entry.code, "ETIMEDOUT");
});
