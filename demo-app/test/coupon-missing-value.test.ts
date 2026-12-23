import assert from "node:assert/strict";
import { test } from "node:test";
import { applyCoupon, createOrder } from "../src/handlers.js";

test("createOrder does not crash on a coupon without a ':value' part", () => {
  const items = [{ sku: "A1", price: 10, qty: 2 }];
  assert.deepEqual(createOrder({ items, coupon: "SAVE" }), { status: 201, body: { orderId: "order-1-2000", total: 20 } });
});

test("applyCoupon leaves the total unchanged when the coupon has no value", () => {
  assert.equal(applyCoupon(20, "SAVE"), 20);
});
