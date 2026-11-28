import { test } from "node:test";
import assert from "node:assert/strict";
import { TagIndex, actionTagsIn, applyCompletion, findSuggestions, partnerTags } from "./tagAutocomplete";

const index = new TagIndex([
  ["solo", "general", 5_000_000, []],
  ["hug", "general", 90_000, []],
  ["hug from behind", "general", 20_000, []],
  ["holding hands", "general", 60_000, []],
  ["kiss", "general", 80_000, []],
  ["tail", "general", 900_000, []],
  ["target", "general", 3_000, []],
]);
const names = (r: ReturnType<typeof findSuggestions>) => r?.matches.map((m) => m.name) ?? [];
const at = (text: string, others: string[] = [], force = false, prefixes?: boolean) =>
  findSuggestions(index, text, text.length, force, others, prefixes);

test("a tag after an action prefix is completed with the prefix kept", () => {
  const r = at("1girl, source#hu");
  assert.deepEqual(names(r), ["source#hug", "source#hug from behind"]);
  assert.equal(r?.start, "1girl, ".length);
  // Inserting it adds the usual comma.
  const [text] = applyCompletion("1girl, source#hu", r!.start, r!.end, "source#hug");
  assert.equal(text, "1girl, source#hug, ");
});

test("a tag already used with that prefix isn't offered again, but is with another", () => {
  assert.deepEqual(names(at("source#hug, source#hu")), ["source#hug from behind"]);
  assert.deepEqual(names(at("target#hug, source#hu")), ["source#hug", "source#hug from behind"]);
});

test("typing the start of a prefix offers it in character prompts, not before 3 letters", () => {
  assert.deepEqual(names(at("tar", [], false, true)).slice(0, 2), ["target#", "target"]);
  assert.ok(!names(at("so", [], false, true)).includes("source#"));
  assert.ok(!names(at("tar")).includes("target#"));
  // A prefix goes in with no comma, ready for its tag.
  assert.deepEqual(applyCompletion("1girl, tar", 7, 10, "target#"), ["1girl, target#", 14]);
});

test("another character's action tags are offered completed for this one", () => {
  const others = ["1boy, source#hug, mutual#holding hands", "1girl, target#kiss"];
  assert.deepEqual(partnerTags(others, "1girl"), ["target#hug", "mutual#holding hands", "source#kiss"]);
  // Ones this character already has are left out.
  assert.deepEqual(partnerTags(others, "1girl, target#hug"), ["mutual#holding hands", "source#kiss"]);
  // Typing the prefix or the tag finds them, first.
  assert.deepEqual(names(at("1girl, tar", others)).slice(0, 2), ["target#hug", "target#"]);
  assert.equal(names(at("1girl, hu", others))[0], "target#hug");
  assert.deepEqual(names(at("1girl, mutual#", others)), ["mutual#holding hands"]);
  // Ctrl+Space on an empty tag lists them all.
  assert.deepEqual(names(at("1girl, ", others, true)), ["target#hug", "mutual#holding hands", "source#kiss"]);
});

test("action tags are read through weights and brackets", () => {
  assert.deepEqual(actionTagsIn("1girl, 1.2::source#hug::, {target#kiss}, source#"), ["source#hug", "target#kiss"]);
});
