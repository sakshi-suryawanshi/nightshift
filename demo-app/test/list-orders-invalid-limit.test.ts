import assert from "node:assert/strict";
import { test } from "node:test";
import { listOrders } from "../src/handlers.js";

test("listOrders rejects a negative limit with 400 instead of throwing RangeError", () => {
  const response = listOrders("-5");
  assert.deepEqual(response, { status: 400, body: { error: "invalid_limit" } });
});

test("listOrders rejects other limits that are not valid array lengths", () => {
  for (const raw of ["-1", "1.5", "Infinity", "-Infinity", "4294967296"]) {
    assert.equal(listOrders(raw).status, 400, `limit ${raw}`);
  }
});

test("listOrders still accepts zero and positive integer limits", () => {
  assert.deepEqual(listOrders("0"), { status: 200, body: { count: 0, orders: [] } });
  assert.equal(listOrders("3").status, 200);
});
