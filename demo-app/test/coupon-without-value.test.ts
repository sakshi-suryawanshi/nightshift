import assert from "node:assert/strict";
import { test } from "node:test";
import { applyCoupon, createOrder } from "../src/handlers.js";

test("applyCoupon leaves the total unchanged for a coupon without a value", () => {
  assert.equal(applyCoupon(100, "SAVE10"), 100);
});

test("createOrder accepts a coupon without a value and charges the full total", () => {
  const items = [{ sku: "B2", price: 25, qty: 1 }];
  assert.deepEqual(createOrder({ items, coupon: "WELCOME" }), {
    status: 201,
    body: { orderId: "order-1-2500", total: 25 },
  });
});
