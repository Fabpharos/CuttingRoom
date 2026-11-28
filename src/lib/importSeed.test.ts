import { test } from "node:test";
import assert from "node:assert/strict";
import { buildImportPlan, type ImportedSettings } from "./novelai";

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
