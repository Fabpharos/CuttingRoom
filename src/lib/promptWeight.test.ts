import { test } from "node:test";
import assert from "node:assert/strict";
import { adjustWeight, emphasisRuns, type WeightEdit } from "./promptWeight";

// Applies an edit; the selection is shown as [ ] (or | for a cursor).
function run(marked: string, delta: number): string {
  const a = marked.search(/[|[]/);
  const b = marked.includes("[") ? marked.indexOf("]") - 1 : a;
  const text = marked.replace(/[|[\]]/g, "");
  const e = adjustWeight(text, a, b, delta) as WeightEdit;
  if (!e) return "null";
  const out = text.slice(0, e.from) + e.insert + text.slice(e.to);
  return e.selStart === e.selEnd
    ? out.slice(0, e.selStart) + "|" + out.slice(e.selStart)
    : out.slice(0, e.selStart) + "[" + out.slice(e.selStart, e.selEnd) + "]" + out.slice(e.selEnd);
}

test("the tag at the cursor is wrapped, and the cursor stays in it", () => {
  assert.equal(run("1girl, red h|air, smile", 0.1), "1girl, 1.1::red h|air::, smile");
  assert.equal(run("1girl, red h|air, smile", -0.1), "1girl, 0.9::red h|air::, smile");
  assert.equal(run("|1girl", 0.1), "1.1::|1girl::");
});

test("pressing again changes the number, and reaching 1 removes the group", () => {
  assert.equal(run("a, 1.1::red h|air::, b", 0.1), "a, 1.2::red h|air::, b");
  assert.equal(run("a, 1.1::red h|air::, b", -0.1), "a, red h|air, b");
  assert.equal(run("a, 0.9::x|::", -0.1), "a, 0.8::x|::");
  assert.equal(run("1.25::a, b|::", 0.1), "1.35::a, b|::");
  assert.equal(run("0.6~1.4::t|ag::", 0.1), "0.7~1.5::t|ag::");
});

test("a sentence keeps its period after the ::", () => {
  assert.equal(run("Two girls. She sm|iles at him. Rain.", 0.1), "Two girls. 1.1::She sm|iles at him::. Rain.");
  assert.equal(run("[She smiles at him.]", 0.1), "1.1::[She smiles at him]::.");
  assert.equal(run("x, 1.5 tall|", 0.1), "x, 1.1::1.5 tall|::");
});

test("a selection is wrapped and stays selected for the next press", () => {
  assert.equal(run("[red hair], blue eyes", 0.1), "1.1::[red hair]::, blue eyes");
  assert.equal(run("1.1::[red hair]::, blue eyes", 0.1), "1.2::[red hair]::, blue eyes");
  assert.equal(run("1.1::[red hair]::", -0.1), "[red hair]");
  assert.equal(run("a, [b, 1.2::c]::", 0.1), "null");
  assert.equal(run("a, |, b", 0.1), "null");
});

test("emphasis runs follow groups and brackets", () => {
  const runs = emphasisRuns("a, 1.2::b::, {c}, [d], 0.5~1.5::e::");
  const weightOf = (s: string) => runs.find((r) => r.text.includes(s))!.weight;
  assert.equal(weightOf("a"), 1);
  assert.equal(weightOf("b"), 1.2);
  assert.equal(weightOf("c"), 1.05);
  assert.ok(weightOf("d") < 1);
  assert.equal(weightOf("e"), 1);
  assert.equal(runs.map((r) => r.text).join(""), "a, 1.2::b::, {c}, [d], 0.5~1.5::e::");
});
