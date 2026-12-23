import assert from "node:assert/strict";
import { test } from "node:test";
import { listOrders } from "../src/handlers.js";

test("listOrders rejects a negative limit with 400 instead of throwing RangeError", () => {
  assert.deepEqual(listOrders("-1"), { status: 400, body: { error: "invalid_limit" } });
});

test("listOrders rejects other limits that are invalid array lengths", () => {
  for (const raw of ["1.5", "-0.5", "4294967296", "Infinity", "-Infinity"]) {
    assert.equal(listOrders(raw).status, 400, `limit ${raw}`);
  }
});

test("listOrders still accepts zero and small positive limits", () => {
  assert.deepEqual(listOrders("0"), { status: 200, body: { count: 0, orders: [] } });
  assert.equal(listOrders("3").status, 200);
});
