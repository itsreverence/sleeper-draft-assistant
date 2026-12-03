import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { AppSettingsSchema, AppSettingsUpdateSchema, DEFAULT_CODEX_MODEL, type AppSettings, type AppSettingsUpdate } from "@sleeper-draft-assistant/shared";

import { createPersistedRecordCodec, persistedRecordError } from "./persisted-record";
import type { SqliteAppDatabase } from "./sqlite-app-database";
import { CommittedFileWriteError, readPrivateTextFile, removePrivateFile, writePrivateFile } from "./secure-file";

const LEGACY_DIRECT_PROVIDER_ID = "experimental-codex-backend";
const LEGACY_DIRECT_PROVIDER_TOKEN_FILE = "experimental-codex-tokens.json";

const settingsRecordCodec = createPersistedRecordCodec<AppSettings>({
  domain: "settings",
  version: 1,
  decodeData: decodeSettings,
  decodeLegacy(value) {
    return decodeSettings(migrateLegacyProviderSettings(value).value);
  },
});

export class SettingsStore {
  private settings: AppSettings;

  constructor(private readonly filePath = getDefaultSettingsPath(), private readonly database?: SqliteAppDatabase) {
    removeLegacyProviderTokenFile(path.dirname(this.filePath));
    this.settings = this.load();
  }

  get(): AppSettings {
    return this.settings;
  }

  update(input: unknown): AppSettings {
    const update = AppSettingsUpdateSchema.parse(input) satisfies AppSettingsUpdate;
    const settings = AppSettingsSchema.parse({
      ...this.settings,
      ...update,
    });
    this.save(settings);
    return this.settings;
  }

  reset(): AppSettings {
    const settings = getDefaultSettings();
    if (this.database) removePrivateFile(this.filePath);
    this.save(settings);
    return this.settings;
  }

  private load(): AppSettings {
    const defaults = getDefaultSettings();
    const storedSettings = this.database?.getRecord("settings", "app", settingsRecordCodec);
    if (storedSettings) {
      return storedSettings;
    }

    if (!existsSync(this.filePath)) {
      this.database?.setRecord("settings", "app", settingsRecordCodec, defaults);
      return defaults;
    }

    try {
      const parsed = JSON.parse(readPrivateTextFile(this.filePath)) as unknown;
      const migrated = migrateLegacyProviderSettings(parsed);
      const settings = AppSettingsSchema.parse({
        ...defaults,
        ...(typeof migrated.value === "object" && migrated.value !== null ? migrated.value : {}),
      });
      if (migrated.changed) {
        writePrivateFile(this.filePath, `${JSON.stringify(settings, null, 2)}\n`);
      }
      this.database?.setRecord("settings", "app", settingsRecordCodec, settings);
      return settings;
    } catch (error) {
      throw persistedRecordError(error, "settings");
    }
  }

  private save(settings: AppSettings) {
    try {
      if (this.database) {
        this.database.setRecord("settings", "app", settingsRecordCodec, settings);
      } else {
        writePrivateFile(this.filePath, `${JSON.stringify(settings, null, 2)}\n`);
      }
    } catch (error) {
      if (error instanceof CommittedFileWriteError) this.settings = settings;
      throw error;
    }
    this.settings = settings;
  }
}

function getDefaultSettings(): AppSettings {
  return AppSettingsSchema.parse({
    aiProvider: process.env.SLEEPER_AI_PROVIDER,
    codexBin: process.env.CODEX_BIN,
    codexModel: process.env.SLEEPER_AI_CODEX_MODEL,
    codexServiceTier: process.env.SLEEPER_AI_CODEX_SERVICE_TIER,
    codexTimeoutMs: process.env.SLEEPER_AI_CODEX_TIMEOUT_MS
      ? Number(process.env.SLEEPER_AI_CODEX_TIMEOUT_MS)
      : undefined,
    claudeBin: process.env.CLAUDE_BIN,
    claudeModel: process.env.SLEEPER_AI_CLAUDE_MODEL,
    claudeTimeoutMs: process.env.SLEEPER_AI_CLAUDE_TIMEOUT_MS
      ? Number(process.env.SLEEPER_AI_CLAUDE_TIMEOUT_MS)
      : undefined,
    antigravityBin: process.env.ANTIGRAVITY_BIN,
    antigravityModel: process.env.SLEEPER_AI_ANTIGRAVITY_MODEL,
    antigravityTimeoutMs: process.env.SLEEPER_AI_ANTIGRAVITY_TIMEOUT_MS
      ? Number(process.env.SLEEPER_AI_ANTIGRAVITY_TIMEOUT_MS)
      : undefined,
  });
}

function decodeSettings(value: unknown): AppSettings {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Invalid settings");
  }
  return AppSettingsSchema.parse({
    ...getDefaultSettings(),
    ...value,
  });
}

function migrateLegacyProviderSettings(input: unknown): { value: unknown; changed: boolean } {
  if (typeof input !== "object" || input === null) {
    return { value: input, changed: false };
  }

  const settings = input as Record<string, unknown>;
  let migrated = settings;
  let changed = false;
  if (settings.aiProvider === LEGACY_DIRECT_PROVIDER_ID) {
    migrated = { ...migrated, aiProvider: "noop" };
    changed = true;
  }
  if (
    settings.codexModel === "gpt-5.4"
    && settings.aiSetupAcknowledged !== true
    && settings.aiProvider !== "codex-app-server"
  ) {
    migrated = { ...migrated, codexModel: DEFAULT_CODEX_MODEL };
    changed = true;
  }
  return { value: migrated, changed };
}

function removeLegacyProviderTokenFile(dataDirectory: string): void {
  try {
    removePrivateFile(path.join(dataDirectory, LEGACY_DIRECT_PROVIDER_TOKEN_FILE));
  } catch {
    // Cleanup must not block startup. Symlinked or otherwise unsafe paths remain untouched.
  }
}

function getDefaultSettingsPath(): string {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  return process.env.SLEEPER_AI_DATA_DIR
    ? path.join(process.env.SLEEPER_AI_DATA_DIR, "app-settings.json")
    : path.join(repoRoot, "data", "app-settings.json");
}
