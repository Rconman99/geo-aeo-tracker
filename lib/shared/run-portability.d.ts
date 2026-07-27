import type { ScrapeRun } from "@/components/dashboard/types";

export type RunBundleMetadata = {
  workspaceId?: string;
  brandName?: string;
  websites?: string[];
};

export type DurableRunBundle = {
  schemaVersion: 1;
  kind: "geo-aeo-run-bundle";
  exportedAt: string;
  workspace: {
    id: string;
    brandName: string;
    websites: string[];
  };
  runs: ScrapeRun[];
};

export function createStableRunId(run: Partial<ScrapeRun> & Pick<ScrapeRun, "provider" | "prompt" | "createdAt" | "answer">): string;
export function normalizeScrapeRun(input: unknown): ScrapeRun;
export function normalizeScrapeRuns(inputs: unknown): ScrapeRun[];
export function mergeScrapeRuns(existing: unknown, incoming: unknown): ScrapeRun[];
export function buildRunBundle(runs: unknown, metadata?: RunBundleMetadata): DurableRunBundle;
export function parseRunBundle(input: unknown): ScrapeRun[];
export function buildSourceLevelCsv(runs: unknown, brandWebsites?: string[]): string;
