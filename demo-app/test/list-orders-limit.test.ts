import assert from "node:assert/strict";
import { test } from "node:test";
import { listOrders } from "../src/handlers.js";

test("listOrders rejects a negative limit with 400 instead of throwing RangeError", () => {
  assert.equal(listOrders("-1").status, 400);
});

test("listOrders rejects non-integer, infinite and oversized limits with 400", () => {
  for (const raw of ["1.5", "Infinity", "-Infinity", "99999999999"]) {
    assert.equal(listOrders(raw).status, 400, raw);
  }
});

test("listOrders still accepts zero and a normal limit", () => {
  assert.deepEqual(listOrders("0"), { status: 200, body: { count: 0, orders: [] } });
  assert.equal(listOrders("3").status, 200);
});
