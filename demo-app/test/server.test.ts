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

function logged(): Array<Record<string, unknown>> {
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

function errorLogs(): Array<Record<string, unknown>> {
  return logged().filter((entry) => entry.level === "error" && entry.msg === "unhandled error");
}

async function call(path: string, init?: RequestInit): Promise<number> {
  const response = await fetch(`${base}${path}`, init);
  await response.text();
  return response.status;
}

const post = (body: string): RequestInit => ({ method: "POST", headers: { "content-type": "application/json" }, body });

test("healthy requests return 2xx and log at info", async () => {
  assert.equal(await call("/health"), 200);
  assert.equal(await call("/users/1"), 200);
  assert.equal(await call("/orders?limit=3"), 200);
  assert.equal(await call("/orders", post(JSON.stringify({ items: [{ sku: "A1", price: 1, qty: 1 }] }))), 201);
  assert.equal(errorLogs().length, 0);
});

test("expected 4xx are logged as warn, never as error", async () => {
  assert.equal(await call("/users/9999"), 404);
  assert.equal(await call("/orders?limit=abc"), 400);
  assert.equal(await call("/orders", post("{not json")), 400);
  assert.equal(await call("/orders", post(JSON.stringify({ items: [] }))), 400);
  assert.equal(await call("/nope"), 404);
  assert.equal(errorLogs().length, 0);
  assert.ok(logged().some((entry) => entry.level === "warn" && entry.route === "GET /users/9999"));
});

test("a failing handler is logged as an error with its class and stack, and answered with 500", async () => {
  const broken = createApp(createLogger((line) => lines.push(line)), async () => {
    throw new RangeError("synthetic failure");
  });
  await new Promise<void>((resolve) => broken.listen(0, "127.0.0.1", resolve));
  try {
    const port = (broken.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${port}/anything`);
    await response.text();
    assert.equal(response.status, 500);
    const entry = errorLogs().find((candidate) => candidate.errorClass === "RangeError");
    assert.ok(entry);
    assert.equal(entry.message, "synthetic failure");
    assert.match(String(entry.stack), /RangeError: synthetic failure/);
  } finally {
    await new Promise<void>((resolve) => broken.close(() => resolve()));
  }
});
