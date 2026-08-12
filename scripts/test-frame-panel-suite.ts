#!/usr/bin/env node

import assert from "node:assert/strict";
import path from "node:path";
import { PanelSuiteSchema, readPanel, readPanelSuite, resolveSuitePanel } from "./frame-fixed-panel.ts";

const manifestPath = path.resolve("config/frame-utah-slv-panel-suite-v1.json");
const suite = await readPanelSuite(manifestPath);
const expectedCities = [
  "salt-lake-city",
  "millcreek",
  "cottonwood-heights",
  "holladay",
  "sandy",
  "draper",
  "bluffdale",
  "herriman",
  "kearns",
  "magna",
  "midvale",
  "murray",
  "riverton",
  "south-jordan",
  "south-salt-lake",
  "taylorsville",
  "west-jordan",
  "west-valley-city",
];
assert.deepEqual(suite.panels.map((panel) => panel.citySlug), expectedCities);
assert.deepEqual(suite.scheduledCities, ["salt-lake-city", "millcreek"]);

const expectedIntents = ["roofing-contractor", "roof-repair", "roof-replacement"];
for (const entry of suite.panels) {
  const panel = await resolveSuitePanel(manifestPath, entry.citySlug);
  assert.equal(panel.panelId, entry.panelId);
  assert.equal(panel.city, entry.city);
  assert.deepEqual(panel.providers, ["chatgpt", "perplexity", "gemini"]);
  assert.deepEqual(panel.prompts.map((prompt) => prompt.intent), expectedIntents);
  assert.ok(panel.prompts.every((prompt) => prompt.text.includes(entry.city)));
  assert.equal(panel.providers.length * panel.prompts.length, 9);
  assert.equal(panel.target.domain, "framerestorationutah.com");
}

assert.equal(
  suite.panels.filter((panel) => panel.identityEvidence !== "measurement-only-pending-current-profile-service-area-verification").length,
  2,
);
assert.ok(suite.scheduledCities.every((citySlug) => {
  const panel = suite.panels.find((candidate) => candidate.citySlug === citySlug);
  return panel && panel.identityEvidence !== "measurement-only-pending-current-profile-service-area-verification";
}));
await assert.rejects(() => resolveSuitePanel(manifestPath, "not-a-city"), /not declared/);

assert.throws(() => PanelSuiteSchema.parse({
  ...suite,
  scheduledCities: ["sandy"],
}), /cannot be scheduled until current identity evidence is verified/);
assert.throws(() => PanelSuiteSchema.parse({
  ...suite,
  scheduledCities: ["not-a-city"],
}), /must identify a panel/);
assert.throws(() => PanelSuiteSchema.parse({
  ...suite,
  scheduledCities: ["salt-lake-city", "salt-lake-city"],
}), /scheduled city slugs must be unique/);

const mismatched = await readPanel(path.resolve("config/frame-utah-slc-panel-v1.json"));
assert.equal(mismatched.city, "Salt Lake City");

console.log("PASS Frame SLV suite: 18 fixed cities, 162 bounded rows, exact intents, two-city schedule boundary, and fail-closed lookup");
