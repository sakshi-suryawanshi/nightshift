import assert from "node:assert/strict";
import { test } from "node:test";
import { getUserProfile } from "../src/handlers.js";

test("getUserProfile does not throw for users imported without an address", () => {
  for (const id of ["7", "12"]) {
    let response;
    assert.doesNotThrow(() => {
      response = getUserProfile(id);
    }, /Cannot read properties of undefined \(reading 'city'\)/);
    assert.equal((response as unknown as { status: number }).status, 200);
    assert.equal((response as unknown as { body: { city: unknown } }).body.city, null);
  }
});
