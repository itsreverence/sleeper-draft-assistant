import type { AppSettings } from "@sleeper-draft-assistant/shared";

import { AntigravityProvider } from "./antigravity-provider";
import { ClaudeCodeProvider } from "./claude-code-provider";
import { CodexAppServerProvider } from "./codex-app-server-provider";
import { NoopAiProvider } from "./noop-provider";
import type { AiProvider } from "./types";

export function createAiProvider(settings: AppSettings): AiProvider {
  if (settings.aiProvider === "codex-app-server") {
    return new CodexAppServerProvider({
      codexBin: settings.codexBin,
      model: settings.codexModel,
      serviceTier: settings.codexServiceTier,
      webSearch: settings.codexWebSearch,
      timeoutMs: settings.codexTimeoutMs,
    });
  }
  if (settings.aiProvider === "claude-code") {
    return new ClaudeCodeProvider({
      claudeBin: settings.claudeBin,
      model: settings.claudeModel,
      webSearch: settings.claudeWebSearch,
      timeoutMs: settings.claudeTimeoutMs,
    });
  }
  if (settings.aiProvider === "antigravity") {
    return new AntigravityProvider({
      antigravityBin: settings.antigravityBin,
      model: settings.antigravityModel,
      webSearch: settings.antigravityWebSearch,
      timeoutMs: settings.antigravityTimeoutMs,
    });
  }

  return new NoopAiProvider();
}

export class AiProviderManager {
  private provider: AiProvider | null = null;
  private settingsKey = "";
  private readonly retiringCleanups = new Set<Promise<void>>();

  constructor(
    private readonly factory: (settings: AppSettings) => AiProvider = createAiProvider,
  ) {}

  get(settings: AppSettings): AiProvider {
    const settingsKey = providerSettingsKey(settings);
    if (!this.provider || settingsKey !== this.settingsKey) {
      this.closeProvider(this.provider);
      this.provider = this.factory(settings);
      this.settingsKey = settingsKey;
    }
    return this.provider;
  }

  close(): void {
    this.closeProvider(this.provider);
    this.provider = null;
    this.settingsKey = "";
  }

  async drainCleanup(): Promise<void> {
    const active = this.provider?.drainCleanup?.();
    await Promise.allSettled([...this.retiringCleanups, ...(active ? [active] : [])]);
  }

  private closeProvider(provider: AiProvider | null): void {
    if (!provider) return;
    provider.close?.();
    const cleanup = provider.drainCleanup?.();
    if (!cleanup) return;
    const tracked = cleanup.catch(() => undefined).finally(() => {
      this.retiringCleanups.delete(tracked);
    });
    this.retiringCleanups.add(tracked);
  }

  timingDiagnostics() { return this.provider?.timingDiagnostics?.() ?? []; }

  newsDiagnostics() {
    // Reading a support report must not create a provider or launch Codex.
    return this.provider?.newsDiagnostics?.() ?? [];
  }
}

// Only the active provider's settings restart it.
function providerSettingsKey(settings: AppSettings): string {
  if (settings.aiProvider === "claude-code") {
    return JSON.stringify({
      aiProvider: settings.aiProvider,
      claudeBin: settings.claudeBin,
      claudeModel: settings.claudeModel,
      claudeWebSearch: settings.claudeWebSearch,
      claudeTimeoutMs: settings.claudeTimeoutMs,
    });
  }
  if (settings.aiProvider === "antigravity") {
    return JSON.stringify({
      aiProvider: settings.aiProvider,
      antigravityBin: settings.antigravityBin,
      antigravityModel: settings.antigravityModel,
      antigravityWebSearch: settings.antigravityWebSearch,
      antigravityTimeoutMs: settings.antigravityTimeoutMs,
    });
  }
  if (settings.aiProvider === "codex-app-server") {
    return JSON.stringify({
      aiProvider: settings.aiProvider,
      codexBin: settings.codexBin,
      codexModel: settings.codexModel,
      codexServiceTier: settings.codexServiceTier,
      codexWebSearch: settings.codexWebSearch,
      codexTimeoutMs: settings.codexTimeoutMs,
    });
  }
  return JSON.stringify({ aiProvider: settings.aiProvider });
}
