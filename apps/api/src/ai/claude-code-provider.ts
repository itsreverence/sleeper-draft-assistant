import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import readline from "node:readline";
import { z } from "zod";

import { AiDraftDecisionSchema, DEFAULT_CLAUDE_MODEL, type NewsSource } from "@sleeper-draft-assistant/shared";

import { LocalMcpToolServer, MCP_SERVER_NAME, MCP_TOOL_PREFIX, mcpToolName, writeMcpConfigFile } from "./local-mcp-server";
import { appendNewsSources, createPlayerNewsTool, NewsLookupError, PLAYER_NEWS_LOOKUP_LIMIT, type NewsPlayer } from "./player-news";
import { buildDraftManagerPrompt, buildDraftStrategyPrompt, buildTeamManagerPrompt } from "./prompt";
import { claudeIsolationFailure, localCliFailure, toAiProviderUnavailableError } from "./provider-errors";
import { AiOperationQueue, draftThreadScope, instrumentTurnTools, mainBaseInstructions, newsHistory, newsLookupBudgetMs, parseAiDraftDecision, parseDraftQuestionAnswer, RESEARCH_BASE_INSTRUCTIONS, teamNewsPlayers, teamThreadScope, timingHistory, turnPrompt, validateAiDraftDecision } from "./provider-runtime";
import { createTeamTools } from "./team-tools";
import { AiRequestSupersededError, type AiAnswer, type AiDraftStrategy, type AiProvider, type AiProviderStatus, type AiRequestOptions, type AiTiming, type AiTool, type DraftQuestionContext, type DraftStrategyContext, type NewsLookupDiagnostic, type TeamAiContext } from "./types";

// Built-in tools each run may expose, verified against Claude Code 2.1.333
// stream-json init events. App tools arrive only through the app's MCP server.
type ClaudeToolPolicy = { builtinTools: readonly string[]; appTools: boolean };
export const CLAUDE_TOOL_POLICIES = {
  conversation: { builtinTools: [], appTools: true },
  strategy: { builtinTools: ["StructuredOutput"], appTools: true },
  research: { builtinTools: ["WebSearch"], appTools: false },
} as const satisfies Record<string, ClaudeToolPolicy>;

const ClaudeInitSchema = z.object({
  tools: z.array(z.string()),
  mcp_servers: z.array(z.object({ name: z.string(), status: z.string().optional() })),
});

export type ClaudeInitVerdict = "isolated" | "violation" | "tools_unavailable";

export function inspectClaudeInit(event: unknown, policy: ClaudeToolPolicy): ClaudeInitVerdict {
  const init = ClaudeInitSchema.safeParse(event);
  if (!init.success) return "violation";
  const builtins = init.data.tools.filter((tool) => !(policy.appTools && tool.startsWith(MCP_TOOL_PREFIX)));
  const servers = init.data.mcp_servers;
  const builtinsMatch = builtins.length === policy.builtinTools.length && policy.builtinTools.every((tool) => builtins.includes(tool));
  const serversMatch = policy.appTools ? servers.length === 1 && servers[0]?.name === MCP_SERVER_NAME : servers.length === 0;
  if (!builtinsMatch || !serversMatch) return "violation";
  return policy.appTools && servers[0]?.status !== "connected" ? "tools_unavailable" : "isolated";
}

// Claude Code 2.1.333 rejects a draft 2020-12 $schema reference, so send draft-07 without one.
// The app appends verified news sources itself.
const { $schema: _draftSchemaDialect, ...draftDecisionSchema } = z.toJSONSchema(AiDraftDecisionSchema.omit({ newsSources: true }), { target: "draft-7", io: "input" });
const draftDecisionJsonSchema = JSON.stringify(draftDecisionSchema);

type ClaudeRunArgs = {
  model: string;
  systemPrompt: string;
  mcpConfigPath: string;
  builtinTools: readonly string[];
  allowedTools: string[];
  jsonSchema?: string;
};

// Prompts travel over stdin, which keeps league data out of process listings
// and avoids command-line length limits.
export function claudeRunArgs(run: ClaudeRunArgs): string[] {
  return [
    "-p", "--verbose", "--model", run.model,
    "--input-format", "stream-json", "--output-format", "stream-json",
    ...(run.jsonSchema ? ["--json-schema", run.jsonSchema] : []),
    "--tools", run.builtinTools.join(","),
    "--disable-slash-commands", "--no-session-persistence",
    "--permission-mode", "dontAsk", "--setting-sources", "",
    "--strict-mcp-config", "--mcp-config", run.mcpConfigPath,
    ...(run.allowedTools.length ? ["--allowedTools", ...run.allowedTools] : []),
    "--system-prompt", run.systemPrompt,
  ];
}

export type ClaudeSpawn = (args: string[], cwd: string) => ChildProcessWithoutNullStreams;
type ClaudeTurnResult = { text: string; structuredOutput?: unknown };

// Failures before the turn's init event are startup failures.
class ClaudeTurnError extends Error {
  constructor(readonly phase: "startup" | "request", cause: Error) {
    super(cause.message, { cause });
  }
}

type PendingTurn = {
  resolve(result: ClaudeTurnResult): void;
  reject(error: Error): void;
  initVerified: boolean;
  texts: string[];
};

// One Claude Code process speaking stream-json. Every turn must open with an
// init event whose tools and MCP servers match the policy, or the process dies
// before the model acts.
export class ClaudeStreamProcess {
  private pending: PendingTurn | null = null;
  private failure: Error | null = null;

  constructor(private readonly proc: ChildProcessWithoutNullStreams, private readonly policy: ClaudeToolPolicy) {
    readline.createInterface({ input: proc.stdout }).on("line", (line) => this.handleLine(line));
    proc.stderr.resume();
    proc.stdin.on("error", () => undefined);
    proc.once("error", (error) => this.fail(error));
    // "close" follows the last stdout line, so a result written just before exit still lands.
    proc.once("close", (code, signal) => this.fail(new Error(`Claude Code exited (${signal ?? code ?? "unknown"}).`)));
  }

  isClosed(): boolean { return this.failure !== null; }

  send(prompt: string, endInput = false): Promise<ClaudeTurnResult> {
    if (this.failure) return Promise.reject(new ClaudeTurnError("startup", this.failure));
    if (this.pending) return Promise.reject(new Error("Claude Code is already running a turn."));
    return new Promise((resolve, reject) => {
      this.pending = { resolve, reject, initVerified: false, texts: [] };
      this.proc.stdin.write(`${JSON.stringify({ type: "user", message: { role: "user", content: prompt } })}\n`);
      if (endInput) this.proc.stdin.end();
    });
  }

  fail(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    const turn = this.pending;
    this.pending = null;
    turn?.reject(new ClaudeTurnError(turn.initVerified ? "request" : "startup", error));
    this.proc.kill();
  }

  close(): void { this.fail(new Error("Claude Code closed.")); }

  private handleLine(line: string) {
    let event: { type?: unknown; subtype?: unknown; is_error?: unknown; result?: unknown; structured_output?: unknown; message?: { content?: unknown } };
    try { event = JSON.parse(line); } catch { return; }
    const turn = this.pending;
    if (!turn || !event || typeof event !== "object") return;

    if (event.type === "system" && event.subtype === "init") {
      const verdict = inspectClaudeInit(event, this.policy);
      if (verdict === "violation") return this.fail(claudeIsolationFailure());
      if (verdict === "tools_unavailable") return this.fail(new Error("Claude Code could not connect to the app's fantasy tools."));
      turn.initVerified = true;
      return;
    }
    if (event.type !== "assistant" && event.type !== "result") return;
    if (!turn.initVerified) return this.fail(claudeIsolationFailure());

    if (event.type === "assistant") {
      const content = Array.isArray(event.message?.content) ? event.message.content : [];
      for (const block of content) if (block?.type === "text" && typeof block.text === "string") turn.texts.push(block.text);
      return;
    }
    this.pending = null;
    if (event.is_error === true || event.subtype !== "success") {
      turn.reject(new ClaudeTurnError("request", new Error(typeof event.result === "string" ? event.result : `Claude Code turn failed (${String(event.subtype)}).`)));
      return;
    }
    turn.resolve({
      text: typeof event.result === "string" ? event.result : turn.texts.join(""),
      ...(event.structured_output === undefined ? {} : { structuredOutput: event.structured_output }),
    });
  }
}

// The generation clock pauses while app tools run; a wall-clock bound still
// covers tool waits.
class TurnDeadline {
  private remaining: number;
  private resumedAt = performance.now();
  private waiting = 0;
  private done = false;
  private activeTimer: ReturnType<typeof setTimeout>;
  private readonly wallTimer: ReturnType<typeof setTimeout>;

  constructor(timeoutMs: number, toolWaitMs: number, private readonly expire: () => void) {
    this.remaining = timeoutMs;
    this.activeTimer = setTimeout(expire, timeoutMs);
    this.wallTimer = setTimeout(expire, timeoutMs + toolWaitMs);
  }

  pause() {
    if (this.done || this.waiting++ > 0) return;
    clearTimeout(this.activeTimer);
    this.remaining -= performance.now() - this.resumedAt;
  }

  resume() {
    if (this.done || --this.waiting > 0) return;
    this.resumedAt = performance.now();
    this.activeTimer = setTimeout(this.expire, Math.max(1, this.remaining));
  }

  clear() {
    this.done = true;
    clearTimeout(this.activeTimer);
    clearTimeout(this.wallTimer);
  }
}

type ClaudeSession = { process: ClaudeStreamProcess; tools: LocalMcpToolServer; toolNames: string };

// An idle conversation process holds about 190 MB, so keep the most recent
// draft and team conversations and let older scopes resend renderer history.
export const MAX_CLAUDE_CONVERSATIONS = 2;
type ProviderTurn = { tools: AiTool[]; skipNews: boolean; toolWaitMs: number };

export type ClaudeCodeProviderOptions = {
  claudeBin?: string;
  model?: string;
  webSearch?: boolean;
  timeoutMs?: number;
  spawnClaude?: ClaudeSpawn;
};

export class ClaudeCodeProvider implements AiProvider {
  private readonly model: string;
  private readonly webSearch: boolean;
  private readonly timeoutMs: number;
  private readonly newsLookupBudgetMs: number;
  private readonly spawnClaude: ClaudeSpawn;
  private readonly queue = new AiOperationQueue();
  private readonly sessions = new Map<string, ClaudeSession>();
  private readonly oneShotSessions = new Set<ClaudeSession>();
  private readonly cancelNewsLookups = new Set<() => void>();
  private readonly recentTimings = timingHistory();
  private readonly recentNewsLookups = newsHistory();
  private closed = false;
  private availability: "available" | "unavailable" | undefined;
  private availabilityDetail: string | undefined;

  constructor(options: ClaudeCodeProviderOptions = {}) {
    this.model = options.model ?? DEFAULT_CLAUDE_MODEL;
    this.webSearch = options.webSearch ?? true;
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.newsLookupBudgetMs = newsLookupBudgetMs(this.timeoutMs);
    this.spawnClaude = options.spawnClaude ?? defaultClaudeSpawn(options.claudeBin ?? "claude");
  }

  status(): AiProviderStatus {
    return {
      id: "claude-code",
      label: "Claude Code",
      configured: true,
      ...(this.availability ? { availability: this.availability } : {}),
      experimental: true,
      detail: this.availabilityDetail
        ?? `Claude Code will use model ${this.model}. Claude Code must be installed and signed in on this computer.`,
    };
  }

  timingDiagnostics(): AiTiming[] { return this.recentTimings.list(); }

  newsDiagnostics(): NewsLookupDiagnostic[] { return this.recentNewsLookups.list(); }

  async checkStatus(): Promise<AiProviderStatus> {
    try {
      if (!await this.readLoggedIn()) throw localCliFailure("claude", "auth_required");
      this.markAvailable();
    } catch (error) {
      this.markUnavailable(error, "startup");
    }
    return this.status();
  }

  async strategizeDraft(context: DraftStrategyContext, tools: AiTool[] = [], options: AiRequestOptions = {}): Promise<AiDraftStrategy> {
    const result = await this.schedule("draft_strategy", draftThreadScope(context), context.playerEvidence, tools, options, async (turn) => {
      const session = await this.openSession(CLAUDE_TOOL_POLICIES.strategy, turn.tools, draftDecisionJsonSchema);
      this.oneShotSessions.add(session);
      try {
        return await this.sendTurn(session, turnPrompt(buildDraftStrategyPrompt(context), { skipNews: turn.skipNews, webSearch: this.webSearch }), turn, true);
      } finally {
        this.oneShotSessions.delete(session);
        closeSession(session);
      }
    });
    const decision = result.value.structuredOutput === undefined
      ? parseAiDraftDecision(result.value.text)
      : validateAiDraftDecision(result.value.structuredOutput);
    return { provider: this.status(), decision: { ...decision, newsSources: result.sources } };
  }

  async answerDraftQuestion(context: DraftQuestionContext, tools: AiTool[] = [], options: AiRequestOptions = {}): Promise<AiAnswer> {
    const scope = draftThreadScope(context);
    const result = await this.schedule("draft_question", scope, context.playerEvidence, tools, options, (turn) =>
      this.converse(scope, turn, (reused) => buildDraftManagerPrompt(reused || !this.webSearch ? { ...context, conversationHistory: [] } : context)));
    const parsed = parseDraftQuestionAnswer(result.value.text);
    return {
      provider: this.status(),
      answer: appendNewsSources(parsed.answer || "Claude Code completed without returning visible text.", result.sources),
      ...(parsed.strategyProposal ? { strategyProposal: parsed.strategyProposal } : {}),
    };
  }

  async answerTeamQuestion(context: TeamAiContext, options: AiRequestOptions = {}): Promise<AiAnswer> {
    const scope = teamThreadScope(context);
    const result = await this.schedule("team_question", scope, teamNewsPlayers(context), createTeamTools(context), options, (turn) =>
      this.converse(scope, turn, (reused) => buildTeamManagerPrompt(reused || !this.webSearch ? { ...context, conversationHistory: [] } : context)));
    return {
      provider: this.status(),
      answer: appendNewsSources(result.value.text || "Claude Code completed without returning visible text.", result.sources),
    };
  }

  close(): void {
    this.closed = true;
    this.queue.close();
    this.closeNewsLookups();
    for (const session of [...this.sessions.values(), ...this.oneShotSessions]) closeSession(session);
    this.sessions.clear();
    this.oneShotSessions.clear();
  }

  private schedule<T>(
    kind: AiTiming["kind"],
    scope: string,
    players: NewsPlayer[],
    tools: AiTool[],
    options: AiRequestOptions,
    run: (turn: ProviderTurn) => Promise<T>,
  ): Promise<{ value: T; sources: NewsSource[] }> {
    const queuedAt = performance.now();
    if (this.queue.busy) options.onPhase?.("queued");
    return this.queue.enqueue(async () => {
      options.onPhase?.("thinking");
      if (options.isCurrent && !await options.isCurrent()) throw new AiRequestSupersededError();
      if (this.closed) throw new AiRequestSupersededError();
      const timing: AiTiming = { kind, queueMs: performance.now() - queuedAt, modelMs: 0, toolMs: 0, newsMs: 0 };
      const startedAt = performance.now();
      let active = true;
      const news = createPlayerNewsTool(players, (prompt) => this.lookupNews(prompt, () => active), (diagnostic) => this.recentNewsLookups.push(diagnostic));
      const skipNews = kind === "draft_strategy" && options.automatic === true;
      try {
        const value = await run({
          tools: instrumentTurnTools(this.webSearch ? [...tools, news.tool] : tools, { skipNews, timing, onPhase: options.onPhase }),
          skipNews,
          toolWaitMs: this.webSearch && !skipNews ? PLAYER_NEWS_LOOKUP_LIMIT * this.newsLookupBudgetMs : 0,
        });
        this.markAvailable();
        return { value, sources: news.sources };
      } catch (error) {
        if (error instanceof AiRequestSupersededError || this.closed) throw new AiRequestSupersededError();
        throw this.markUnavailable(error instanceof ClaudeTurnError ? error.cause : error, error instanceof ClaudeTurnError ? error.phase : "request");
      } finally {
        active = false;
        this.closeNewsLookups();
        timing.modelMs = Math.max(0, performance.now() - startedAt - timing.toolMs);
        if (!this.closed) this.recentTimings.push(timing);
      }
    }, kind !== "draft_strategy" || !options.automatic, kind === "draft_strategy" ? scope : undefined);
  }

  // Conversations keep one process per draft or team scope, so follow-ups reuse
  // the model's own context instead of resending renderer history.
  private async converse(scope: string, turn: ProviderTurn, buildPrompt: (reused: boolean) => string): Promise<ClaudeTurnResult> {
    let session = this.sessions.get(scope);
    if (session && (session.process.isClosed() || session.toolNames !== toolNamesKey(turn.tools))) {
      this.sessions.delete(scope);
      closeSession(session);
      session = undefined;
    }
    const reused = Boolean(session);
    if (!session) session = await this.openSession(CLAUDE_TOOL_POLICIES.conversation, turn.tools);
    this.sessions.delete(scope);
    this.sessions.set(scope, session);
    for (const [oldScope, oldSession] of this.sessions) {
      if (this.sessions.size <= MAX_CLAUDE_CONVERSATIONS) break;
      this.sessions.delete(oldScope);
      closeSession(oldSession);
    }
    try {
      return await this.sendTurn(session, turnPrompt(buildPrompt(reused), { skipNews: turn.skipNews, webSearch: this.webSearch }), turn);
    } catch (error) {
      if (this.sessions.get(scope) === session) this.sessions.delete(scope);
      closeSession(session);
      throw error;
    }
  }

  private async openSession(policy: ClaudeToolPolicy, tools: AiTool[], jsonSchema?: string): Promise<ClaudeSession> {
    const server = await LocalMcpToolServer.start();
    if (this.closed) {
      await server.close();
      throw new AiRequestSupersededError();
    }
    try {
      const mcpConfigPath = server.writeConfigFile();
      const args = claudeRunArgs({
        model: this.model,
        systemPrompt: mainBaseInstructions(this.webSearch),
        mcpConfigPath,
        builtinTools: policy.builtinTools,
        allowedTools: tools.map((tool) => mcpToolName(tool.definition.name)),
        jsonSchema,
      });
      return { process: new ClaudeStreamProcess(this.spawnClaude(args, path.dirname(mcpConfigPath)), policy), tools: server, toolNames: toolNamesKey(tools) };
    } catch (error) {
      void server.close();
      throw new ClaudeTurnError("startup", error instanceof Error ? error : new Error(String(error)));
    }
  }

  private async sendTurn(session: ClaudeSession, prompt: string, turn: ProviderTurn, endInput = false): Promise<ClaudeTurnResult> {
    const deadline = new TurnDeadline(this.timeoutMs, turn.toolWaitMs, () => session.process.fail(new Error(`Claude Code timed out after ${this.timeoutMs}ms.`)));
    session.tools.setTools(turn.tools.map((tool) => ({
      ...tool,
      execute: async (args: unknown) => {
        deadline.pause();
        try { return await tool.execute(args); } finally { deadline.resume(); }
      },
    })));
    try {
      return await session.process.send(prompt, endInput);
    } finally {
      deadline.clear();
    }
  }

  // Each lookup is a short-lived process with WebSearch only, no MCP servers,
  // and a public-only prompt.
  private async lookupNews(prompt: string, isActive: () => boolean): Promise<string> {
    if (!this.webSearch || this.closed || !isActive()) throw new NewsLookupError("cancelled");
    const config = writeMcpConfigFile({ mcpServers: {} });
    let stopped: "timeout" | "cancelled" | null = null;
    let research: ClaudeStreamProcess | null = null;
    const stop = (reason: "timeout" | "cancelled") => { stopped ??= reason; research?.close(); };
    const cancel = () => stop("cancelled");
    this.cancelNewsLookups.add(cancel);
    const timer = setTimeout(() => stop("timeout"), this.newsLookupBudgetMs);
    try {
      research = new ClaudeStreamProcess(this.spawnClaude(claudeRunArgs({
        model: this.model,
        systemPrompt: RESEARCH_BASE_INSTRUCTIONS,
        mcpConfigPath: config.path,
        builtinTools: CLAUDE_TOOL_POLICIES.research.builtinTools,
        allowedTools: ["WebSearch"],
      }), path.dirname(config.path)), CLAUDE_TOOL_POLICIES.research);
      const result = await research.send(prompt, true);
      if (this.closed || !isActive()) throw new NewsLookupError("cancelled");
      return result.text;
    } catch (error) {
      if (stopped) throw new NewsLookupError(stopped);
      if (this.closed || !isActive()) throw new NewsLookupError("cancelled");
      throw error;
    } finally {
      clearTimeout(timer);
      this.cancelNewsLookups.delete(cancel);
      research?.close();
      config.remove();
    }
  }

  private closeNewsLookups() {
    for (const cancel of this.cancelNewsLookups) cancel();
    this.cancelNewsLookups.clear();
  }

  private readLoggedIn(): Promise<boolean> {
    return new Promise((resolve, reject) => {
      const proc = this.spawnClaude(["auth", "status"], tmpdir());
      let stdout = "";
      proc.stdout.setEncoding("utf8").on("data", (chunk: string) => { if (stdout.length < 65_536) stdout += chunk; });
      proc.stderr.resume();
      proc.stdin.on("error", () => undefined).end();
      const timer = setTimeout(() => {
        proc.kill();
        reject(new Error(`Claude Code timed out after ${this.timeoutMs}ms.`));
      }, this.timeoutMs);
      proc.once("error", (error) => { clearTimeout(timer); reject(error); });
      proc.once("close", () => {
        clearTimeout(timer);
        try {
          const parsed = z.object({ loggedIn: z.boolean() }).safeParse(JSON.parse(stdout));
          if (parsed.success) return resolve(parsed.data.loggedIn);
        } catch {
          // Fall through to a startup failure without echoing the output.
        }
        reject(localCliFailure("claude", "start_failed"));
      });
    });
  }

  private markAvailable(): void {
    this.availability = "available";
    this.availabilityDetail = `Using model ${this.model}.`;
  }

  private markUnavailable(error: unknown, phase: "startup" | "request") {
    const providerError = toAiProviderUnavailableError(error, phase, "claude");
    this.availability = "unavailable";
    this.availabilityDetail = providerError.publicMessage;
    return providerError;
  }
}

function toolNamesKey(tools: AiTool[]): string {
  return tools.map((tool) => tool.definition.name).join(",");
}

function closeSession(session: ClaudeSession): void {
  session.process.close();
  void session.tools.close();
}

function defaultClaudeSpawn(claudeBin: string): ClaudeSpawn {
  let launch: ClaudeLaunch | undefined;
  const env = { ...process.env };
  delete env.SLEEPER_AI_API_TOKEN;
  delete env.VITE_SLEEPER_AI_API_TOKEN;
  return (args, cwd) => {
    launch ??= resolveClaudeLaunch(claudeBin);
    return spawn(launch.command, [...launch.args, ...args], { cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  };
}

export type ClaudeLaunch = { command: string; args: string[] };

export type WindowsClaudeLookup = {
  findCommand: (command: string) => string | null;
  fileExists: (filePath: string) => boolean;
  env: { APPDATA?: string; LOCALAPPDATA?: string; USERPROFILE?: string };
};

const defaultWindowsLookup = (): WindowsClaudeLookup => ({
  findCommand: findFirstWindowsCommand,
  fileExists: existsSync,
  env: { APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA, USERPROFILE: process.env.USERPROFILE },
});

// Windows never runs a .cmd through cmd.exe. The native claude.exe runs
// directly, and an npm claude.cmd becomes node.exe plus the package's cli.js.
export function resolveClaudeLaunch(
  claudeBin: string,
  platform: NodeJS.Platform = process.platform,
  lookup: WindowsClaudeLookup = defaultWindowsLookup(),
): ClaudeLaunch {
  if (platform !== "win32") return { command: claudeBin, args: [] };
  const normalized = claudeBin.trim().toLowerCase();
  if (normalized === "claude" || normalized === "claude.exe") {
    const executable = findNativeClaude(lookup);
    if (executable) return { command: executable, args: [] };
    if (normalized === "claude.exe") throw new Error("Windows could not locate Claude Code. Configure its full path in Settings.");
  }
  if (normalized === "claude" || normalized === "claude.cmd") {
    const launcher = lookup.findCommand("claude.cmd") ?? defaultNpmLauncher(lookup);
    if (launcher) return resolveNpmClaudeLauncher(launcher, lookup);
    throw new Error("Windows could not locate Claude Code. Configure its full path in Settings.");
  }
  if (normalized.endsWith(".cmd")) return resolveNpmClaudeLauncher(claudeBin, lookup);
  return { command: claudeBin, args: [] };
}

function findNativeClaude(lookup: WindowsClaudeLookup): string | null {
  const candidates = [
    lookup.env.USERPROFILE && path.win32.join(lookup.env.USERPROFILE, ".local", "bin", "claude.exe"),
    lookup.env.LOCALAPPDATA && path.win32.join(lookup.env.LOCALAPPDATA, "Programs", "claude", "claude.exe"),
  ].filter((candidate): candidate is string => Boolean(candidate));
  return lookup.findCommand("claude.exe") ?? candidates.find((candidate) => lookup.fileExists(candidate)) ?? null;
}

// The app inherits Explorer's PATH, which can lack npm's per-user directory.
function defaultNpmLauncher(lookup: WindowsClaudeLookup): string | null {
  if (!lookup.env.APPDATA) return null;
  const launcher = path.win32.join(lookup.env.APPDATA, "npm", "claude.cmd");
  return lookup.fileExists(launcher) ? launcher : null;
}

function resolveNpmClaudeLauncher(cmdLauncher: string, lookup: WindowsClaudeLookup): ClaudeLaunch {
  const cliScript = path.win32.join(path.win32.dirname(cmdLauncher), "node_modules", "@anthropic-ai", "claude-code", "cli.js");
  if (!lookup.fileExists(cliScript)) {
    throw new Error("The configured claude.cmd is not an npm Claude Code launcher. Configure claude.exe instead.");
  }
  const nodeExecutable = lookup.findCommand("node.exe");
  if (!nodeExecutable) throw new Error("Windows could not locate node.exe required by the npm Claude Code launcher.");
  return { command: nodeExecutable, args: [cliScript] };
}

function findFirstWindowsCommand(command: string): string | null {
  try {
    return execFileSync("where.exe", [command], { encoding: "utf8", windowsHide: true })
      .split(/\r?\n/)
      .map((entry) => entry.trim())
      .find(Boolean) ?? null;
  } catch {
    return null;
  }
}
