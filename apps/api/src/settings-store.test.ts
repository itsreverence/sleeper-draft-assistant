import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ANTIGRAVITY_EXECUTABLE_REFERENCE_MESSAGE,
  CLAUDE_EXECUTABLE_REFERENCE_MESSAGE,
  CODEX_EXECUTABLE_REFERENCE_MESSAGE,
  DEFAULT_ANTIGRAVITY_MODEL,
  DEFAULT_CLAUDE_MODEL,
} from "@sleeper-draft-assistant/shared";

import { PersistedRecordError } from "./persisted-record";
import { SettingsStore } from "./settings-store";
import { SqliteAppDatabase } from "./sqlite-app-database";

describe("SettingsStore", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("loads a 0.1.5 SQLite settings record with Claude Code and Antigravity defaults and no migration", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sda-settings-0-1-5-"));
    const database = await SqliteAppDatabase.open(path.join(dir, "app.sqlite"));
    const released = {
      aiProvider: "codex-app-server",
      codexBin: "codex",
      codexModel: "gpt-5.6-sol",
      codexServiceTier: "default",
      codexWebSearch: false,
      codexTimeoutMs: 90000,
      automaticAiAudit: "off",
      aiSetupAcknowledged: true,
    };
    database.setJson("settings", "app", { version: 1, data: released });

    const store = new SettingsStore(path.join(dir, "settings.json"), database);

    expect(store.get()).toEqual({
      ...released,
      claudeBin: "claude",
      claudeModel: DEFAULT_CLAUDE_MODEL,
      claudeWebSearch: true,
      claudeTimeoutMs: 60000,
      antigravityBin: "agy",
      antigravityModel: DEFAULT_ANTIGRAVITY_MODEL,
      antigravityWebSearch: true,
      antigravityTimeoutMs: 60000,
    });
  });

  it("persists Claude Code settings, reads environment defaults, and resets to them", async () => {
    vi.stubEnv("CLAUDE_BIN", "/opt/env/claude");
    vi.stubEnv("SLEEPER_AI_CLAUDE_MODEL", "haiku");
    vi.stubEnv("SLEEPER_AI_CLAUDE_TIMEOUT_MS", "45000");
    const dir = mkdtempSync(path.join(tmpdir(), "sda-claude-settings-"));
    const dbPath = path.join(dir, "app.sqlite");
    const store = new SettingsStore(path.join(dir, "settings.json"), await SqliteAppDatabase.open(dbPath));
    expect(store.get()).toMatchObject({ claudeBin: "/opt/env/claude", claudeModel: "haiku", claudeWebSearch: true, claudeTimeoutMs: 45000 });

    store.update({ aiProvider: "claude-code", claudeBin: "C:\\Tools\\claude.cmd", claudeModel: "opus", claudeWebSearch: false, claudeTimeoutMs: 120000 });
    const reopened = new SettingsStore(path.join(dir, "settings.json"), await SqliteAppDatabase.open(dbPath));
    expect(reopened.get()).toMatchObject({ aiProvider: "claude-code", claudeBin: "C:\\Tools\\claude.cmd", claudeModel: "opus", claudeWebSearch: false, claudeTimeoutMs: 120000 });
    expect(() => reopened.update({ claudeTimeoutMs: 1000 })).toThrow();

    expect(reopened.reset()).toMatchObject({ aiProvider: "noop", claudeBin: "/opt/env/claude", claudeModel: "haiku", claudeWebSearch: true, claudeTimeoutMs: 45000 });
  });

  it("persists Antigravity settings, reads environment defaults, and resets to them", async () => {
    vi.stubEnv("ANTIGRAVITY_BIN", "/opt/env/agy");
    vi.stubEnv("SLEEPER_AI_ANTIGRAVITY_MODEL", "gemini-4-carbon-medium");
    vi.stubEnv("SLEEPER_AI_ANTIGRAVITY_TIMEOUT_MS", "45000");
    const dir = mkdtempSync(path.join(tmpdir(), "sda-antigravity-settings-"));
    const dbPath = path.join(dir, "app.sqlite");
    const store = new SettingsStore(path.join(dir, "settings.json"), await SqliteAppDatabase.open(dbPath));
    const envDefaults = { antigravityBin: "/opt/env/agy", antigravityModel: "gemini-4-carbon-medium", antigravityWebSearch: true, antigravityTimeoutMs: 45000 };
    expect(store.get()).toMatchObject(envDefaults);

    const saved = { aiProvider: "antigravity", antigravityBin: "C:\\Tools\\agy.exe", antigravityModel: "gemini-4-neon-high", antigravityWebSearch: false, antigravityTimeoutMs: 120000 } as const;
    store.update(saved);
    const reopened = new SettingsStore(path.join(dir, "settings.json"), await SqliteAppDatabase.open(dbPath));
    expect(reopened.get()).toMatchObject(saved);
    expect(() => reopened.update({ antigravityTimeoutMs: 1000 })).toThrow();

    expect(reopened.reset()).toMatchObject({ aiProvider: "noop", ...envDefaults });
  });

  it("rejects an Antigravity executable setting that is not an agy launcher", () => {
    const store = new SettingsStore(path.join(mkdtempSync(path.join(tmpdir(), "sda-antigravity-command-")), "settings.json"));
    for (const antigravityBin of ["/bin/sh", "C:\\Windows\\System32\\cmd.exe", "agy-wrapper.cmd", "antigravity", "gemini"]) {
      expect(() => store.update({ antigravityBin })).toThrow(ANTIGRAVITY_EXECUTABLE_REFERENCE_MESSAGE);
    }
    for (const antigravityBin of ["agy", "agy.exe", "agy.cmd", "/home/me/.local/bin/agy", "C:\\Users\\me\\AppData\\Local\\agy\\bin\\AGY.EXE"]) {
      expect(store.update({ antigravityBin }).antigravityBin).toBe(antigravityBin);
    }
  });

  it("rejects a Claude executable setting that is not a claude launcher", () => {
    const store = new SettingsStore(path.join(mkdtempSync(path.join(tmpdir(), "sda-claude-command-")), "settings.json"));
    for (const claudeBin of ["/bin/sh", "C:\\Windows\\System32\\cmd.exe", "claude-wrapper.cmd", "codex"]) {
      expect(() => store.update({ claudeBin })).toThrow(CLAUDE_EXECUTABLE_REFERENCE_MESSAGE);
    }
    for (const claudeBin of ["claude", "claude.exe", "claude.cmd", "/usr/local/bin/claude", "C:\\Users\\me\\AppData\\Roaming\\npm\\CLAUDE.CMD"]) {
      expect(store.update({ claudeBin }).claudeBin).toBe(claudeBin);
    }
  });

  it("defaults legacy settings to search enabled, persists off in SQLite, and resets to enabled", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sda-search-settings-"));
    const file = path.join(dir, "settings.json");
    writeFileSync(file, JSON.stringify({ aiProvider: "noop" }));
    const dbPath = path.join(dir, "app.sqlite");
    const store = new SettingsStore(file, await SqliteAppDatabase.open(dbPath));
    expect(store.get().codexWebSearch).toBe(true);
    store.update({ codexWebSearch: false });
    store.update({ codexModel: "test-model" });
    const reopened = new SettingsStore(file, await SqliteAppDatabase.open(dbPath));
    expect(reopened.get().codexWebSearch).toBe(false);
    expect(() => reopened.update({ codexWebSearch: "false" })).toThrow();
    expect(reopened.reset().codexWebSearch).toBe(true);
  });
  it("persists AI provider settings", () => {
    const filePath = path.join(mkdtempSync(path.join(tmpdir(), "sleeper-ai-settings-")), "settings.json");
    const codexBin = path.join(path.dirname(filePath), "codex");
    const firstStore = new SettingsStore(filePath);

    firstStore.update({
      aiProvider: "codex-app-server",
      codexBin,
      codexModel: "gpt-5.4-test",
      codexServiceTier: "fast",
      codexTimeoutMs: 45000,
      aiSetupAcknowledged: true,
    });

    const raw = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
    const secondStore = new SettingsStore(filePath);

    expect(raw.aiProvider).toBe("codex-app-server");
    expect(secondStore.get()).toMatchObject({
      aiProvider: "codex-app-server",
      codexBin,
      codexModel: "gpt-5.4-test",
      codexServiceTier: "fast",
      codexTimeoutMs: 45000,
      aiSetupAcknowledged: true,
    });
  });

  it("enables fast Codex responses by default", () => {
    const filePath = path.join(mkdtempSync(path.join(tmpdir(), "sleeper-ai-settings-defaults-")), "settings.json");

    expect(new SettingsStore(filePath).get().codexServiceTier).toBe("fast");
  });

  it("persists settings in SQLite", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sleeper-ai-settings-db-"));
    const dbPath = path.join(dir, "app.sqlite");
    const codexBin = path.join(dir, "codex.exe");
    const firstDatabase = await SqliteAppDatabase.open(dbPath);
    const firstStore = new SettingsStore(path.join(dir, "legacy-settings.json"), firstDatabase);

    firstStore.update({
      aiProvider: "codex-app-server",
      codexBin,
      codexModel: "gpt-db-test",
      codexTimeoutMs: 30000,
    });

    const secondDatabase = await SqliteAppDatabase.open(dbPath);
    const secondStore = new SettingsStore(path.join(dir, "legacy-settings.json"), secondDatabase);

    expect(secondStore.get()).toMatchObject({
      aiProvider: "codex-app-server",
      codexBin,
      codexModel: "gpt-db-test",
      codexTimeoutMs: 30000,
    });
  });

  it("rejects an unknown settings record version with recovery guidance", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sleeper-ai-settings-unknown-version-"));
    const database = await SqliteAppDatabase.open(path.join(dir, "app.sqlite"));
    database.setJson("settings", "app", { version: 99, data: { private: "do-not-leak" } });

    try {
      new SettingsStore(path.join(dir, "settings.json"), database);
      throw new Error("Expected settings loading to fail");
    } catch (error) {
      expect(error).toBeInstanceOf(PersistedRecordError);
      expect(error).toMatchObject({ code: "unsupported-version", domain: "settings" });
    }
  });

  it("rejects corrupt versioned settings instead of silently loading defaults", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sleeper-ai-settings-corrupt-"));
    const database = await SqliteAppDatabase.open(path.join(dir, "app.sqlite"));
    database.setJson("settings", "app", { version: 1, data: "private-invalid-settings" });

    expect(() => new SettingsStore(path.join(dir, "settings.json"), database)).toThrow(
      "Stored settings data is incompatible. Clear or reset this local data before continuing.",
    );
  });

  it("migrates removed provider settings and deletes legacy tokens", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sleeper-ai-settings-migration-"));
    const filePath = path.join(dir, "app-settings.json");
    const tokenPath = path.join(dir, "experimental-codex-tokens.json");
    const database = await SqliteAppDatabase.open(path.join(dir, "app.sqlite"));
    database.setJson("settings", "app", {
      aiProvider: "experimental-codex-backend",
      codexBin: "codex",
      codexModel: "legacy-model",
      codexTimeoutMs: 60000,
    });
    writeFileSync(tokenPath, '{"accessToken":"legacy","refreshToken":"legacy"}\n', { mode: 0o600 });

    const store = new SettingsStore(filePath, database);

    expect(store.get().aiProvider).toBe("noop");
    expect(new SettingsStore(filePath, database).get().aiProvider).toBe("noop");
    expect(existsSync(tokenPath)).toBe(false);
  });

  it("migrates a legacy JSON settings file in place", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sleeper-ai-settings-json-migration-"));
    const filePath = path.join(dir, "app-settings.json");
    writeFileSync(filePath, JSON.stringify({
      aiProvider: "experimental-codex-backend",
      codexBin: "codex",
      codexModel: "legacy-model",
      codexTimeoutMs: 60000,
    }), { mode: 0o600 });

    const store = new SettingsStore(filePath);
    const migrated = JSON.parse(readFileSync(filePath, "utf8")) as { aiProvider: string };

    expect(store.get().aiProvider).toBe("noop");
    expect(migrated.aiProvider).toBe("noop");
  });

  it("updates the unconfirmed former default model without replacing an intentional model choice", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sleeper-ai-settings-model-migration-"));
    const database = await SqliteAppDatabase.open(path.join(dir, "app.sqlite"));
    database.setJson("settings", "app", {
      aiProvider: "noop",
      codexBin: "codex",
      codexModel: "gpt-5.4",
      codexTimeoutMs: 60000,
      aiSetupAcknowledged: false,
    });

    const migratedStore = new SettingsStore(path.join(dir, "settings.json"), database);
    expect(migratedStore.get().codexModel).toBe("gpt-5.6-terra");

    migratedStore.update({
      aiProvider: "codex-app-server",
      codexModel: "gpt-5.4",
      aiSetupAcknowledged: true,
    });
    const reopenedStore = new SettingsStore(path.join(dir, "settings.json"), database);
    expect(reopenedStore.get().codexModel).toBe("gpt-5.4");
  });

  it("rejects arbitrary subprocess commands", () => {
    const filePath = path.join(mkdtempSync(path.join(tmpdir(), "sleeper-ai-settings-command-")), "settings.json");
    const store = new SettingsStore(filePath);

    expect(() => store.update({ codexBin: process.platform === "win32" ? "calc.exe" : "/bin/sh" })).toThrow(
      CODEX_EXECUTABLE_REFERENCE_MESSAGE,
    );
  });
});
