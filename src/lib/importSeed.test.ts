import { test } from "node:test";
import assert from "node:assert/strict";
import { buildImportPlan, skippedPart, type ImportedSettings } from "./novelai";

const settings = (seed: number | null): ImportedSettings => ({
  prompt: "1girl, beach",
  negativePrompt: "",
  characters: [],
  characterNegatives: [],
  characterPositions: null,
  width: null,
  height: null,
  steps: null,
  scale: null,
  seed,
  model: null,
  source: null,
  sampler: null,
  noiseSchedule: null,
  skipCfgAboveSigma: null,
});

test("an imported image's seed fills in Seed", () => {
  const plan = buildImportPlan(settings(123456789));
  assert.equal(plan.values.seed, 123456789);
  assert.ok(plan.applied.some((a) => a.label === "Seed" && a.value.startsWith("123456789")));
});

test("no seed, or one outside NovelAI's range, leaves Seed alone", () => {
  assert.equal(buildImportPlan(settings(null)).values.seed, undefined);
  const big = buildImportPlan(settings(2 ** 40));
  assert.equal(big.values.seed, undefined);
  assert.ok(big.skipped.some((x) => x.startsWith("Seed")));
});

test("every imported item belongs to a tickbox", () => {
  const plan = buildImportPlan({ ...settings(5), characters: ["girl"], characterNegatives: [""], width: 832, height: 1216, steps: 28, scale: 5 });
  assert.ok(plan.applied.every((a) => a.part !== undefined));
  assert.equal(plan.applied.find((a) => a.label === "Steps")?.part, "settings");
  assert.equal(skippedPart("Seed 99: outside"), "seed");
  assert.equal(skippedPart("Characters: V4 takes 6"), "characters");
  assert.equal(skippedPart("Resolution: 4000×4000"), "settings");
});
