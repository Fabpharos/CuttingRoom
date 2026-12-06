import { test } from "node:test";
import assert from "node:assert/strict";
import { shouldFlash } from "./attention";

test("only batches of more than one image that weren't cancelled flash", () => {
  assert.equal(shouldFlash(2, false), true);
  assert.equal(shouldFlash(25, false), true);
  assert.equal(shouldFlash(1, false), false);
  assert.equal(shouldFlash(0, false), false);
  assert.equal(shouldFlash(5, true), false);
});
