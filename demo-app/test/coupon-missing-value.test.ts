import assert from "node:assert/strict";
import { test } from "node:test";
import { applyCoupon, createOrder } from "../src/handlers.js";

test("applyCoupon leaves the total unchanged for a coupon without a ':value' part", () => {
  assert.equal(applyCoupon(20, "SAVE"), 20);
});

test("createOrder accepts a coupon without a ':value' part", () => {
  const items = [{ sku: "A1", price: 10, qty: 2 }];
  assert.deepEqual(createOrder({ items, coupon: "SAVE" }), { status: 201, body: { orderId: "order-1-2000", total: 20 } });
});
