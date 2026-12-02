import { Hono } from "hono";
import { ZodError } from "zod";

import {
  ANTIGRAVITY_EXECUTABLE_REFERENCE_MESSAGE,
  CLAUDE_EXECUTABLE_REFERENCE_MESSAGE,
  CODEX_EXECUTABLE_REFERENCE_MESSAGE,
} from "@sleeper-draft-assistant/shared";

import type { AiProviderManager } from "../ai/provider-factory";
import type { SettingsStore } from "../settings-store";
import type { LocalDataResetCoordinator } from "../local-data-reset";
import type { RouteErrorHandler } from "./types";

type SettingsRouteDependencies = {
  localDataReset: LocalDataResetCoordinator;
  aiProviderManager: AiProviderManager;
  getSettingsStore(): SettingsStore;
  handleRouteError: RouteErrorHandler;
};

const executableReferenceMessages = new Map<PropertyKey | undefined, string>([
  ["codexBin", CODEX_EXECUTABLE_REFERENCE_MESSAGE],
  ["claudeBin", CLAUDE_EXECUTABLE_REFERENCE_MESSAGE],
  ["antigravityBin", ANTIGRAVITY_EXECUTABLE_REFERENCE_MESSAGE],
]);

export function registerSettingsRoutes(app: Hono, dependencies: SettingsRouteDependencies): void {
  app.get("/settings", (c) => c.json(dependencies.getSettingsStore().get()));

  app.put("/settings", async (c) => {
    const generation = dependencies.localDataReset.captureGeneration();
    try {
      const input = await c.req.json<Record<string, unknown>>();
      dependencies.localDataReset.assertCurrent(generation);
      const settings = dependencies.getSettingsStore().update(input);
      // Apply provider changes immediately, including cancellation of active news work.
      dependencies.aiProviderManager.get(settings);
      return c.json(settings);
    } catch (error) {
      if (error instanceof ZodError) {
        for (const issue of error.issues) {
          const message = executableReferenceMessages.get(issue.path[0]);
          if (message) return c.json({ error: message }, 400);
        }
      }
      return dependencies.handleRouteError(c, error);
    }
  });

  app.get("/ai/status", async (c) => {
    const settings = dependencies.getSettingsStore().get();
    const provider = dependencies.aiProviderManager.get(settings);
    return c.json(provider.checkStatus ? await provider.checkStatus() : provider.status());
  });
}
