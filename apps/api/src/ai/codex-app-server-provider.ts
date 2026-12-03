import { createTeamTools } from "./team-tools";
import { AiRequestSupersededError } from "./types";
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { z } from "zod";

import { DEFAULT_CODEX_MODEL, type CodexServiceTier } from "@sleeper-draft-assistant/shared";

import type { AiAnswer, AiRequestOptions, AiTiming, AiDraftStrategy, AiProvider, AiProviderStatus, AiTool, AiToolDefinition, DraftQuestionContext, DraftStrategyContext, TeamAiContext } from "./types";
import { buildDraftManagerPrompt, buildDraftStrategyPrompt, buildTeamManagerPrompt } from "./prompt";
import { AiProviderUnavailableError, toAiProviderUnavailableError } from "./provider-errors";
import { appendNewsSources, createPlayerNewsTool, NewsLookupError, newsDomains, PLAYER_NEWS_LOOKUP_LIMIT, type NewsPlayer } from "./player-news";
import type { NewsLookupDiagnostic } from "./types";
import { AiOperationQueue, draftThreadScope, instrumentTurnTools, mainBaseInstructions, newsHistory, newsLookupBudgetMs, parseAiDraftDecision, parseDraftQuestionAnswer, RESEARCH_BASE_INSTRUCTIONS, teamNewsPlayers, teamThreadScope, timingHistory, turnPrompt } from "./provider-runtime";

export { parseAiDraftDecision, parseDraftQuestionAnswer } from "./provider-runtime";

type JsonRpcMessage = {
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string };
};

type PendingRequest = {
  resolve: (message: JsonRpcMessage) => void;
  reject: (error: Error) => void;
};

// Verified with codex-cli 0.163.0 `codex features list`.
const disabledCodexToolFeatures = {
  "features.apps": false,
  "features.plugins": false,
  "features.remote_plugin": false,
  "features.browser_use": false,
  "features.browser_use_external": false,
  "features.browser_use_full_cdp_access": false,
  "features.browser_annotation_api": false,
  "features.in_app_browser": false,
  "features.computer_use": false,
  "features.in_app_local_automation": false,
  "features.shell_tool": false,
  "features.unified_exec": false,
  "features.unified_exec_tty": false,
};

const disabledResearchToolFeatures = {
  ...disabledCodexToolFeatures,
  "features.code_mode_host": false,
  "features.multi_agent": false,
  "features.image_generation": false,
  "features.view_image": false,
  "features.skill_search": false,
  "features.skill_mcp_dependency_install": false,
  "features.hooks": false,
  "features.goals": false,
  "features.worktrees": false,
  "features.tool_suggest": false,
  "features.sleep_tool": false,
};

const mcpConfigSchema = z.object({
  config: z.object({
    mcp_servers: z.record(z.string().min(1), z.object({ enabled: z.boolean() })),
  }),
});

// A nested override, not dotted keys: Codex server names may contain dots.
export async function getMcpIsolationConfig(client: CodexAppServerClient): Promise<{ mcp_servers: Record<string, { enabled: false }> }> {
  const isolationFailed = (cause?: unknown) => new AiProviderUnavailableError(
    "codex_mcp_isolation_failed",
    "Codex could not confirm that your MCP servers are off for the Assistant. Update the Codex CLI, check its MCP configuration, then retry.",
    { cause },
  );
  let result: unknown;
  try {
    result = await client.request("config/read", { includeLayers: false, cwd: process.cwd() });
  } catch (error) {
    // An older CLI without config/read, or an invalid config.toml, rejects here.
    // Only the client's own deadline is a timeout. Config errors can mention startup_timeout_sec.
    if (error instanceof Error && error.message.startsWith("Codex app-server request config/read timed out")) throw error;
    throw isolationFailed(error);
  }
  const parsed = mcpConfigSchema.safeParse(result);
  if (!parsed.success) throw isolationFailed();
  return { mcp_servers: Object.fromEntries(Object.keys(parsed.data.config.mcp_servers).map((name) => [name, { enabled: false }])) };
}

export type CodexAppServerProviderOptions = {
  codexBin?: string;
  model?: string;
  serviceTier?: CodexServiceTier;
  webSearch?: boolean;
  timeoutMs?: number;
  clientFactory?: CodexClientFactory;
};

export type CodexAppServerClient = {
  initialize(experimentalApi?: boolean): Promise<void>;
  request<T = unknown>(method: string, params: unknown): Promise<T>;
  runTurn(threadId: string, prompt: string, tools?: AiTool[], options?: CodexTurnOptions): Promise<string>;
  isClosed(): boolean;
  close(): void;
};

export type CodexTurnOptions = {
  toolWaitMs?: number;
};

export type CodexClientFactory = (
  codexBin: string,
  timeoutMs: number,
) => Promise<CodexAppServerClient>;

export class CodexAppServerProvider implements AiProvider {
  private readonly codexBin: string;
  private readonly model: string;
  private readonly serviceTier: CodexServiceTier;
  private readonly webSearch: boolean;
  private readonly timeoutMs: number;
  private readonly newsLookupBudgetMs: number;
  private readonly clientFactory: CodexClientFactory;
  private client: CodexAppServerClient | null = null;
  private clientPromise: Promise<CodexAppServerClient> | null = null;
  private readonly threadIds = new Map<string, string>();
  private readonly queue = new AiOperationQueue();
  private readonly recentTimings = timingHistory();

  timingDiagnostics(): AiTiming[] { return this.recentTimings.list(); }
  private closed = false;
  private readonly newsClients = new Set<CodexAppServerClient>();
  private readonly cancelNewsLookups = new Set<() => void>();
  private readonly recentNewsLookups = newsHistory();
  private availability: "available" | "unavailable" | undefined;
  private availabilityDetail: string | undefined;

  constructor(options: CodexAppServerProviderOptions = {}) {
    this.codexBin = options.codexBin ?? process.env.CODEX_BIN ?? "codex";
    this.model = options.model ?? process.env.SLEEPER_AI_CODEX_MODEL ?? DEFAULT_CODEX_MODEL;
    this.serviceTier = options.serviceTier ?? "fast";
    this.webSearch = options.webSearch ?? true;
    this.timeoutMs = options.timeoutMs ?? Number(process.env.SLEEPER_AI_CODEX_TIMEOUT_MS ?? 60000);
    this.newsLookupBudgetMs = newsLookupBudgetMs(this.timeoutMs);
    this.clientFactory = options.clientFactory ?? CodexJsonRpcClient.start;
  }

  status(): AiProviderStatus {
    return {
      id: "codex-app-server",
      label: "Codex",
      configured: true,
      ...(this.availability ? { availability: this.availability } : {}),
      experimental: true,
      detail: this.availabilityDetail
        ?? `Codex will use model ${this.model}${this.serviceTier === "fast" ? " in Fast mode" : ""}. Codex must be installed and signed in on this computer.`,
    };
  }

  newsDiagnostics(): NewsLookupDiagnostic[] {
    return this.recentNewsLookups.list();
  }

  async checkStatus(): Promise<AiProviderStatus> {
    return this.queue.enqueue(async () => {
      try {
        await this.getClient();
        this.markAvailable();
      } catch (error) {
        this.markUnavailable(error, "startup");
      }
      return this.status();
    }, false);
  }

  async strategizeDraft(context: DraftStrategyContext, tools: AiTool[] = [], options: AiRequestOptions = {}): Promise<AiDraftStrategy> {
    const result = await this.runPrompt(
      draftThreadScope(context),
      () => buildDraftStrategyPrompt(context),
      tools,
      context.playerEvidence,
      context.task, options,
    );
    return {
      provider: this.status(),
      decision: { ...parseAiDraftDecision(result.text), newsSources: result.sources },
    };
  }

  async answerDraftQuestion(context: DraftQuestionContext, tools: AiTool[] = [], options: AiRequestOptions = {}): Promise<AiAnswer> {
    const result = await this.runPrompt(
      draftThreadScope(context),
      (reusedThread) => buildDraftManagerPrompt(
        reusedThread || !this.webSearch ? { ...context, conversationHistory: [] } : context,
      ),
      tools,
      context.playerEvidence,
      context.task, options,
    );
    const parsed = parseDraftQuestionAnswer(result.text);
    return {
      provider: this.status(),
      answer: appendNewsSources(parsed.answer || "Codex completed without returning visible text.", result.sources),
      ...(parsed.strategyProposal ? { strategyProposal: parsed.strategyProposal } : {}),
    };
  }

  async answerTeamQuestion(context: TeamAiContext, options: AiRequestOptions = {}): Promise<AiAnswer> {
    const result = await this.runPrompt(
      teamThreadScope(context),
      (reusedThread) => buildTeamManagerPrompt(
        reusedThread || !this.webSearch ? { ...context, conversationHistory: [] } : context,
      ),
      createTeamTools(context),
      teamNewsPlayers(context),
      context.task, options,
    );
    return {
      provider: this.status(),
      answer: appendNewsSources(result.text || "Codex completed without returning visible text.", result.sources),
    };
  }

  close(): void {
    this.closed = true;
    this.queue.close();
    this.closeNewsClients();
    this.client?.close();
    if (!this.client) {
      void this.clientPromise?.then((client) => client.close()).catch(() => undefined);
    }
    this.client = null;
    this.clientPromise = null;
    this.threadIds.clear();
  }

  private runPrompt(
    scope: string,
    buildPrompt: (reusedThread: boolean) => string,
    tools: AiTool[] = [],
    players: NewsPlayer[] = [],
    kind: AiTiming["kind"] = "draft_question",
    options: AiRequestOptions = {},
  ) {
    const queuedAt = performance.now();
    if (this.queue.busy) options.onPhase?.("queued");
    return this.queue.enqueue(async () => {
      options.onPhase?.("thinking");
      if (options.isCurrent && !await options.isCurrent()) throw new AiRequestSupersededError();
      const timing: AiTiming = { kind, queueMs: performance.now() - queuedAt, modelMs: 0, toolMs: 0, newsMs: 0 };
      const startedAt = performance.now();
      if (this.closed) {
        throw new Error("Codex app-server provider is closed.");
      }

      let client: CodexAppServerClient;
      try {
        client = await this.getClient();
        this.markAvailable();
      } catch (error) {
        throw this.markUnavailable(error, "startup");
      }
      if (this.closed) throw new AiRequestSupersededError();
      let threadId = this.threadIds.get(scope) ?? null;
      const reusedThread = Boolean(threadId);
      let active = true;
      const news = createPlayerNewsTool(players, (prompt) => this.lookupNews(prompt, () => active), (diagnostic) => this.recentNewsLookups.push(diagnostic));
      const skipNews = kind === "draft_strategy" && options.automatic === true;
      const turnTools = instrumentTurnTools(this.webSearch ? [...tools, news.tool] : tools, { skipNews, timing, onPhase: options.onPhase });
      try {
        if (!threadId) {
          const mcpIsolation = await getMcpIsolationConfig(client);
          const thread = await client.request<{ thread?: { id?: string } }>("thread/start", {
            model: this.model,
            serviceTier: this.serviceTier,
            ephemeral: true,
            approvalPolicy: "never",
            sandbox: "read-only",
            cwd: process.cwd(),
            config: { ...disabledCodexToolFeatures, ...mcpIsolation, web_search: "disabled" },
            serviceName: "sleeper_draft_assistant",
            baseInstructions: mainBaseInstructions(this.webSearch),
            dynamicTools: toDynamicToolDefinitions(turnTools),
          });
          threadId = thread.thread?.id ?? null;
          if (!threadId) {
            throw new Error("Codex app-server did not return a thread id.");
          }
          this.threadIds.set(scope, threadId);
        }

        const text = await client.runTurn(threadId, turnPrompt(buildPrompt(reusedThread), { skipNews, webSearch: this.webSearch }), turnTools, {
          toolWaitMs: this.webSearch && !skipNews ? PLAYER_NEWS_LOOKUP_LIMIT * this.newsLookupBudgetMs : 0,
        });
        return { text, sources: news.sources };
      } catch (error) {
        client.close();
        this.client = null;
        this.clientPromise = null;
        this.threadIds.clear();
        throw this.markUnavailable(error);
      } finally {
        active = false;
        this.closeNewsClients();
        timing.modelMs = Math.max(0, performance.now() - startedAt - timing.toolMs);
        if (!this.closed) this.recentTimings.push(timing);
      }
    }, kind !== "draft_strategy" || !options.automatic, kind === "draft_strategy" ? scope : undefined);
  }

  private closeNewsClients() {
    for (const cancel of this.cancelNewsLookups) cancel();
    this.cancelNewsLookups.clear();
    for (const client of this.newsClients) client.close();
    this.newsClients.clear();
  }

  private async lookupNews(prompt: string, isActive: () => boolean): Promise<string> {
    if (!this.webSearch || this.closed || !isActive()) throw new NewsLookupError("cancelled");
    const budget = this.newsLookupBudgetMs;
    const deadline = Date.now() + budget;
    let closeClient: () => void = () => undefined;
    let timedOut = false;
    let cancel: () => void = () => undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const interrupted = new Promise<never>((_resolve, reject) => {
      cancel = () => reject(new NewsLookupError("cancelled"));
      this.cancelNewsLookups.add(cancel);
      timeout = setTimeout(() => {
        timedOut = true;
        reject(new NewsLookupError("timeout"));
      }, budget);
    });
    const checkActive = () => {
      if (this.closed || !isActive()) throw new NewsLookupError("cancelled");
      if (timedOut || Date.now() >= deadline) throw new NewsLookupError("timeout");
    };
    const research = (async () => {
      const created = await this.clientFactory(this.codexBin, budget);
      closeClient = () => { created.close(); this.newsClients.delete(created); };
      try { checkActive(); } catch (error) { closeClient(); throw error; }
      this.newsClients.add(created);
      await created.initialize(true);
      checkActive();
      const mcpIsolation = await getMcpIsolationConfig(created);
      checkActive();
      const thread = await created.request<{ thread: { id: string } }>("thread/start", {
        model: this.model, serviceTier: this.serviceTier, ephemeral: true,
        approvalPolicy: "never", sandbox: "read-only",
        cwd: process.cwd(),
        config: { ...disabledResearchToolFeatures, ...mcpIsolation, web_search: "live", "tools.web_search.allowed_domains": newsDomains },
        baseInstructions: RESEARCH_BASE_INSTRUCTIONS,
      });
      checkActive();
      const result = await created.runTurn(thread.thread.id, prompt);
      checkActive();
      return result;
    })();
    try {
      return await Promise.race([research, interrupted]);
    } catch (error) {
      if (this.closed || !isActive()) throw new NewsLookupError("cancelled");
      if (timedOut || Date.now() >= deadline) throw new NewsLookupError("timeout");
      throw error;
    } finally {
      clearTimeout(timeout);
      this.cancelNewsLookups.delete(cancel);
      closeClient();
    }
  }

  private async getClient(): Promise<CodexAppServerClient> {
    if (this.client && !this.client.isClosed()) {
      return this.client;
    }

    this.threadIds.clear();
    this.clientPromise = this.clientFactory(this.codexBin, this.timeoutMs);
    try {
      const client = await this.clientPromise;
      await client.initialize(true);
      this.client = client;
      return client;
    } catch (error) {
      void this.clientPromise.then((client) => client.close()).catch(() => undefined);
      this.clientPromise = null;
      throw error;
    }
  }

  private markAvailable(): void {
    this.availability = "available";
    this.availabilityDetail = `Using model ${this.model}${this.serviceTier === "fast" ? " in Fast mode" : ""}.`;
  }

  private markUnavailable(error: unknown, phase: "startup" | "request" = "request") {
    const providerError = toAiProviderUnavailableError(error, phase);
    this.availability = "unavailable";
    this.availabilityDetail = providerError.publicMessage;
    return providerError;
  }
}

class CodexJsonRpcClient {
  private nextId = 1;
  private initialized = false;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly deltas: string[] = [];
  private tools = new Map<string, AiTool>();
  private turnComplete: ((value: string) => void) | null = null;
  private turnFailed: ((error: Error) => void) | null = null;
  private turnClock: { pause(): void; resume(): void } | null = null;
  private toolCallCount = 0;
  private closed = false;

  private constructor(
    private readonly proc: ChildProcessWithoutNullStreams,
    private readonly timeoutMs: number,
  ) {}

  static async start(codexBin: string, timeoutMs: number): Promise<CodexAppServerClient> {
    const launch = resolveCodexLaunch(codexBin);
    const proc = spawn(launch.command, [...launch.args, "app-server"], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    return attachCodexAppServerProcess(proc, timeoutMs);
  }

  static attachProcess(proc: ChildProcessWithoutNullStreams, timeoutMs: number): CodexAppServerClient {
    const client = new CodexJsonRpcClient(proc, timeoutMs);
    client.attach();
    return client;
  }

  async initialize(experimentalApi = false) {
    if (this.initialized) {
      return;
    }

    await this.request("initialize", {
      clientInfo: {
        name: "sleeper_draft_assistant",
        title: "Sleeper Draft Assistant",
        version: "0.1.0-alpha.7",
      },
      ...(experimentalApi ? { capabilities: { experimentalApi: true } } : {}),
    });
    this.notify("initialized", {});
    this.initialized = true;
  }

  async request<T = unknown>(method: string, params: unknown, timeoutMs = this.timeoutMs): Promise<T> {
    const id = this.nextId++;
    const response = await this.sendRequest(id, method, params, timeoutMs);
    if (response.error) {
      throw new Error(response.error.message ?? `Codex app-server request ${method} failed.`);
    }
    return response.result as T;
  }

  async runTurn(threadId: string, prompt: string, tools: AiTool[] = [], options: CodexTurnOptions = {}): Promise<string> {
    this.deltas.length = 0;
    this.toolCallCount = 0;
    this.tools = new Map(tools.map((tool) => [tool.definition.name, tool]));
    const completion = new Promise<string>((resolve, reject) => {
      let remaining = this.timeoutMs;
      let resumedAt = performance.now();
      let waiting = 0;
      let settled = false;
      const expire = () => this.turnFailed?.(new Error(`Codex app-server timed out after ${this.timeoutMs}ms.`));
      let activeTimer = setTimeout(expire, remaining);
      const wallTimer = setTimeout(expire, this.timeoutMs + (options.toolWaitMs ?? 0));
      const settle = () => {
        settled = true;
        clearTimeout(activeTimer);
        clearTimeout(wallTimer);
        this.turnComplete = null;
        this.turnFailed = null;
        this.turnClock = null;
      };
      this.turnComplete = (text) => { settle(); resolve(text); };
      this.turnFailed = (error) => { settle(); reject(error); };
      this.turnClock = {
        pause: () => {
          if (settled || waiting++ > 0) return;
          clearTimeout(activeTimer);
          remaining -= performance.now() - resumedAt;
        },
        resume: () => {
          if (settled || --waiting > 0) return;
          resumedAt = performance.now();
          activeTimer = setTimeout(expire, Math.max(1, remaining));
        },
      };
    });
    const clock = this.turnClock;
    void this.request("turn/start", {
      threadId,
      input: [{ type: "text", text: prompt }],
    }, this.timeoutMs + (options.toolWaitMs ?? 0)).catch((error: unknown) => {
      if (clock === this.turnClock) this.turnFailed?.(error instanceof Error ? error : new Error(String(error)));
    });
    return await completion;
  }

  notify(method: string, params: unknown) {
    this.write({ method, params });
  }

  close() {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.turnFailed?.(new Error("Codex app-server closed."));
    for (const pending of this.pending.values()) {
      pending.reject(new Error("Codex app-server closed."));
    }
    this.pending.clear();
    this.proc.kill();
  }

  isClosed(): boolean {
    return this.closed;
  }

  private sendRequest(id: number, method: string, params: unknown, timeoutMs: number): Promise<JsonRpcMessage> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex app-server request ${method} timed out after ${timeoutMs}ms.`));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: (message) => {
          clearTimeout(timeout);
          resolve(message);
        },
        reject: (error) => {
          clearTimeout(timeout);
          reject(error);
        },
      });
      this.write({ id, method, params });
    });
  }

  private write(message: unknown) {
    if (this.closed || this.proc.stdin.destroyed) return;
    this.proc.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private attach() {
    const lines = readline.createInterface({ input: this.proc.stdout });
    lines.on("line", (line) => void this.handleLine(line));
    this.proc.stderr.resume();

    this.proc.once("error", (error) => this.rejectAll(error instanceof Error ? error : new Error(String(error))));
    this.proc.once("exit", (code, signal) => {
      this.closed = true;
      this.rejectAll(new Error(`Codex app-server exited (${signal ?? code ?? "unknown"}).`));
    });
  }

  private async handleLine(line: string) {
    if (!line.trim()) {
      return;
    }

    let message: JsonRpcMessage;
    try {
      message = JSON.parse(line) as JsonRpcMessage;
    } catch {
      return;
    }

    if ((typeof message.id === "number" || typeof message.id === "string") && message.method === "item/tool/call") {
      await this.handleDynamicToolCall(message.id, message.params);
      return;
    }

    if (typeof message.id === "number") {
      const pending = this.pending.get(message.id);
      if (pending) {
        this.pending.delete(message.id);
        pending.resolve(message);
      }
      return;
    }

    if (message.method === "item/agentMessage/delta") {
      const delta = getNestedString(message.params, ["delta"]) ?? getNestedString(message.params, ["text"]);
      if (delta) {
        this.deltas.push(delta);
      }
      return;
    }

    if (message.method === "turn/completed") {
      const status = getNestedString(message.params, ["turn", "status"]);
      if (status === "failed" || status === "interrupted") {
        this.turnFailed?.(new Error(
          getNestedString(message.params, ["turn", "error", "message"]) ?? "Codex turn failed.",
        ));
        return;
      }
      this.turnComplete?.(this.deltas.join("").trim());
      return;
    }

    if (message.method === "turn/failed") {
      this.turnFailed?.(new Error(getNestedString(message.params, ["error", "message"]) ?? "Codex turn failed."));
    }
  }

  private async handleDynamicToolCall(id: number | string, params: unknown) {
    const clock = this.turnClock;
    if (!clock) return;
    this.toolCallCount += 1;
    if (this.toolCallCount > 6) {
      this.write({
        id,
        result: dynamicToolError("Draft tool-call limit reached. Finish the recommendation using existing evidence."),
      });
      return;
    }

    clock.pause();
    try {
      const result = await executeDynamicToolCall(
        this.tools,
        getNestedString(params, ["tool"]),
        getNestedValue(params, ["arguments"]),
      );
      if (clock === this.turnClock) this.write({ id, result });
    } finally {
      clock.resume();
    }
  }

  private rejectAll(error: Error) {
    this.closed = true;
    for (const pending of this.pending.values()) {
      pending.reject(error);
    }
    this.pending.clear();
    this.turnFailed?.(error);
  }
}

export function attachCodexAppServerProcess(
  proc: ChildProcessWithoutNullStreams,
  timeoutMs: number,
): CodexAppServerClient {
  return CodexJsonRpcClient.attachProcess(proc, timeoutMs);
}

export function toDynamicToolDefinitions(tools: AiTool[]): AiToolDefinition[] {
  return tools.map((tool) => tool.definition);
}

export async function executeDynamicToolCall(
  tools: Map<string, AiTool>,
  toolName: string | null,
  argumentsValue: unknown,
) {
  const tool = toolName ? tools.get(toolName) : null;
  if (!tool) {
    return dynamicToolError("Unknown or unavailable draft tool.");
  }
  try {
    const result = await tool.execute(argumentsValue);
    return {
      success: true,
      contentItems: [{ type: "inputText" as const, text: JSON.stringify(result) }],
    };
  } catch {
    return dynamicToolError("The draft tool rejected those arguments.");
  }
}

function dynamicToolError(message: string) {
  return {
    success: false,
    contentItems: [{ type: "inputText", text: JSON.stringify({ error: message }) }],
  };
}

export type CodexLaunch = {
  command: string;
  args: string[];
};

export function resolveCodexLaunch(
  codexBin: string,
  platform = process.platform,
  findWindowsLaunch: () => CodexLaunch = findCodexLaunchOnWindows,
): CodexLaunch {
  if (platform !== "win32" || path.extname(codexBin).toLowerCase() === ".exe") {
    return { command: codexBin, args: [] };
  }

  const normalized = codexBin.trim().toLowerCase();
  if (normalized === "codex" || normalized === "codex.cmd") {
    return findWindowsLaunch();
  }

  if (normalized.endsWith(".cmd")) {
    return resolveNpmCodexLauncher(codexBin);
  }

  return { command: codexBin, args: [] };
}

export type WindowsCodexLookup = {
  findCommand: (command: string) => string | null;
  fileExists: (filePath: string) => boolean;
  appData: string | undefined;
};

export function findCodexLaunchOnWindows(
  lookup: WindowsCodexLookup = {
    findCommand: findFirstWindowsCommand,
    fileExists: existsSync,
    appData: process.env.APPDATA,
  },
): CodexLaunch {
  // The app inherits Explorer's PATH, which can lack npm's per-user directory
  // even when a terminal finds codex.cmd, so also check npm's default prefix.
  const cmdLauncher = lookup.findCommand("codex.cmd") ?? findDefaultNpmCodexLauncher(lookup);
  if (cmdLauncher) {
    return resolveNpmCodexLauncher(cmdLauncher, lookup);
  }

  const executable = lookup.findCommand("codex.exe");
  if (executable) {
    return { command: executable, args: [] };
  }
  throw new Error("Windows could not locate the Codex CLI. Configure its full path in Settings.");
}

function findDefaultNpmCodexLauncher(lookup: WindowsCodexLookup): string | null {
  if (!lookup.appData) {
    return null;
  }
  const npmDirectory = path.win32.join(lookup.appData, "npm");
  const launcher = path.win32.join(npmDirectory, "codex.cmd");
  const codexScript = path.win32.join(npmDirectory, "node_modules", "@openai", "codex", "bin", "codex.js");
  return lookup.fileExists(launcher) && lookup.fileExists(codexScript) ? launcher : null;
}

function resolveNpmCodexLauncher(
  cmdLauncher: string,
  lookup: Pick<WindowsCodexLookup, "findCommand" | "fileExists"> = {
    findCommand: findFirstWindowsCommand,
    fileExists: existsSync,
  },
): CodexLaunch {
  const codexScript = path.win32.join(path.win32.dirname(cmdLauncher), "node_modules", "@openai", "codex", "bin", "codex.js");
  if (!lookup.fileExists(codexScript)) {
    throw new Error("The configured codex.cmd is not an npm Codex launcher. Configure codex.exe instead.");
  }
  const nodeExecutable = lookup.findCommand("node.exe");
  if (!nodeExecutable) {
    throw new Error("Windows could not locate node.exe required by the npm Codex launcher.");
  }
  return {
    command: nodeExecutable,
    args: [codexScript],
  };
}

function findFirstWindowsCommand(command: string): string | null {
  try {
    const output = execFileSync("where.exe", [command], {
      encoding: "utf8",
      windowsHide: true,
    });
    return output
      .split(/\r?\n/)
      .map((entry) => entry.trim())
      .find(Boolean) ?? null;
  } catch {
    return null;
  }
}

function getNestedString(value: unknown, path: string[]): string | null {
  let current: unknown = value;
  for (const key of path) {
    if (!current || typeof current !== "object" || !(key in current)) {
      return null;
    }
    current = (current as Record<string, unknown>)[key];
  }
  return typeof current === "string" ? current : null;
}

function getNestedValue(value: unknown, path: string[]): unknown {
  let current = value;
  for (const key of path) {
    if (!current || typeof current !== "object" || !(key in current)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}
