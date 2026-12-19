import { test } from "node:test";
import assert from "node:assert/strict";
import { neighbourImage } from "./editedCopies";

const names = ["a.png", "a_edited.png", "a_edited 2.png", "b.gif", "b_edited.png", "c_edited.png", "d.png", "d_edited.png"];

test("previous and next step over edited copies", () => {
  assert.equal(neighbourImage(names, "a.png", 1), "b.gif");
  assert.equal(neighbourImage(names, "b.gif", -1), "a.png");
});

test("a copy whose original isn't in the folder is still reached", () => {
  assert.equal(neighbourImage(names, "b.gif", 1), "c_edited.png");
  assert.equal(neighbourImage(names, "d.png", -1), "c_edited.png");
});

test("from a copy, the arrows go to its neighbours; the ends stop", () => {
  assert.equal(neighbourImage(names, "a_edited.png", -1), "a.png");
  assert.equal(neighbourImage(names, "a_edited.png", 1), "b.gif");
  assert.equal(neighbourImage(names, "d.png", 1), null);
  assert.equal(neighbourImage(names, "a.png", -1), null);
  assert.equal(neighbourImage(names, "gone.png", 1), null);
});
