import assert from "node:assert/strict";
import { test } from "node:test";
import { createLogger, errorFields } from "../src/logger.js";

test("createLogger writes one JSON object per call", () => {
  const lines: string[] = [];
  const logger = createLogger((line) => lines.push(line), () => new Date("2026-12-23T01:02:03.000Z"));
  logger.log("warn", "hello", { route: "GET /x" });
  assert.deepEqual(JSON.parse(lines[0]), { ts: "2026-12-23T01:02:03.000Z", level: "warn", msg: "hello", route: "GET /x" });
});

test("errorFields captures class, message, stack and code", () => {
  const err = Object.assign(new TypeError("boom"), { code: "E_BOOM" });
  const fields = errorFields(err);
  assert.equal(fields.errorClass, "TypeError");
  assert.equal(fields.message, "boom");
  assert.equal(fields.code, "E_BOOM");
  assert.match(String(fields.stack), /TypeError: boom/);
});

test("errorFields omits code when absent and handles non-Error values", () => {
  assert.equal("code" in errorFields(new Error("x")), false);
  assert.deepEqual(errorFields("plain"), { errorClass: "NonError", message: "plain" });
  assert.deepEqual(errorFields({ a: 1 }), { errorClass: "NonError", message: '{"a":1}' });
  assert.deepEqual(errorFields(undefined), { errorClass: "NonError", message: "unknown" });
});
