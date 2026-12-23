import assert from "node:assert/strict";
import { test } from "node:test";
import { getUserProfile } from "../src/handlers.js";

test("getUserProfile does not throw for users imported without an address", () => {
  // Users 7 and 12 have no address. The call itself must not raise
  // "TypeError: Cannot read properties of undefined (reading 'city')".
  const grace = getUserProfile("7");
  assert.deepEqual(grace, { status: 200, body: { id: 7, name: "Grace", city: null } });

  const brian = getUserProfile("12");
  assert.deepEqual(brian, { status: 200, body: { id: 12, name: "Brian", city: null } });
});
