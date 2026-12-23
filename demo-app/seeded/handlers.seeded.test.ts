// These tests pin the seeded bugs as they are today. They are NOT part of `npm test`, because a correct
// fix must make them fail. Run them with `npm run test:seeded` to prove the demo still contains its bugs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyCoupon, buildPage, createOrder, getInventory, getUserProfile, listOrders, UpstreamTimeoutError } from "../src/handlers.js";

test("seeded bug 1: user without an address throws TypeError", () => {
  assert.throws(() => getUserProfile("7"), TypeError);
  assert.throws(() => getUserProfile("12"), TypeError);
});

test("seeded bug 2: coupon without a value throws TypeError", () => {
  assert.throws(() => applyCoupon(100, "SAVE10"), TypeError);
  assert.throws(() => createOrder({ items: [{ sku: "B2", price: 25, qty: 1 }], coupon: "WELCOME" }), TypeError);
});

test("seeded bug 3: negative page size throws RangeError", () => {
  assert.throws(() => buildPage(-1), RangeError);
  assert.throws(() => listOrders("-5"), RangeError);
});

test("infrastructure timeout: the default inventory upstream rejects with ETIMEDOUT", async () => {
  await assert.rejects(getInventory(), (err: unknown) => err instanceof UpstreamTimeoutError && err.code === "ETIMEDOUT");
});
