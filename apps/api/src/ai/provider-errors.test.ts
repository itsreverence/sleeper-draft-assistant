import { describe, expect, it } from "vitest";

import { antigravityIsolationFailure, claudeIsolationFailure, toAiProviderUnavailableError } from "./provider-errors";

describe("AI provider error classification", () => {
  it("turns an app-server startup/configuration failure into safe guidance", () => {
    const error = toAiProviderUnavailableError(
      new Error("Error loading configuration: C:\\Users\\private-user\\.codex\\config.toml: unknown variant default"),
      "startup",
    );

    expect(error.code).toBe("codex_start_failed");
    expect(error.publicMessage).toContain("Update the Codex CLI");
    expect(error.publicMessage).toContain("codex login status");
    expect(error.publicMessage).not.toContain("private-user");
    expect(error.publicMessage).not.toContain("config.toml");
  });

  it("does not mislabel an unexpected turn failure as a startup failure", () => {
    const error = toAiProviderUnavailableError(new Error("Turn failed"), "request");
    expect(error.code).toBe("codex_request_failed");
    expect(error.publicMessage).toContain("could not complete the request");
    expect(error.publicMessage).not.toContain("could not start");
  });

  it("classifies missing CLI, authentication, model, and timeout failures", () => {
    expect(toAiProviderUnavailableError(new Error("Windows could not locate the Codex CLI")).code).toBe("codex_not_found");
    expect(toAiProviderUnavailableError(new Error("Login required")).code).toBe("codex_auth_required");
    expect(toAiProviderUnavailableError(new Error("Model unavailable")).code).toBe("codex_model_unavailable");
    expect(toAiProviderUnavailableError(new Error("Request timed out")).code).toBe("codex_timeout");
  });

  it("gives Claude Code failures their own codes and recovery commands without raw CLI text", () => {
    const privateText = "/home/private-user/.claude/settings.json sk-ant-private";
    const cases: Array<[string, "startup" | "request", string]> = [
      ["spawn /home/private-user/bin/claude ENOENT", "startup", "claude_not_found"],
      ["Windows could not locate Claude Code. Configure its full path in Settings.", "startup", "claude_not_found"],
      [`Not logged in · Please run /login ${privateText}`, "request", "claude_auth_required"],
      [`Invalid API key · Please run /login ${privateText}`, "request", "claude_auth_required"],
      [`There's an issue with the selected model (private-model). It may not exist or you may not have access to it. ${privateText}`, "request", "claude_model_unavailable"],
      ["Claude Code timed out after 60000ms.", "request", "claude_timeout"],
      [`exited (1) ${privateText}`, "startup", "claude_start_failed"],
      [`exited (1) ${privateText}`, "request", "claude_request_failed"],
    ];
    for (const [message, phase, code] of cases) {
      const error = toAiProviderUnavailableError(new Error(message), phase, "claude");
      expect(error.code).toBe(code);
      expect(error.publicMessage).toContain("Claude");
      expect(error.publicMessage).not.toMatch(/private|sk-ant|settings\.json/);
    }
    expect(toAiProviderUnavailableError(new Error("Not logged in"), "request", "claude").publicMessage).toContain("claude auth login");
    expect(toAiProviderUnavailableError(new Error("boom"), "startup", "claude").publicMessage).toContain("claude auth status");
    expect(claudeIsolationFailure().code).toBe("claude_isolation_failed");
  });

  it("gives Antigravity failures their own codes and agy recovery commands without raw CLI text", () => {
    const privateText = "/home/private-user/.gemini/config/mcp_config.json AIza-private";
    const cases: Array<[string, "startup" | "request", string]> = [
      ["spawn /home/private-user/bin/agy ENOENT", "startup", "antigravity_not_found"],
      ["Windows could not locate the Antigravity CLI. Configure its full path in Settings.", "startup", "antigravity_not_found"],
      [`Authentication required ${privateText}`, "request", "antigravity_auth_required"],
      [`Please sign in to view available models ${privateText}`, "startup", "antigravity_auth_required"],
      [`model private-model not found ${privateText}`, "request", "antigravity_model_unavailable"],
      ["Antigravity timed out after 60000ms.", "request", "antigravity_timeout"],
      [`Antigravity .cmd wrappers are not supported. ${privateText}`, "startup", "antigravity_start_failed"],
      [`exited (1) ${privateText}`, "request", "antigravity_request_failed"],
    ];
    for (const [message, phase, code] of cases) {
      const error = toAiProviderUnavailableError(new Error(message), phase, "antigravity");
      expect(error.code).toBe(code);
      expect(error.publicMessage).toContain("Antigravity");
      expect(error.publicMessage).not.toMatch(/private|AIza|mcp_config\.json/);
    }
    expect(toAiProviderUnavailableError(new Error("Authentication required"), "request", "antigravity").publicMessage).toContain("`agy` once to sign in");
    expect(toAiProviderUnavailableError(new Error("boom"), "startup", "antigravity").publicMessage).toContain("agy models");
    expect(antigravityIsolationFailure()).toMatchObject({ code: "antigravity_isolation_failed", publicMessage: expect.stringContaining("only the Assistant's tools") });
  });

  it("keeps Codex messages for Codex failures", () => {
    expect(toAiProviderUnavailableError(new Error("Windows could not locate node.exe required by the npm Codex launcher."), "startup").code).toBe("codex_start_failed");
    expect(toAiProviderUnavailableError(new Error("Not logged in")).publicMessage).toContain("codex login status");
  });
});
