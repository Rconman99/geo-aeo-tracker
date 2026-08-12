#!/usr/bin/env node

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import { z } from "zod";
import { runAiScraper } from "../lib/server/brightdata-scraper.ts";

const ProviderSchema = z.enum(["chatgpt", "perplexity", "gemini"]);

export const PanelSchema = z.object({
  schemaVersion: z.literal(1),
  panelId: z.string().regex(/^[a-z0-9-]+$/),
  market: z.string().regex(/^[a-z0-9-]+$/),
  city: z.string().min(2),
  service: z.string().regex(/^[a-z0-9-]+$/),
  country: z.string().regex(/^[A-Z]{2}$/),
  cadence: z.literal("weekly"),
  rateMetric: z.literal("named-and-owned-domain-cited"),
  maxParallel: z.number().int().min(1).max(3),
  target: z.object({
    domain: z.string().min(3),
    brandAliases: z.array(z.string().min(4)).min(1),
  }).strict(),
  providers: z.array(ProviderSchema).length(3).refine(
    (items) => new Set(items).size === items.length,
    "providers must be unique",
  ),
  prompts: z.array(z.object({
    id: z.string().regex(/^[a-z0-9-]+$/),
    intent: z.string().regex(/^[a-z0-9-]+$/),
    text: z.string().min(20),
  }).strict()).length(3).refine(
    (items) => new Set(items.map((item) => item.id)).size === items.length,
    "prompt ids must be unique",
  ),
}).strict();

export const PanelSuiteSchema = z.object({
  schemaVersion: z.literal(1),
  suiteId: z.string().regex(/^[a-z0-9-]+$/),
  market: z.string().regex(/^[a-z0-9-]+$/),
  scheduledCities: z.array(z.string().regex(/^[a-z0-9-]+$/)).min(1).refine(
    (items) => new Set(items).size === items.length,
    "scheduled city slugs must be unique",
  ),
  panels: z.array(z.object({
    citySlug: z.string().regex(/^[a-z0-9-]+$/),
    city: z.string().min(2),
    panelId: z.string().regex(/^[a-z0-9-]+$/),
    config: z.string().regex(/^config\/[a-z0-9-]+\.json$/),
    identityEvidence: z.enum([
      "verified-profile-city",
      "saved-service-area-observed",
      "measurement-only-pending-current-profile-service-area-verification",
    ]),
  }).strict()).min(1).refine(
    (items) => new Set(items.map((item) => item.citySlug)).size === items.length,
    "suite city slugs must be unique",
  ).refine(
    (items) => new Set(items.map((item) => item.panelId)).size === items.length,
    "suite panel ids must be unique",
  ),
}).strict().superRefine((suite, context) => {
  for (const citySlug of suite.scheduledCities) {
    const panel = suite.panels.find((candidate) => candidate.citySlug === citySlug);
    if (!panel) {
      context.addIssue({
        code: "custom",
        path: ["scheduledCities"],
        message: `${citySlug} must identify a panel in the suite`,
      });
    } else if (panel.identityEvidence === "measurement-only-pending-current-profile-service-area-verification") {
      context.addIssue({
        code: "custom",
        path: ["scheduledCities"],
        message: `${citySlug} cannot be scheduled until current identity evidence is verified`,
      });
    }
  }
});

type Panel = z.infer<typeof PanelSchema>;
type PanelSuite = z.infer<typeof PanelSuiteSchema>;
type Provider = z.infer<typeof ProviderSchema>;
type ScrapeResult = Awaited<ReturnType<typeof runAiScraper>>;

const ScrapeResultSchema = z.object({
  provider: ProviderSchema,
  prompt: z.string(),
  answer: z.string(),
  sources: z.array(z.url()),
  snapshotId: z.string().optional(),
  cached: z.boolean(),
  raw: z.unknown(),
  createdAt: z.iso.datetime(),
}).passthrough();

type ScoredRow = {
  provider: Provider;
  promptId: string;
  intent: string;
  prompt: string;
  createdAt: string;
  named: boolean;
  cited: boolean;
  namedAndCited: boolean;
  matchedAliases: string[];
  ownedSources: string[];
  sources: string[];
  sourceDomains: string[];
  answer: string;
  answerSha256: string;
  rawSha256: string;
  snapshotId?: string;
  raw: unknown;
};

export function assertResultMatchesRequest(
  provider: Provider,
  prompt: Panel["prompts"][number],
  result: Pick<ScrapeResult, "provider" | "prompt">,
): void {
  assert.equal(result.provider, provider, `${prompt.id} returned the wrong provider`);
  assert.equal(
    normalizeWords(result.prompt),
    normalizeWords(prompt.text),
    `${provider} returned a different prompt for ${prompt.id}`,
  );
}

const SENSITIVE_KEY = /api[_-]?key|authorization|cookie|credential|password|secret|token/i;

function normalizeWords(value: string): string {
  return value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function domainOf(value: string): string {
  try {
    return new URL(value).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

function belongsToDomain(sourceUrl: string, targetDomain: string): boolean {
  const source = domainOf(sourceUrl);
  const target = targetDomain.toLowerCase().replace(/^www\./, "");
  return source === target || source.endsWith(`.${target}`);
}

function sha256(value: unknown): string {
  const serialized = typeof value === "string" ? value : JSON.stringify(value);
  return createHash("sha256").update(serialized).digest("hex");
}

export function redactSensitiveText(value: string, secretValues: string[]): string {
  let clean = value;
  for (const secret of secretValues.filter(Boolean)) {
    clean = clean.split(secret).join("<redacted>");
  }
  return clean;
}

export function sanitizeRaw(value: unknown, secretValues: string[] = []): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeRaw(item, secretValues));
  }

  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY.test(key) || key.toLowerCase() === "answer_html") continue;
      result[key] = sanitizeRaw(item, secretValues);
    }
    return result;
  }

  if (typeof value === "string") {
    return redactSensitiveText(value, secretValues);
  }

  return value;
}

function assertUsableAnswer(answer: string, prompt: string): void {
  const trimmed = answer.trim();
  assert.ok(trimmed.length >= 60, "answer is too short to score reliably");
  assert.notEqual(normalizeWords(trimmed), normalizeWords(prompt), "answer only echoed the prompt");
  assert.ok(!/^https?:\/\/\S+$/i.test(trimmed), "answer only contained a URL");
}

export function scoreResult(
  panel: Panel,
  prompt: Panel["prompts"][number],
  result: ScrapeResult,
): ScoredRow {
  assertUsableAnswer(result.answer, prompt.text);
  const normalizedAnswer = normalizeWords(result.answer);
  const matchedAliases = panel.target.brandAliases.filter((alias) =>
    normalizedAnswer.includes(normalizeWords(alias))
  );
  const secretValues = [
    process.env.BRIGHT_DATA_KEY ?? "",
    process.env.FRAME_AEO_PROTECTION_BYPASS ?? "",
  ];
  const answer = redactSensitiveText(result.answer, secretValues);
  const sources = result.sources.map((source) => redactSensitiveText(source, secretValues));
  const ownedSources = sources.filter((source) =>
    belongsToDomain(source, panel.target.domain)
  );
  const raw = sanitizeRaw(result.raw, secretValues);

  return {
    provider: ProviderSchema.parse(result.provider),
    promptId: prompt.id,
    intent: prompt.intent,
    prompt: prompt.text,
    createdAt: result.createdAt,
    named: matchedAliases.length > 0,
    cited: ownedSources.length > 0,
    namedAndCited: matchedAliases.length > 0 && ownedSources.length > 0,
    matchedAliases,
    ownedSources,
    sources,
    sourceDomains: [...new Set(sources.map(domainOf).filter(Boolean))].sort(),
    answer,
    answerSha256: sha256(answer),
    rawSha256: sha256(raw),
    ...(result.snapshotId ? { snapshotId: redactSensitiveText(result.snapshotId, secretValues) } : {}),
    raw,
  };
}

export function buildSummary(panel: Panel, rows: ScoredRow[]) {
  const expected = panel.providers.length * panel.prompts.length;
  assert.equal(rows.length, expected, `expected ${expected} complete rows`);

  const providers = Object.fromEntries(panel.providers.map((provider) => {
    const providerRows = rows.filter((row) => row.provider === provider);
    assert.equal(providerRows.length, panel.prompts.length, `${provider} panel is incomplete`);
    const named = providerRows.filter((row) => row.named).length;
    const cited = providerRows.filter((row) => row.cited).length;
    const namedAndCited = providerRows.filter((row) => row.namedAndCited).length;
    return [provider, {
      prompts: providerRows.length,
      named,
      cited,
      namedAndCited,
      namedRate: named / providerRows.length,
      citationRate: cited / providerRows.length,
      namedCitationRate: namedAndCited / providerRows.length,
    }];
  }));

  const named = rows.filter((row) => row.named).length;
  const cited = rows.filter((row) => row.cited).length;
  const namedAndCited = rows.filter((row) => row.namedAndCited).length;

  return {
    responses: rows.length,
    named,
    cited,
    namedAndCited,
    namedRate: named / rows.length,
    citationRate: cited / rows.length,
    namedCitationRate: namedAndCited / rows.length,
    providers,
  };
}

export async function readPanel(configPath: string): Promise<Panel> {
  const { readFile } = await import("node:fs/promises");
  return PanelSchema.parse(JSON.parse(await readFile(configPath, "utf8")));
}

export async function readPanelSuite(manifestPath: string): Promise<PanelSuite> {
  const { readFile } = await import("node:fs/promises");
  return PanelSuiteSchema.parse(JSON.parse(await readFile(manifestPath, "utf8")));
}

export async function resolveSuitePanel(manifestPath: string, citySlug: string): Promise<Panel> {
  const suite = await readPanelSuite(manifestPath);
  const entry = suite.panels.find((panel) => panel.citySlug === citySlug);
  if (!entry) {
    throw new Error(`city ${citySlug} is not declared in suite ${suite.suiteId}`);
  }
  const panel = await readPanel(path.resolve(entry.config));
  assert.equal(panel.panelId, entry.panelId, `${citySlug} panel id differs from suite manifest`);
  assert.equal(panel.city, entry.city, `${citySlug} city differs from suite manifest`);
  return panel;
}

async function collectResult(
  endpoint: string | undefined,
  provider: Provider,
  prompt: string,
  country: string,
): Promise<ScrapeResult> {
  if (!endpoint) {
    return runAiScraper({ provider, prompt, requireSources: true, country });
  }

  const url = new URL("/api/scrape", endpoint);
  const headers: Record<string, string> = { "content-type": "application/json" };
  const bypass = process.env.FRAME_AEO_PROTECTION_BYPASS;
  if (bypass) headers["x-vercel-protection-bypass"] = bypass;
  const response = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({ provider, prompt, requireSources: true, country }),
  });
  const text = await response.text();
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error(`scrape endpoint returned non-JSON HTTP ${response.status}`);
  }
  if (!response.ok) {
    const message = typeof (payload as { error?: unknown })?.error === "string"
      ? (payload as { error: string }).error
      : `HTTP ${response.status}`;
    throw new Error(`scrape endpoint failed: ${message}`);
  }
  return ScrapeResultSchema.parse(payload) as ScrapeResult;
}

async function runWithLimit<T, R>(
  inputs: T[],
  limit: number,
  task: (input: T) => Promise<R>,
): Promise<R[]> {
  const output = new Array<R>(inputs.length);
  let next = 0;
  async function worker() {
    while (next < inputs.length) {
      const index = next++;
      output[index] = await task(inputs[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, inputs.length) }, worker));
  return output;
}

async function writeAtomic(filePath: string, contents: string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.tmp-${process.pid}`;
  await writeFile(temporary, contents, { encoding: "utf8", flag: "wx" });
  await rename(temporary, filePath);
}

function renderMarkdown(panel: Panel, observedAt: string, summary: ReturnType<typeof buildSummary>, rows: ScoredRow[], runArtifact: string): string {
  const lines = [
    `# ${panel.city} consumer AI panel — ${observedAt.slice(0, 10)}`,
    "",
    `- Panel: \`${panel.panelId}\``,
    `- Metric: ${panel.rateMetric}`,
    `- Complete responses: ${summary.responses}/${panel.providers.length * panel.prompts.length}`,
    `- Named: ${summary.named}/${summary.responses}`,
    `- Owned-domain cited: ${summary.cited}/${summary.responses}`,
    `- Named and owned-domain cited: ${summary.namedAndCited}/${summary.responses}`,
    `- Raw run artifact: \`${runArtifact}\``,
    "",
    "| Provider | Prompt | Named | Cited | Both | Sources | Answer SHA-256 |",
    "|---|---|---:|---:|---:|---:|---|",
  ];
  for (const row of rows) {
    lines.push(`| ${row.provider} | ${row.promptId} | ${row.named ? "Yes" : "No"} | ${row.cited ? "Yes" : "No"} | ${row.namedAndCited ? "Yes" : "No"} | ${row.sources.length} | \`${row.answerSha256.slice(0, 12)}…\` |`);
  }
  lines.push("", "> A zero is valid only when all nine provider/prompt rows completed. Provider errors, empty answers, and prompt echoes fail the run and do not replace `latest`.", "");
  return lines.join("\n");
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      config: { type: "string", short: "c" },
      manifest: { type: "string", short: "m" },
      city: { type: "string" },
      "output-dir": { type: "string" },
      endpoint: { type: "string" },
      "dry-run": { type: "boolean", default: false },
    },
    strict: true,
    allowPositionals: false,
  });
  const directMode = Boolean(values.config);
  const suiteMode = Boolean(values.manifest || values.city);
  if (directMode === suiteMode) {
    throw new Error("use either --config, or both --manifest and --city");
  }
  if (suiteMode && (!values.manifest || !values.city)) {
    throw new Error("--manifest and --city are required together");
  }
  const panel = directMode
    ? await readPanel(path.resolve(values.config!))
    : await resolveSuitePanel(path.resolve(values.manifest!), values.city!);
  const outputDir = path.resolve(values["output-dir"] ?? path.join("data", "fixed-panels", panel.panelId));
  const matrix = panel.providers.flatMap((provider) => panel.prompts.map((prompt) => ({ provider, prompt })));

  if (values["dry-run"]) {
    console.log(`PASS dry-run: ${panel.panelId} has ${matrix.length} fixed rows (${panel.providers.length} providers × ${panel.prompts.length} prompts)`);
    return 0;
  }
  const endpoint = values.endpoint ? new URL(values.endpoint).origin : undefined;
  if (!endpoint && !process.env.BRIGHT_DATA_KEY) {
    throw new Error("BRIGHT_DATA_KEY is required for a direct live panel; alternatively pass --endpoint");
  }

  const scored = await runWithLimit(matrix, panel.maxParallel, async ({ provider, prompt }) => {
    console.error(`→ ${provider} · ${prompt.id}`);
    const result = await collectResult(endpoint, provider, prompt.text, panel.country);
    assertResultMatchesRequest(provider, prompt, result);
    return scoreResult(panel, prompt, result);
  });
  const summary = buildSummary(panel, scored);
  const observedAt = new Date().toISOString();
  const runId = observedAt.replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const relativeRunArtifact = path.posix.join("runs", `${runId}.json`);
  const runArtifact = path.join(outputDir, relativeRunArtifact);
  const run = {
    artifact: "frame-fixed-ai-panel",
    artifactVersion: "1.0",
    status: "complete",
    observedAt,
    panel,
    summary,
    rows: scored,
  };
  const latestRows = scored.map(({ raw, ...row }) => ({ ...row, rawSha256: sha256(raw) }));
  const latest = {
    artifact: "frame-fixed-ai-panel-latest",
    artifactVersion: "1.0",
    status: "complete",
    observedAt,
    panelId: panel.panelId,
    rateMetric: panel.rateMetric,
    runArtifact: relativeRunArtifact,
    summary,
    rows: latestRows,
  };
  const date = observedAt.slice(0, 10);
  const readings = {
    market: panel.market,
    service: panel.service,
    date,
    rates: Object.fromEntries(panel.providers.map((provider) => [provider, summary.providers[provider].namedCitationRate])),
    namedRates: Object.fromEntries(panel.providers.map((provider) => [provider, summary.providers[provider].namedRate])),
    citationRates: Object.fromEntries(panel.providers.map((provider) => [provider, summary.providers[provider].citationRate])),
    metric: panel.rateMetric,
    panelId: panel.panelId,
    sourceArtifact: relativeRunArtifact,
  };

  await writeAtomic(runArtifact, `${JSON.stringify(run, null, 2)}\n`);
  await writeAtomic(path.join(outputDir, "latest.json"), `${JSON.stringify(latest, null, 2)}\n`);
  await writeAtomic(path.join(outputDir, "readings.json"), `${JSON.stringify(readings, null, 2)}\n`);
  await writeAtomic(path.join(outputDir, "latest.md"), renderMarkdown(panel, observedAt, summary, scored, relativeRunArtifact));
  console.log(`PASS ${panel.panelId}: named ${summary.named}/${summary.responses}, cited ${summary.cited}/${summary.responses}, both ${summary.namedAndCited}/${summary.responses}`);
  return 0;
}

const isEntrypoint = process.argv[1] && import.meta.url === new URL(`file://${path.resolve(process.argv[1])}`).href;
if (isEntrypoint) {
  main().then((code) => {
    process.exitCode = code;
  }).catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`FAIL frame fixed panel: ${redactSensitiveText(message, [
      process.env.BRIGHT_DATA_KEY ?? "",
      process.env.FRAME_AEO_PROTECTION_BYPASS ?? "",
    ])}`);
    process.exitCode = 2;
  });
}
