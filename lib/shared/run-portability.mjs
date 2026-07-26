const PROVIDERS = new Set([
  "chatgpt",
  "perplexity",
  "copilot",
  "gemini",
  "google_ai",
  "grok",
]);

const SENTIMENTS = new Set(["positive", "neutral", "negative", "not-mentioned"]);
const DIMENSION_PREFIXES = ["market", "service", "location", "topic", "intent"];

function stringArray(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item) => typeof item === "string").map((item) => item.trim()).filter(Boolean))];
}

function finiteScore(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return 0;
  return Math.max(0, Math.min(100, Math.round(numeric)));
}

function stableHash(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function validIsoTimestamp(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function dimensionFromTags(tags, prefix) {
  const marker = `${prefix}:`;
  return tags.find((tag) => tag.toLowerCase().startsWith(marker))?.slice(marker.length).trim();
}

export function createStableRunId(run) {
  const seed = [
    run.provider,
    run.prompt,
    run.createdAt,
    run.answer,
    ...(Array.isArray(run.sources) ? run.sources : []),
  ].join("\u241f");
  return `run-${stableHash(seed)}`;
}

export function normalizeScrapeRun(input) {
  if (!input || typeof input !== "object") throw new Error("run must be an object");
  const run = input;
  if (!PROVIDERS.has(run.provider)) throw new Error(`unsupported provider: ${String(run.provider)}`);
  if (typeof run.prompt !== "string" || !run.prompt.trim()) throw new Error("run.prompt is required");
  if (typeof run.answer !== "string") throw new Error("run.answer must be a string");
  if (!validIsoTimestamp(run.createdAt)) throw new Error("run.createdAt must be an ISO timestamp");

  const promptTags = stringArray(run.promptTags);
  const normalized = {
    runId: typeof run.runId === "string" && run.runId.trim() ? run.runId.trim() : undefined,
    provider: run.provider,
    prompt: run.prompt.trim(),
    promptTags,
    answer: run.answer,
    sources: stringArray(run.sources),
    createdAt: new Date(run.createdAt).toISOString(),
    visibilityScore: finiteScore(run.visibilityScore),
    sentiment: SENTIMENTS.has(run.sentiment) ? run.sentiment : "not-mentioned",
    brandMentions: stringArray(run.brandMentions),
    competitorMentions: stringArray(run.competitorMentions),
  };

  for (const prefix of DIMENSION_PREFIXES) {
    const explicit = typeof run[prefix] === "string" ? run[prefix].trim() : "";
    const inferred = dimensionFromTags(promptTags, prefix);
    if (explicit || inferred) normalized[prefix] = explicit || inferred;
  }
  if (typeof run.model === "string" && run.model.trim()) normalized.model = run.model.trim();
  if (typeof run.mode === "string" && run.mode.trim()) normalized.mode = run.mode.trim();

  normalized.runId ||= createStableRunId(normalized);
  return normalized;
}

export function normalizeScrapeRuns(inputs) {
  if (!Array.isArray(inputs)) throw new Error("runs must be an array");
  return inputs.map((run, index) => {
    try {
      return normalizeScrapeRun(run);
    } catch (error) {
      throw new Error(`invalid run at index ${index}: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}

export function mergeScrapeRuns(existing, incoming) {
  const ordered = [...normalizeScrapeRuns(incoming), ...normalizeScrapeRuns(existing)];
  const seen = new Set();
  return ordered.filter((run) => {
    if (seen.has(run.runId)) return false;
    seen.add(run.runId);
    return true;
  });
}

export function buildRunBundle(runs, metadata = {}) {
  return {
    schemaVersion: 1,
    kind: "geo-aeo-run-bundle",
    exportedAt: new Date().toISOString(),
    workspace: {
      id: typeof metadata.workspaceId === "string" ? metadata.workspaceId : "",
      brandName: typeof metadata.brandName === "string" ? metadata.brandName : "",
      websites: stringArray(metadata.websites),
    },
    runs: normalizeScrapeRuns(runs),
  };
}

export function parseRunBundle(input) {
  const payload = Array.isArray(input) ? { runs: input } : input;
  if (!payload || typeof payload !== "object") throw new Error("import must be a run array or bundle object");
  if (payload.kind !== undefined && payload.kind !== "geo-aeo-run-bundle") {
    throw new Error(`unsupported bundle kind: ${String(payload.kind)}`);
  }
  if (payload.schemaVersion !== undefined && payload.schemaVersion !== 1) {
    throw new Error(`unsupported schemaVersion: ${String(payload.schemaVersion)}`);
  }
  return normalizeScrapeRuns(payload.runs);
}

function domainForUrl(value) {
  try {
    return new URL(value).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

function csvCell(value) {
  const text = value === null || value === undefined ? "" : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

export function buildSourceLevelCsv(runs, brandWebsites = []) {
  const normalizedRuns = normalizeScrapeRuns(runs);
  const ownedDomains = new Set(stringArray(brandWebsites).map(domainForUrl).filter(Boolean));
  const headers = [
    "Run ID",
    "Created At",
    "Market",
    "Service",
    "Location",
    "Topic",
    "Intent",
    "Prompt",
    "Prompt Tags",
    "Provider",
    "Model",
    "Mode",
    "Visibility Score",
    "Sentiment",
    "Brand Mentioned",
    "Brand Mentions",
    "Competitor Mentions",
    "Owned Domain Cited",
    "Source URL",
    "Source Domain",
  ];

  const rows = [headers.map(csvCell).join(",")];
  for (const run of normalizedRuns) {
    const sources = run.sources.length > 0 ? run.sources : [""];
    const ownedDomainCited = run.sources.some((source) => ownedDomains.has(domainForUrl(source)));
    for (const source of sources) {
      rows.push([
        run.runId,
        run.createdAt,
        run.market,
        run.service,
        run.location,
        run.topic,
        run.intent,
        run.prompt,
        run.promptTags.join(" | "),
        run.provider,
        run.model,
        run.mode,
        run.visibilityScore,
        run.sentiment,
        run.brandMentions.length > 0 ? "yes" : "no",
        run.brandMentions.join(" | "),
        run.competitorMentions.join(" | "),
        ownedDomainCited ? "yes" : "no",
        source,
        domainForUrl(source),
      ].map(csvCell).join(","));
    }
  }
  return `${rows.join("\n")}\n`;
}
