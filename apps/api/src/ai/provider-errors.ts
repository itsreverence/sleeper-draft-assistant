export type LocalAiCli = "codex" | "claude" | "antigravity";
type FailureKind = "not_found" | "auth_required" | "model_unavailable" | "timeout" | "start_failed" | "request_failed";

export type AiProviderFailureCode =
  | `${LocalAiCli}_${FailureKind}`
  | "codex_mcp_isolation_failed"
  | "claude_isolation_failed"
  | "antigravity_isolation_failed";

export class AiProviderUnavailableError extends Error {
  constructor(
    readonly code: AiProviderFailureCode,
    readonly publicMessage: string,
    options?: ErrorOptions,
  ) {
    super(publicMessage, options);
    this.name = "AiProviderUnavailableError";
  }
}

// Public messages never include raw CLI output, local paths, or configuration contents.
const publicMessages: Record<LocalAiCli, Record<FailureKind, string>> = {
  codex: {
    not_found: "Codex CLI was not found. Install or update Codex, then verify the command in Settings.",
    auth_required: "Codex is not signed in. Run `codex login status`, sign in if needed, then retry.",
    model_unavailable: "The selected Codex model is unavailable. Choose another model in Settings and retry.",
    timeout: "Codex did not respond in time. Verify the CLI and login, then retry.",
    start_failed: "Codex could not start. Update the Codex CLI, run `codex login status`, and check its configuration before retrying.",
    request_failed: "Codex could not complete the request. Verify its login and selected model, then retry.",
  },
  claude: {
    not_found: "Claude Code was not found. Install or update Claude Code, then verify the command in Settings.",
    auth_required: "Claude Code is not signed in. Run `claude auth status`, sign in with `claude auth login` if needed, then retry.",
    model_unavailable: "The selected Claude model is unavailable. Choose another model in Settings and retry.",
    timeout: "Claude Code did not respond in time. Verify the CLI and login, then retry.",
    start_failed: "Claude Code could not start. Update Claude Code, run `claude auth status`, and check the command in Settings before retrying.",
    request_failed: "Claude Code could not complete the request. Verify its login and selected model, then retry.",
  },
  antigravity: {
    not_found: "Antigravity CLI was not found. Install or update agy, then verify the command in Settings.",
    auth_required: "Antigravity is not signed in. Run `agy` once to sign in, confirm that `agy models` lists models, then retry.",
    model_unavailable: "The selected Antigravity model is unavailable. Run `agy models` to see the models your account can use, choose one in Settings, and retry.",
    timeout: "Antigravity did not respond in time. Verify the CLI and sign-in, then retry.",
    start_failed: "Antigravity could not start. Update agy, run `agy models` to confirm sign-in, and check the command in Settings before retrying.",
    request_failed: "Antigravity could not complete the request. Verify its sign-in and selected model, then retry.",
  },
};

export function localCliFailure(cli: LocalAiCli, kind: FailureKind, cause?: unknown): AiProviderUnavailableError {
  return new AiProviderUnavailableError(`${cli}_${kind}`, publicMessages[cli][kind], { cause });
}

export function claudeIsolationFailure(cause?: unknown): AiProviderUnavailableError {
  return new AiProviderUnavailableError(
    "claude_isolation_failed",
    "Claude Code could not confirm that only the Assistant's tools are enabled. Update Claude Code, then retry.",
    { cause },
  );
}

export function antigravityIsolationFailure(cause?: unknown): AiProviderUnavailableError {
  return new AiProviderUnavailableError(
    "antigravity_isolation_failed",
    "Antigravity could not confirm that only the Assistant's tools are enabled. Update agy and check that its MCP configuration is valid, then retry.",
    { cause },
  );
}

const includesAny = (text: string, patterns: string[]) => patterns.some((pattern) => text.includes(pattern));

function classify(normalized: string): FailureKind | null {
  if (includesAny(normalized, ["could not locate the codex cli", "could not locate claude code", "could not locate the antigravity cli", "configure its full path", "enoent"])) {
    return "not_found";
  }
  if (includesAny(normalized, ["not logged in", "login required", "authentication required", "unauthorized", "invalid api key", "please run /login", "please sign in"])) {
    return "auth_required";
  }
  if (normalized.includes("model") && includesAny(normalized, ["not found", "unavailable", "may not exist"])) return "model_unavailable";
  if (includesAny(normalized, ["timed out", "timeout"])) return "timeout";
  return null;
}

export function toAiProviderUnavailableError(
  error: unknown,
  phase: "startup" | "request" = "request",
  cli: LocalAiCli = "codex",
): AiProviderUnavailableError {
  if (error instanceof AiProviderUnavailableError) return error;
  const message = error instanceof Error ? error.message : String(error);
  const kind = classify(message.toLowerCase()) ?? (phase === "startup" ? "start_failed" : "request_failed");
  return localCliFailure(cli, kind, error);
}
