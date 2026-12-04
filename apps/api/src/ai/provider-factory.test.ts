import { AppSettingsSchema } from "@sleeper-draft-assistant/shared";
import { describe, expect, it, vi } from "vitest";

import { AntigravityProvider } from "./antigravity-provider";
import { ClaudeCodeProvider } from "./claude-code-provider";
import { AiProviderManager, createAiProvider } from "./provider-factory";
import type { AiProvider } from "./types";

describe("AiProviderManager", () => {
  it("reads diagnostics without creating a provider and drops them on close", () => {
    const factory = vi.fn(() => ({ newsDiagnostics: () => [{ outcome: "timeout", elapsedMs: 20000, rejectedSources: {} }] }) as AiProvider);
    const manager = new AiProviderManager(factory);
    expect(manager.newsDiagnostics()).toEqual([]);
    expect(factory).not.toHaveBeenCalled();
    manager.get(AppSettingsSchema.parse({}));
    expect(manager.newsDiagnostics()).toEqual([{ outcome: "timeout", elapsedMs: 20000, rejectedSources: {} }]);
    manager.close();
    expect(manager.newsDiagnostics()).toEqual([]);
  });
  it("reuses a provider until its provider settings change", () => {
    const close = vi.fn();
    const factory = vi.fn(() => ({ close }) as unknown as AiProvider);
    const manager = new AiProviderManager(factory);
    const settings = AppSettingsSchema.parse({
      aiProvider: "codex-app-server",
      codexBin: "codex",
      codexModel: "gpt-5.4",
      codexTimeoutMs: 60000,
    });

    const first = manager.get(settings);
    expect(manager.get({ ...settings, aiSetupAcknowledged: true })).toBe(first);
    expect(factory).toHaveBeenCalledTimes(1);

    const second = manager.get({ ...settings, codexModel: "gpt-test" });
    expect(second).not.toBe(first);
    expect(close).toHaveBeenCalledTimes(1);
    expect(factory).toHaveBeenCalledTimes(2);

    const fast = manager.get({ ...settings, codexModel: "gpt-test", codexServiceTier: "fast" });
    const standard = manager.get({ ...settings, codexModel: "gpt-test", codexServiceTier: "default" });
    expect(fast).toBe(second);
    expect(standard).not.toBe(fast);
    expect(close).toHaveBeenCalledTimes(2);
    expect(factory).toHaveBeenCalledTimes(3);

    const noSearch = manager.get({ ...settings, codexModel: "gpt-test", codexServiceTier: "default", codexWebSearch: false });
    expect(noSearch).not.toBe(standard);
    expect(close).toHaveBeenCalledTimes(3);
    manager.close();
    expect(close).toHaveBeenCalledTimes(4);
  });

  it("creates Claude Code from its own settings without launching it", () => {
    const provider = createAiProvider(AppSettingsSchema.parse({ aiProvider: "claude-code", claudeModel: "opus" }));
    expect(provider).toBeInstanceOf(ClaudeCodeProvider);
    expect(provider.status()).toMatchObject({ id: "claude-code", label: "Claude Code", configured: true, detail: expect.stringContaining("opus") });
    expect(provider.status()).not.toHaveProperty("availability");
    provider.close?.();
  });

  it("restarts only when the active provider's settings change", () => {
    const close = vi.fn();
    const factory = vi.fn(() => ({ close }) as unknown as AiProvider);
    const manager = new AiProviderManager(factory);
    const claude = AppSettingsSchema.parse({ aiProvider: "claude-code" });

    const first = manager.get(claude);
    expect(manager.get({ ...claude, codexModel: "gpt-test", codexWebSearch: false })).toBe(first);
    for (const change of [{ claudeModel: "haiku" }, { claudeWebSearch: false }, { claudeTimeoutMs: 90000 }, { claudeBin: "/opt/claude" }]) {
      manager.get({ ...claude, ...change });
    }
    expect(factory).toHaveBeenCalledTimes(5);

    const codex = manager.get({ ...claude, aiProvider: "codex-app-server" });
    expect(manager.get({ ...claude, aiProvider: "codex-app-server", claudeModel: "opus" })).toBe(codex);
    const noop = manager.get({ ...claude, aiProvider: "noop" });
    expect(manager.get({ ...claude, aiProvider: "noop", codexModel: "other", claudeModel: "other" })).toBe(noop);
    expect(factory).toHaveBeenCalledTimes(7);
  });

  it("creates Antigravity from its own settings without launching it", () => {
    const provider = createAiProvider(AppSettingsSchema.parse({ aiProvider: "antigravity", antigravityModel: "gemini-4-neon-high" }));
    expect(provider).toBeInstanceOf(AntigravityProvider);
    expect(provider.status()).toMatchObject({ id: "antigravity", label: "Antigravity", configured: true, detail: expect.stringContaining("gemini-4-neon-high") });
    expect(provider.status()).not.toHaveProperty("availability");
    provider.close?.();
  });

  it("restarts Antigravity only when its own settings change", () => {
    const close = vi.fn();
    const factory = vi.fn(() => ({ close }) as unknown as AiProvider);
    const manager = new AiProviderManager(factory);
    const antigravity = AppSettingsSchema.parse({ aiProvider: "antigravity" });

    const first = manager.get(antigravity);
    expect(manager.get({ ...antigravity, codexModel: "gpt-test", claudeModel: "opus", claudeWebSearch: false })).toBe(first);
    for (const change of [{ antigravityModel: "gemini-4-carbon-medium" }, { antigravityWebSearch: false }, { antigravityTimeoutMs: 90000 }, { antigravityBin: "/opt/agy" }]) {
      manager.get({ ...antigravity, ...change });
    }
    expect(factory).toHaveBeenCalledTimes(5);
    const claude = manager.get({ ...antigravity, aiProvider: "claude-code" });
    expect(manager.get({ ...antigravity, aiProvider: "claude-code", antigravityModel: "other" })).toBe(claude);
    expect(factory).toHaveBeenCalledTimes(6);
  });

  it("drains cleanup from closed providers on shutdown", async () => {
    let finishCleanup: (() => void) | undefined;
    const cleanup = new Promise<void>((resolve) => { finishCleanup = resolve; });
    const manager = new AiProviderManager(() => ({
      close: vi.fn(),
      drainCleanup: () => cleanup,
    }) as unknown as AiProvider);
    manager.get(AppSettingsSchema.parse({ aiProvider: "antigravity" }));
    manager.close();

    let drained = false;
    const drain = manager.drainCleanup().then(() => { drained = true; });
    await Promise.resolve();
    expect(drained).toBe(false);
    finishCleanup!();
    await drain;
    expect(drained).toBe(true);
  });
});
