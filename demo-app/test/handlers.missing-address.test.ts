import assert from "node:assert/strict";
import { test } from "node:test";
import { getUserProfile } from "../src/handlers.js";

test("getUserProfile does not crash for users imported without an address", () => {
  for (const id of ["7", "12"]) {
    const response = getUserProfile(id);
    assert.equal(response.status, 200);
    assert.equal((response.body as { city: unknown }).city, null);
  }
});
