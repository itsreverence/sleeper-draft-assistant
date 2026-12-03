import { fireEvent, render, screen } from "@testing-library/svelte";
import { describe, expect, it, vi } from "vitest";

import { createAiProviderStatusFixture, createAppSettingsFixture } from "../testing/draft-fixtures";
import AiProviderForm from "./AiProviderForm.svelte";

describe("AI provider form", () => {
  it("lets the user trade Fast response speed for higher Codex credit usage", async () => {
    const onSave = vi.fn();
    render(AiProviderForm, {
      settings: createAppSettingsFixture({
        aiProvider: "codex-app-server",
        codexServiceTier: "fast",
      }),
      providerStatus: createAiProviderStatusFixture({
        id: "codex-app-server",
        configured: true,
      }),
      isSaving: false,
      onSave,
    });

    const fastResponses = screen.getByRole("checkbox", { name: "Fast responses" }) as HTMLInputElement;
    expect(fastResponses.checked).toBe(true);
    const webSearch = screen.getByRole("checkbox", { name: "Web search" }) as HTMLInputElement;
    expect(webSearch.checked).toBe(true);
    expect(screen.getByText(/2.5× ChatGPT credits/i)).toBeTruthy();
    expect(screen.getByText("Codex command or path")).toBeTruthy();
    expect(screen.getByText("Response timeout (ms)")).toBeTruthy();

    await fireEvent.click(fastResponses);
    await fireEvent.click(webSearch);
    await fireEvent.click(screen.getByRole("button", { name: "Save Assistant settings" }));

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ codexServiceTier: "default", codexWebSearch: false }));
  });

  it("configures Claude Code with its own command, model, timeout, and web search", async () => {
    const onSave = vi.fn();
    render(AiProviderForm, {
      settings: createAppSettingsFixture({ aiProvider: "noop", codexWebSearch: true, claudeWebSearch: true }),
      providerStatus: null,
      isSaving: false,
      onSave,
    });

    await fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "claude-code" } });
    expect(screen.queryByText("Codex command or path")).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "Fast responses" })).toBeNull();
    expect(screen.getByText("claude auth login")).toBeTruthy();
    const models = [...document.querySelectorAll("#claude-model-options option")].map((option) => (option as HTMLOptionElement).value);
    expect(models).toEqual(["haiku", "sonnet", "opus"]);

    await fireEvent.input(screen.getByLabelText("Claude Code command or path"), { target: { value: "  /opt/claude  " } });
    await fireEvent.input(screen.getByLabelText(/^Model/), { target: { value: "opus" } });
    await fireEvent.input(screen.getByLabelText("Response timeout (ms)"), { target: { value: "90000" } });
    await fireEvent.click(screen.getByRole("checkbox", { name: "Web search" }));
    await fireEvent.click(screen.getByRole("button", { name: "Save Assistant settings" }));

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      aiProvider: "claude-code", claudeBin: "/opt/claude", claudeModel: "opus", claudeTimeoutMs: 90000, claudeWebSearch: false,
      codexBin: "codex", codexWebSearch: true,
    }));
  });

  it.each([
    ["the configured Claude Code provider", "claude-code", "claude-code"],
    ["Codex when the Assistant is disabled", "noop", "codex-app-server"],
  ] as const)("requires a local provider, starting from %s", async (_label, configured, expected) => {
    const onSave = vi.fn();
    render(AiProviderForm, {
      settings: createAppSettingsFixture({ aiProvider: configured }),
      providerStatus: null,
      isSaving: false,
      requireProvider: true,
      onSave,
    });
    const select = screen.getByLabelText("Provider") as HTMLSelectElement;
    expect(select.value).toBe(expected);
    expect([...select.options].map((option) => option.value)).toEqual(["codex-app-server", "claude-code"]);
    await fireEvent.click(screen.getByRole("button", { name: "Save Assistant settings" }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ aiProvider: expected }));
  });
});
