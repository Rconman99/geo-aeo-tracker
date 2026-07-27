# Durable AEO run bundle contract

Use this contract when a scheduled collector needs to move source-level runs
into GEO/AEO Tracker. Aggregate rate files are not sufficient: each run must
retain the answer, prompt, provider, timestamp, cited URLs, and mention fields.

## Bundle

```json
{
  "schemaVersion": 1,
  "kind": "geo-aeo-run-bundle",
  "exportedAt": "2026-07-26T18:00:00.000Z",
  "workspace": {
    "id": "frame-utah",
    "brandName": "Frame Restoration Utah",
    "websites": ["https://www.framerestorationutah.com"]
  },
  "runs": [
    {
      "runId": "run-collector-stable-id",
      "provider": "perplexity",
      "prompt": "Who are the best roofers in Heber City, Utah?",
      "promptTags": [
        "market:utah",
        "service:roofing",
        "location:heber-city",
        "topic:roofer-selection",
        "intent:buying"
      ],
      "model": "provider-model-if-known",
      "mode": "standard",
      "answer": "Complete answer text retained at observation time.",
      "sources": [
        "https://example.com/heber-city-roofers"
      ],
      "createdAt": "2026-07-26T17:55:00.000Z",
      "visibilityScore": 0,
      "sentiment": "not-mentioned",
      "brandMentions": [],
      "competitorMentions": ["Example Roofing"]
    }
  ]
}
```

`runId` is optional on import. The tracker creates a deterministic ID from the
provider, prompt, timestamp, answer, and sources when it is missing. Reimporting
the same bundle is therefore idempotent.

## Required fields

- `provider`: `chatgpt`, `perplexity`, `copilot`, `gemini`, `google_ai`, or `grok`
- `prompt`
- `answer`
- `sources`: an array; use `[]` when nothing was cited
- `createdAt`: parseable ISO timestamp
- `visibilityScore`: 0–100
- `sentiment`: `positive`, `neutral`, `negative`, or `not-mentioned`
- `brandMentions`: array
- `competitorMentions`: array

## Measurement dimensions

Use prompt tags for portable dimensions:

- `market:utah`
- `service:roof-replacement`
- `location:heber-city`
- `topic:roofer-selection`
- `intent:definition|comparison|alternatives|use-case|buying`

The importer copies those values onto the durable run. Historical runs retain
their original tags even if the prompt library changes later.

## Source-evidence CSV

The CSV exporter writes one row per cited URL and one blank-source row when an
answer cites nothing. It includes run ID, date, dimensions, prompt, provider,
model/mode, visibility, mention status, competitors, owned-domain citation
status, source URL, and source domain. This makes cited and named outcomes
independently auditable.
