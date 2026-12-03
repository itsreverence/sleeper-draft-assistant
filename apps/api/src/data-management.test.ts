import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { buildDraftRecommendation, createMockDraftState } from "@sleeper-draft-assistant/engine";
import type { AppSettings } from "@sleeper-draft-assistant/shared";
import { describe, expect, it } from "vitest";

import { buildRedactedSupportReport, buildStorageInventory } from "./data-management";
import { DecisionLogStore } from "./decision-log-store";
import { SqliteAppDatabase } from "./sqlite-app-database";

describe("local data management", () => {
  it("reports aggregate storage counts without record keys", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sleeper-storage-inventory-"));
    const database = await SqliteAppDatabase.open(path.join(dir, "app.sqlite"));
    database.setJson("ranking_imports", "sensitive-draft-id", { player: "Sensitive Player" });
    database.setJson("weekly_projection_imports", "sensitive-league-id:2025:1", { points: 20 });

    const inventory = buildStorageInventory(database);

    expect(inventory.rankingImports).toBe(1);
    expect(inventory.weeklyProjectionImports).toBe(1);
    expect(JSON.stringify(inventory)).not.toContain("sensitive-draft-id");
    expect(JSON.stringify(inventory)).not.toContain("sensitive-league-id");
  });

  it("redacts identifiers, names, headlines, values, and executable paths from support history", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sleeper-support-report-"));
    const database = await SqliteAppDatabase.open(path.join(dir, "app.sqlite"));
    const state = {
      ...createMockDraftState(11),
      id: "sensitive-draft-id",
      leagueId: "sensitive-league-id",
      name: "Private home league",
      userTeamId: "sensitive-team-id",
      currentPick: 12,
    };
    const recommendation = buildDraftRecommendation(state);
    const store = new DecisionLogStore(path.join(dir, "legacy.json"), 200, database);
    store.record({
      draftId: state.id,
      state,
      recommendation: {
        ...recommendation,
        headline: "Draft Sensitive Player",
        assumptions: ["private assumption"],
        risks: ["private risk"],
      },
      trigger: "ai-question",
      userRosterId: "sensitive-roster-id",
    });
    const settings: AppSettings = {
      aiProvider: "codex-app-server",
      codexBin: "C:\\Users\\private\\bin\\codex.exe",
      codexModel: "gpt-5.4",
      codexServiceTier: "fast",
      codexWebSearch: true,
      codexTimeoutMs: 60000,
      claudeBin: "C:\\Users\\private\\bin\\claude.exe",
      claudeModel: "sonnet",
      claudeWebSearch: true,
      claudeTimeoutMs: 60000,
      antigravityBin: "C:\\Users\\private\\bin\\agy.exe",
      antigravityModel: "gemini-4-neon-medium",
      antigravityWebSearch: true,
      antigravityTimeoutMs: 60000,
      automaticAiAudit: "off",
      aiSetupAcknowledged: true,
    };

    const report = buildRedactedSupportReport({
      diagnostics: { ok: true, settings: { codexBinConfigured: true } },
      database,
      settings,
    });
    const serialized = JSON.stringify(report);

    expect(report.provider).toEqual({ id: "codex-app-server", model: "gpt-5.4", serviceTier: "fast", timeoutMs: 60000 });
    const noopReport = buildRedactedSupportReport({
      diagnostics: { ok: true, settings: { codexBinConfigured: true } },
      database,
      settings: { ...settings, aiProvider: "noop", codexTimeoutMs: 75000 },
    });
    expect(noopReport.provider).toEqual({ id: "noop", model: "gpt-5.4", serviceTier: "fast", timeoutMs: 75000 });
    const claudeReport = buildRedactedSupportReport({
      diagnostics: { ok: true, settings: { claudeBinConfigured: true } },
      database,
      settings: { ...settings, aiProvider: "claude-code", claudeModel: "opus", claudeTimeoutMs: 90000 },
    });
    expect(claudeReport.provider).toEqual({ id: "claude-code", model: "opus", timeoutMs: 90000 });
    const antigravityReport = buildRedactedSupportReport({
      diagnostics: { ok: true, settings: { antigravityBinConfigured: true } },
      database,
      settings: { ...settings, aiProvider: "antigravity", antigravityModel: "gemini-4-neon-high", antigravityTimeoutMs: 120000 },
    });
    expect(antigravityReport.provider).toEqual({ id: "antigravity", model: "gemini-4-neon-high", timeoutMs: 120000 });
    expect(JSON.stringify(antigravityReport)).not.toContain("agy.exe");
    expect(report.decisionHistory).toEqual([
      expect.objectContaining({
        trigger: "ai-question",
        currentPick: 12,
        candidateCount: recommendation.candidates.length,
        assumptionCount: 1,
        riskCount: 1,
      }),
    ]);
    for (const sensitiveValue of [
      "sensitive-draft-id",
      "sensitive-league-id",
      "sensitive-roster-id",
      "Private home league",
      "Sensitive Player",
      "C:\\Users\\private",
      "private assumption",
      "private risk",
    ]) {
      expect(serialized).not.toContain(sensitiveValue);
    }
  });
});
