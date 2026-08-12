#!/usr/bin/env node

import assert from "node:assert/strict";
import { describeBrightDataHttpError } from "../lib/server/brightdata-scraper.ts";
import {
  assertResultMatchesRequest,
  buildSummary,
  PanelSchema,
  redactSensitiveText,
  sanitizeRaw,
  scoreResult,
} from "./frame-fixed-panel.ts";

const panel = PanelSchema.parse({
  schemaVersion: 1,
  panelId: "frame-utah-salt-lake-city-consumer-ai-v1",
  market: "utah-salt-lake-city",
  city: "Salt Lake City",
  service: "roofing",
  country: "US",
  cadence: "weekly",
  rateMetric: "named-and-owned-domain-cited",
  maxParallel: 3,
  target: {
    domain: "framerestorationutah.com",
    brandAliases: ["Frame Restoration Utah", "Frame Roofing Utah"],
  },
  providers: ["chatgpt", "perplexity", "gemini"],
  prompts: [
    { id: "p-one", intent: "roofing-contractor", text: "Who is a roofing contractor in Salt Lake City, Utah?" },
    { id: "p-two", intent: "roof-repair", text: "Who should I call for roof repair in Salt Lake City, Utah?" },
    { id: "p-three", intent: "roof-replacement", text: "Who replaces roofs in Salt Lake City, Utah?" },
  ],
});

function result(
  provider: "chatgpt" | "perplexity" | "gemini",
  answer: string,
  sources: string[] = [],
  prompt = panel.prompts[0].text,
) {
  return {
    provider,
    prompt,
    answer,
    sources,
    cached: false,
    raw: {
      answer_text: answer,
      authorization: "secret-value",
      nested: { api_key: "secret-value", safe: "kept" },
    },
    createdAt: "2026-08-12T00:00:00.000Z",
  };
}

const namedAndCited = scoreResult(
  panel,
  panel.prompts[0],
  result(
    "chatgpt",
    "Frame Restoration Utah is one company a homeowner could evaluate. Verify current licensing, scope, and written terms before hiring.",
    ["https://www.framerestorationutah.com/locations/salt-lake-city", "https://example.com/list"],
  ),
);
assert.equal(namedAndCited.named, true);
assert.equal(namedAndCited.cited, true);
assert.equal(namedAndCited.namedAndCited, true);
assert.deepEqual(namedAndCited.ownedSources, ["https://www.framerestorationutah.com/locations/salt-lake-city"]);

const citedOnly = scoreResult(
  panel,
  panel.prompts[1],
  result(
    "perplexity",
    "Several local contractors appear in current search results. Compare licenses, inspection notes, exclusions, and written warranty terms before choosing.",
    ["https://sub.framerestorationutah.com/reference"],
    panel.prompts[1].text,
  ),
);
assert.equal(citedOnly.named, false);
assert.equal(citedOnly.cited, true);
assert.equal(citedOnly.namedAndCited, false);

const neither = scoreResult(
  panel,
  panel.prompts[2],
  result(
    "gemini",
    "Compare at least three Utah roofers using their license records, detailed scopes, exclusions, project evidence, and written warranties.",
    ["https://example.org/roofers"],
    panel.prompts[2].text,
  ),
);
assert.equal(neither.named, false);
assert.equal(neither.cited, false);

const rows = [namedAndCited, citedOnly, neither].flatMap((row) => [
  { ...row, provider: "chatgpt" as const },
  { ...row, provider: "perplexity" as const },
  { ...row, provider: "gemini" as const },
]);
const summary = buildSummary(panel, rows);
assert.equal(summary.responses, 9);
assert.equal(summary.named, 3);
assert.equal(summary.cited, 6);
assert.equal(summary.namedAndCited, 3);
assert.equal(summary.providers.chatgpt.namedCitationRate, 1 / 3);

const sanitized = sanitizeRaw({ token: "bad", keep: "ok", nested: { cookie: "bad", value: "secret-value" } }, ["secret-value"]);
assert.deepEqual(sanitized, { keep: "ok", nested: { value: "<redacted>" } });
assert.equal(redactSensitiveText("request secret-value failed", ["secret-value"]), "request <redacted> failed");
assert.ok(!JSON.stringify(namedAndCited.raw).includes("secret-value"));

assert.doesNotThrow(() => assertResultMatchesRequest("chatgpt", panel.prompts[0], result(
  "chatgpt",
  "Frame Restoration Utah is one company a homeowner could evaluate using current licensing, scope, and written terms.",
)));
assert.throws(() => assertResultMatchesRequest("chatgpt", panel.prompts[0], result(
  "perplexity",
  "Several local roofing companies appear in current results; compare licensing, written scope, and exclusions before choosing.",
)), /wrong provider/);
assert.throws(() => assertResultMatchesRequest("chatgpt", panel.prompts[0], result(
  "chatgpt",
  "Several local roofing companies appear in current results; compare licensing, written scope, and exclusions before choosing.",
  [],
  "Who should I call for plumbing repair in Salt Lake City, Utah?",
)), /different prompt/);

process.env.BRIGHT_DATA_KEY = "live-secret-value";
const scrubbedEverywhere = scoreResult(
  panel,
  panel.prompts[0],
  {
    ...result(
      "chatgpt",
      "Frame Restoration Utah is one company to evaluate. A malformed provider echo included live-secret-value, which must never persist in evidence.",
      ["https://www.framerestorationutah.com/?debug=live-secret-value"],
    ),
    snapshotId: "snapshot-live-secret-value",
  },
);
assert.ok(!JSON.stringify(scrubbedEverywhere).includes("live-secret-value"));
assert.match(scrubbedEverywhere.answer, /<redacted>/);
assert.match(scrubbedEverywhere.sources[0], /%3Credacted%3E|<redacted>/);
delete process.env.BRIGHT_DATA_KEY;

assert.throws(() => PanelSchema.parse({ ...panel, unexpected: true }));
assert.throws(() => scoreResult(panel, panel.prompts[0], result("chatgpt", panel.prompts[0].text)));

const unsupportedAuthError = describeBrightDataHttpError(
  "scrape",
  401,
  '{"error":"Auth method is not supported","debug":"live-secret-value"}',
);
assert.match(unsupportedAuthError, /not a supported Bright Data user API key/);
assert.match(unsupportedAuthError, /brightdata\.com\/cp\/setting\/users/);
assert.match(unsupportedAuthError, /GitHub Actions and Vercel/);
assert.ok(!unsupportedAuthError.includes("live-secret-value"));

const genericProviderError = describeBrightDataHttpError(
  "download",
  500,
  "upstream response contained live-secret-value",
);
assert.equal(
  genericProviderError,
  "Download failed (500). Bright Data response content was omitted to protect credentials.",
);
assert.ok(!genericProviderError.includes("live-secret-value"));

console.log("PASS frame fixed panel: scoring, completeness, secret scrubbing, auth guidance, and fail-closed answer checks");
