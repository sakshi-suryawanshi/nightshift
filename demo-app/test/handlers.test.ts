import assert from "node:assert/strict";
import { test } from "node:test";
import { applyCoupon, buildPage, createOrder, getInventory, getUserProfile, listOrders, UpstreamTimeoutError } from "../src/handlers.js";

test("getUserProfile returns the city for a user with an address", () => {
  assert.deepEqual(getUserProfile("1"), { status: 200, body: { id: 1, name: "Ada", city: "LONDON" } });
});

test("getUserProfile returns 404 for an unknown user (expected noise)", () => {
  assert.equal(getUserProfile("9999").status, 404);
});

test("seeded bug 1: user without an address throws TypeError", () => {
  assert.throws(() => getUserProfile("7"), TypeError);
  assert.throws(() => getUserProfile("12"), TypeError);
});

test("createOrder totals items and applies a well-formed coupon", () => {
  const items = [{ sku: "A1", price: 10, qty: 2 }];
  assert.deepEqual(createOrder({ items }), { status: 201, body: { orderId: "order-1-2000", total: 20 } });
  assert.deepEqual(createOrder({ items, coupon: "PCT:10" }), { status: 201, body: { orderId: "order-1-1800", total: 18 } });
});

test("createOrder rejects malformed bodies with 400", () => {
  assert.equal(createOrder("nope").status, 400);
  assert.equal(createOrder({ items: [] }).status, 400);
  assert.equal(createOrder({ items: [{ sku: 1 }] }).status, 400);
  assert.equal(createOrder({}).status, 400);
});

test("seeded bug 2: coupon without a value throws TypeError", () => {
  assert.throws(() => applyCoupon(100, "SAVE10"), TypeError);
  assert.throws(() => createOrder({ items: [{ sku: "B2", price: 25, qty: 1 }], coupon: "WELCOME" }), TypeError);
});

test("listOrders returns a page and rejects a non-numeric limit (expected noise)", () => {
  assert.deepEqual(listOrders("2"), { status: 200, body: { count: 2, orders: ["order-1", "order-2"] } });
  assert.equal(listOrders("abc").status, 400);
});

test("seeded bug 3: negative page size throws RangeError", () => {
  assert.throws(() => buildPage(-1), RangeError);
  assert.throws(() => listOrders("-5"), RangeError);
});

test("infrastructure timeout: inventory upstream rejects with ETIMEDOUT", async () => {
  await assert.rejects(getInventory(), (err: unknown) => err instanceof UpstreamTimeoutError && err.code === "ETIMEDOUT");
  assert.deepEqual(await getInventory(async () => 5), { status: 200, body: { stock: 5 } });
});
