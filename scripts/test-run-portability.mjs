import assert from "node:assert/strict";
import {
  buildRunBundle,
  buildSourceLevelCsv,
  mergeScrapeRuns,
  normalizeScrapeRun,
  parseRunBundle,
} from "../lib/shared/run-portability.mjs";

const legacyRun = {
  provider: "perplexity",
  prompt: "Best roofer in Heber City?",
  promptTags: ["market:utah", "service:roofing", "location:heber-city", "intent:buying"],
  answer: "Example answer naming Frame Restoration Utah.",
  sources: ["https://example.com/list", "https://www.framerestorationutah.com/locations/heber-city"],
  createdAt: "2026-07-26T12:00:00-06:00",
  visibilityScore: 74.4,
  sentiment: "positive",
  brandMentions: ["Frame Restoration Utah"],
  competitorMentions: ["Example Roofing"],
};

const normalized = normalizeScrapeRun(legacyRun);
assert.match(normalized.runId, /^run-/);
assert.equal(normalized.market, "utah");
assert.equal(normalized.service, "roofing");
assert.equal(normalized.location, "heber-city");
assert.equal(normalized.intent, "buying");
assert.equal(normalized.visibilityScore, 74);
assert.deepEqual(normalized.sources, legacyRun.sources);

const bundle = buildRunBundle([legacyRun], {
  workspaceId: "frame-utah",
  brandName: "Frame Restoration Utah",
  websites: ["https://www.framerestorationutah.com"],
});
assert.equal(bundle.kind, "geo-aeo-run-bundle");
assert.equal(parseRunBundle(bundle).length, 1);

const merged = mergeScrapeRuns([normalized], [normalized]);
assert.equal(merged.length, 1, "same run must deduplicate by stable runId");

const csv = buildSourceLevelCsv(bundle.runs, bundle.workspace.websites);
assert.match(csv, /"Run ID","Created At"/);
assert.match(csv, /"https:\/\/example\.com\/list","example\.com"/);
assert.match(csv, /"https:\/\/www\.framerestorationutah\.com\/locations\/heber-city","framerestorationutah\.com"/);
assert.match(csv, /"yes","Frame Restoration Utah"/);

assert.throws(
  () => parseRunBundle({ schemaVersion: 2, kind: "geo-aeo-run-bundle", runs: [] }),
  /unsupported schemaVersion/,
);

console.log("run portability tests passed");
