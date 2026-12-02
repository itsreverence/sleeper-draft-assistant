import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { ANTIGRAVITY_EXECUTABLE_REFERENCE_MESSAGE, CLAUDE_EXECUTABLE_REFERENCE_MESSAGE, CODEX_EXECUTABLE_REFERENCE_MESSAGE } from "@sleeper-draft-assistant/shared";
import { AiProviderManager } from "../ai/provider-factory";
import type { AiProvider } from "../ai/types";
import { SettingsStore } from "../settings-store";
import { LocalDataResetCoordinator } from "../local-data-reset";
import { registerSettingsRoutes } from "./settings-routes";

describe("saving web search settings", () => {
  it("closes the previous provider before responding, without waiting for a status request", async () => {
    const store = new SettingsStore(path.join(mkdtempSync(path.join(tmpdir(), "sda-settings-route-")), "settings.json"));
    store.update({ aiProvider: "codex-app-server" });
    const close = vi.fn();
    const factory = vi.fn(() => ({ close }) as unknown as AiProvider);
    const manager = new AiProviderManager(factory);
    manager.get(store.get());
    const app = new Hono();
    registerSettingsRoutes(app, {
      getSettingsStore: () => store,
      aiProviderManager: manager,
      localDataReset: new LocalDataResetCoordinator({} as never),
      handleRouteError: (c) => c.json({ error: "Invalid settings" }, 400),
    });
    const response = await app.request("/settings", {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ codexWebSearch: false }),
    });
    expect(response.status).toBe(200);
    expect((await response.json()).codexWebSearch).toBe(false);
    expect(close).toHaveBeenCalledOnce();
    expect(factory).toHaveBeenLastCalledWith(expect.objectContaining({ codexWebSearch: false }));
  });

  it("names the invalid executable setting without saving either provider change", async () => {
    const store = new SettingsStore(path.join(mkdtempSync(path.join(tmpdir(), "sda-settings-route-bin-")), "settings.json"));
    const app = new Hono();
    registerSettingsRoutes(app, {
      getSettingsStore: () => store,
      aiProviderManager: new AiProviderManager(vi.fn(() => ({}) as unknown as AiProvider)),
      localDataReset: new LocalDataResetCoordinator({} as never),
      handleRouteError: (c) => c.json({ error: "Invalid settings" }, 400),
    });
    const put = (body: unknown) => app.request("/settings", {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });

    const claude = await put({ aiProvider: "claude-code", claudeBin: "/bin/sh" });
    expect(claude.status).toBe(400);
    expect(await claude.json()).toEqual({ error: CLAUDE_EXECUTABLE_REFERENCE_MESSAGE });
    const codex = await put({ codexBin: "/bin/sh" });
    expect(await codex.json()).toEqual({ error: CODEX_EXECUTABLE_REFERENCE_MESSAGE });
    const antigravity = await put({ aiProvider: "antigravity", antigravityBin: "/bin/sh" });
    expect(antigravity.status).toBe(400);
    expect(await antigravity.json()).toEqual({ error: ANTIGRAVITY_EXECUTABLE_REFERENCE_MESSAGE });
    expect(store.get()).toMatchObject({ aiProvider: "noop", claudeBin: "claude", codexBin: "codex", antigravityBin: "agy" });
  });
});
