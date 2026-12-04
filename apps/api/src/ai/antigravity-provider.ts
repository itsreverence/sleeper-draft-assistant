import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import readline from "node:readline";

import { DEFAULT_ANTIGRAVITY_MODEL, type NewsSource } from "@sleeper-draft-assistant/shared";

import { LocalMcpToolServer, MCP_SERVER_NAME } from "./local-mcp-server";
import { appendNewsSources, createPlayerNewsTool, NewsLookupError, PLAYER_NEWS_LOOKUP_LIMIT, type NewsPlayer } from "./player-news";
import { buildDraftManagerPrompt, buildDraftStrategyPrompt, buildTeamManagerPrompt } from "./prompt";
import { antigravityIsolationFailure, localCliFailure, toAiProviderUnavailableError } from "./provider-errors";
import { AiOperationQueue, DRAFT_DECISION_JSON_SCHEMA, draftThreadScope, findFirstWindowsCommand, instrumentTurnTools, mainBaseInstructions, newsHistory, newsLookupBudgetMs, parseAiDraftDecision, parseDraftQuestionAnswer, RESEARCH_BASE_INSTRUCTIONS, teamNewsPlayers, teamThreadScope, timingHistory, turnPrompt, TurnDeadline, validateAiDraftDecision } from "./provider-runtime";
import { createTeamTools } from "./team-tools";
import { AiRequestSupersededError, type AiAnswer, type AiDraftStrategy, type AiProvider, type AiProviderStatus, type AiRequestOptions, type AiTiming, type AiTool, type DraftQuestionContext, type DraftStrategyContext, type NewsLookupDiagnostic, type TeamAiContext } from "./types";

// Verified against agy 1.5.22. An agent's `tools` list replaces the built-in
// toolset, and the init event lists every built-in tool regardless, so the app
// checks each tool step instead. App tools run as call_mcp_tool steps, and the
// structured-output `finish` call is a step type of its own.
export type AntigravityRunPolicy = {
  agent: string;
  description: string;
  agentTools: readonly string[];
  stepTools: readonly string[];
  appTools: boolean;
};
const ASSISTANT = { agent: "sleeper-assistant", description: "Read-only Sleeper fantasy football assistant" } as const;
export const ANTIGRAVITY_RUN_POLICIES = {
  conversation: { ...ASSISTANT, agentTools: [], stepTools: ["call_mcp_tool"], appTools: true },
  strategy: { ...ASSISTANT, agentTools: ["finish"], stepTools: ["call_mcp_tool"], appTools: true },
  research: { agent: "sleeper-research", description: "Public NFL news research", agentTools: ["search_web"], stepTools: ["search_web"], appTools: false },
} as const satisfies Record<string, AntigravityRunPolicy>;

const BUILTIN_DENIES = ["command(*)", "read_file(*)", "write_file(*)", "read_url(*)", "execute_url(*)", "download_url(*)"];

export function antigravitySettings(policy: AntigravityRunPolicy, userMcpServers: readonly string[]) {
  return {
    disableSlashCommands: true,
    allowNonWorkspaceAccess: false,
    permissions: policy.appTools
      ? {
        deny: [...BUILTIN_DENIES, ...userMcpServers.filter((name) => name !== MCP_SERVER_NAME).map((name) => `mcp(${name}/*)`)],
        allow: [`mcp(${MCP_SERVER_NAME}/*)`],
      }
      : { deny: [...BUILTIN_DENIES, "mcp(*)"], allow: [] },
  };
}

export function antigravityAgentFile(policy: AntigravityRunPolicy, instructions: string): string {
  return [
    "---",
    `name: ${policy.agent}`,
    `description: ${policy.description}`,
    `tools: [${policy.agentTools.join(", ")}]`,
    "mainAgent: true",
    "subagent: false",
    "commandExecutionPolicy: off",
    "---",
    instructions,
    "",
  ].join("\n");
}

// agy lazy-loads MCP tool schemas from disk, and the isolated agent denies
// read_file(*). Inline the session's app tool schemas so the model never has to
// guess argument shapes when calling sleeper_fantasy tools.
export function antigravityToolInstructions(tools: readonly AiTool[]): string {
  if (!tools.length) return "";
  return [
    `Available MCP tools on server "${MCP_SERVER_NAME}" (call via call_mcp_tool with ServerName="${MCP_SERVER_NAME}"):`,
    ...tools.map((tool) => `- ${tool.definition.name}: ${tool.definition.description}\n  Arguments JSON schema: ${JSON.stringify(tool.definition.inputSchema)}`),
  ].join("\n");
}

// Prompts travel over stdin, which keeps league data out of process listings
// and avoids command-line length limits.
export function antigravityRunArgs(run: { model: string; agent: string; settingsPath: string; jsonSchema?: string }): string[] {
  return [
    "--input-format", "stream-json", "--output-format", "stream-json",
    "--model", run.model, "--agent", run.agent,
    "--disable-slash-commands", "--settings", run.settingsPath,
    ...(run.jsonSchema ? ["--json-schema", run.jsonSchema] : []),
  ];
}

export function inspectAntigravityStep(step: unknown, policy: AntigravityRunPolicy): boolean {
  const record = asRecord(step);
  if (record?.step_type !== "tool") return true;
  const toolName = record.tool_name;
  if (typeof toolName !== "string" || !policy.stepTools.includes(toolName)) return false;
  return toolName !== "call_mcp_tool" || asRecord(asRecord(record.tool_info)?.parameters)?.ServerName === MCP_SERVER_NAME;
}

export function defaultUserMcpConfigPath(): string {
  return path.join(homedir(), ".gemini", "config", "mcp_config.json");
}

// agy loads user MCP servers into every workspace. Their names become deny
// rules, so a config the app cannot read fails closed.
export function readUserMcpServerNames(configPath: string): string[] {
  let text: string;
  try {
    text = readFileSync(configPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw antigravityIsolationFailure(error);
  }
  const json = stripJsonComments(text);
  if (!json.trim()) return [];
  try {
    const config = asRecord(JSON.parse(json));
    const servers = config && asRecord(config.mcpServers ?? {});
    if (!servers) throw new Error("mcp_config.json does not map server names to servers.");
    return Object.keys(servers);
  } catch (error) {
    throw antigravityIsolationFailure(error);
  }
}

// agy accepts comments, trailing commas, and a byte-order mark in mcp_config.json.
function stripJsonComments(text: string): string {
  let out = "";
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (i < text.length) {
    const next = skipJsonTrivia(text, i);
    if (next > i) {
      out += " ";
      i = next;
    } else if (text[i] === '"') {
      let end = i + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
      out += text.slice(i, end + 1);
      i = end + 1;
    } else {
      const closer = text[i] === "," ? text[skipJsonTrivia(text, i + 1)] : undefined;
      if (closer !== "}" && closer !== "]") out += text[i];
      i++;
    }
  }
  return out;
}

function skipJsonTrivia(text: string, start: number): number {
  let i = start;
  while (i < text.length) {
    if (/\s/.test(text[i]!)) {
      i++;
    } else if (text.startsWith("//", i) || text.startsWith("/*", i)) {
      const close = text.startsWith("//", i) ? "\n" : "*/";
      const end = text.indexOf(close, i + 2);
      i = end < 0 ? text.length : end + close.length;
    } else {
      break;
    }
  }
  return i;
}

export type AntigravitySpawn = (args: string[], cwd: string) => ChildProcessWithoutNullStreams;
type AntigravityTurnResult = { text: string; structuredOutput?: unknown };

// Failures before the process's init event are startup failures.
class AntigravityTurnError extends Error {
  constructor(readonly phase: "startup" | "request", cause: Error) {
    super(cause.message, { cause });
  }
}

type PendingTurn = { resolve(result: AntigravityTurnResult): void; reject(error: Error): void };

const CONVERSATION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// One agy process speaking stream-json. The process opens with one init event
// naming the app's agent, and every tool step must match the run's policy, or
// the process dies.
export class AntigravityStreamProcess {
  readonly exited: Promise<void>;
  private readonly conversationIds = new Set<string>();
  private pending: PendingTurn | null = null;
  private failure: Error | null = null;
  private initVerified = false;
  private stderrTail = "";

  constructor(private readonly proc: ChildProcessWithoutNullStreams, private readonly policy: AntigravityRunPolicy) {
    readline.createInterface({ input: proc.stdout }).on("line", (line) => this.handleLine(line));
    // Signed-out agy prints this and then waits on stdin instead of exiting.
    proc.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      this.stderrTail = `${this.stderrTail}${chunk}`.slice(-512);
      if (this.stderrTail.toLowerCase().includes("authentication required")) this.fail(localCliFailure("antigravity", "auth_required"));
    });
    proc.stdin.on("error", () => undefined);
    proc.once("error", (error) => this.fail(error));
    // "close" follows the last stdout line, so a result written just before exit still lands.
    this.exited = new Promise((resolve) => proc.once("close", (code, signal) => {
      this.fail(new Error(`Antigravity exited (${signal ?? code ?? "unknown"}).`));
      resolve();
    }));
  }

  isClosed(): boolean { return this.failure !== null; }

  takeConversationIds(): string[] {
    const ids = [...this.conversationIds];
    this.conversationIds.clear();
    return ids;
  }

  send(prompt: string, endInput = false): Promise<AntigravityTurnResult> {
    if (this.failure) return Promise.reject(new AntigravityTurnError("startup", this.failure));
    if (this.pending) return Promise.reject(new Error("Antigravity is already running a turn."));
    return new Promise((resolve, reject) => {
      this.pending = { resolve, reject };
      this.proc.stdin.write(`${JSON.stringify({ event: "user", message: { content: prompt } })}\n`);
      if (endInput) this.proc.stdin.end();
    });
  }

  fail(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    const turn = this.pending;
    this.pending = null;
    turn?.reject(new AntigravityTurnError(this.initVerified ? "request" : "startup", error));
    this.proc.kill();
  }

  close(): void { this.fail(new Error("Antigravity closed.")); }

  private handleLine(line: string) {
    let event: Record<string, unknown> | undefined;
    try { event = asRecord(JSON.parse(line)); } catch { return; }
    if (!event) return;
    if (typeof event.conversation_id === "string" && CONVERSATION_UUID.test(event.conversation_id)) {
      this.conversationIds.add(event.conversation_id);
    }

    if (event.event === "init") {
      if (asRecord(event.init)?.agent !== this.policy.agent) return this.fail(antigravityIsolationFailure());
      this.initVerified = true;
      return;
    }
    if (event.event !== "step_update" && event.event !== "result") return;
    if (!this.initVerified) return this.fail(antigravityIsolationFailure());
    if (event.event === "step_update") {
      if (!inspectAntigravityStep(event.step_update, this.policy)) this.fail(antigravityIsolationFailure());
      return;
    }

    const turn = this.pending;
    if (!turn) return;
    this.pending = null;
    const result = asRecord(event.result) ?? {};
    if (result.status !== "SUCCESS") {
      const message = typeof result.error === "string" ? result.error : `Antigravity turn failed (${String(result.status)}).`;
      turn.reject(new AntigravityTurnError("request", new Error(message)));
      return;
    }
    turn.resolve({
      text: typeof result.response === "string" ? result.response.trim() : "",
      ...(result.structured_output === undefined ? {} : { structuredOutput: result.structured_output }),
    });
  }
}

export type AntigravityWorkspace = { cwd: string; settingsPath: string; remove(): void };

// Each run gets a private directory: the agent definition and, for app tools,
// the MCP config live in its workspace, and the settings file sits beside it.
export function createAntigravityWorkspace(
  policy: AntigravityRunPolicy,
  instructions: string,
  userMcpServers: readonly string[],
  writeMcpConfig?: (filePath: string) => void,
): AntigravityWorkspace {
  const root = mkdtempSync(path.join(tmpdir(), "sda-agy-"));
  const remove = () => {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // A temp directory a lingering process still holds is left for the OS.
    }
  };
  try {
    const cwd = path.join(root, "workspace");
    const agents = path.join(cwd, ".agents", "agents");
    mkdirSync(agents, { recursive: true, mode: 0o700 });
    writeFileSync(path.join(agents, `${policy.agent}.md`), antigravityAgentFile(policy, instructions), { mode: 0o600, flag: "wx" });
    writeMcpConfig?.(path.join(cwd, ".agents", "mcp_config.json"));
    const settingsPath = path.join(root, "settings.json");
    writeFileSync(settingsPath, JSON.stringify(antigravitySettings(policy, userMcpServers)), { mode: 0o600, flag: "wx" });
    return { cwd, settingsPath, remove };
  } catch (error) {
    remove();
    throw error;
  }
}

type AntigravitySession = { process: AntigravityStreamProcess; tools: LocalMcpToolServer; workspace: AntigravityWorkspace; toolNames: string };

// Keep the most recent draft and team conversations, like Claude Code, and let
// older scopes resend renderer history.
export const MAX_ANTIGRAVITY_CONVERSATIONS = 2;
type ProviderTurn = { tools: AiTool[]; skipNews: boolean; toolWaitMs: number };

export type AntigravityProviderOptions = {
  antigravityBin?: string;
  model?: string;
  webSearch?: boolean;
  timeoutMs?: number;
  spawnAntigravity?: AntigravitySpawn;
  userMcpConfigPath?: string;
};

export class AntigravityProvider implements AiProvider {
  private readonly model: string;
  private readonly webSearch: boolean;
  private readonly timeoutMs: number;
  private readonly newsLookupBudgetMs: number;
  private readonly spawnAntigravity: AntigravitySpawn;
  private readonly userMcpConfigPath: string;
  private readonly queue = new AiOperationQueue();
  private readonly sessions = new Map<string, AntigravitySession>();
  private readonly oneShotSessions = new Set<AntigravitySession>();
  private readonly cancelNewsLookups = new Set<() => void>();
  private readonly pendingCleanups = new Set<Promise<void>>();
  private readonly recentTimings = timingHistory();
  private readonly recentNewsLookups = newsHistory();
  private closed = false;
  private availability: "available" | "unavailable" | undefined;
  private availabilityDetail: string | undefined;

  constructor(options: AntigravityProviderOptions = {}) {
    this.model = options.model ?? DEFAULT_ANTIGRAVITY_MODEL;
    this.webSearch = options.webSearch ?? true;
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.newsLookupBudgetMs = newsLookupBudgetMs(this.timeoutMs);
    this.spawnAntigravity = options.spawnAntigravity ?? defaultAntigravitySpawn(options.antigravityBin ?? "agy");
    this.userMcpConfigPath = options.userMcpConfigPath ?? defaultUserMcpConfigPath();
  }

  status(): AiProviderStatus {
    return {
      id: "antigravity",
      label: "Antigravity",
      configured: true,
      ...(this.availability ? { availability: this.availability } : {}),
      experimental: true,
      detail: this.availabilityDetail
        ?? `Antigravity will use model ${this.model}. The agy CLI must be installed and signed in on this computer.`,
    };
  }

  timingDiagnostics(): AiTiming[] { return this.recentTimings.list(); }

  newsDiagnostics(): NewsLookupDiagnostic[] { return this.recentNewsLookups.list(); }

  async checkStatus(): Promise<AiProviderStatus> {
    try {
      const models = await this.readModels();
      if (!models.includes(this.model)) throw localCliFailure("antigravity", "model_unavailable");
      this.markAvailable();
    } catch (error) {
      this.markUnavailable(error, "startup");
    }
    return this.status();
  }

  async strategizeDraft(context: DraftStrategyContext, tools: AiTool[] = [], options: AiRequestOptions = {}): Promise<AiDraftStrategy> {
    const result = await this.schedule("draft_strategy", draftThreadScope(context), context.playerEvidence, tools, options, async (turn) => {
      const session = await this.openSession(ANTIGRAVITY_RUN_POLICIES.strategy, turn.tools, DRAFT_DECISION_JSON_SCHEMA);
      this.oneShotSessions.add(session);
      try {
        return await this.sendTurn(session, turnPrompt(buildDraftStrategyPrompt(context), { skipNews: turn.skipNews, webSearch: this.webSearch }), turn, true);
      } finally {
        this.oneShotSessions.delete(session);
        this.closeSession(session);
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
      answer: appendNewsSources(parsed.answer || "Antigravity completed without returning visible text.", result.sources),
      ...(parsed.strategyProposal ? { strategyProposal: parsed.strategyProposal } : {}),
    };
  }

  async answerTeamQuestion(context: TeamAiContext, options: AiRequestOptions = {}): Promise<AiAnswer> {
    const scope = teamThreadScope(context);
    const result = await this.schedule("team_question", scope, teamNewsPlayers(context), createTeamTools(context), options, (turn) =>
      this.converse(scope, turn, (reused) => buildTeamManagerPrompt(reused || !this.webSearch ? { ...context, conversationHistory: [] } : context)));
    return {
      provider: this.status(),
      answer: appendNewsSources(result.value.text || "Antigravity completed without returning visible text.", result.sources),
    };
  }

  close(): void {
    this.closed = true;
    this.queue.close();
    this.closeNewsLookups();
    for (const session of [...this.sessions.values(), ...this.oneShotSessions]) this.closeSession(session);
    this.sessions.clear();
    this.oneShotSessions.clear();
  }

  async drainCleanup(): Promise<void> {
    await Promise.allSettled([...this.pendingCleanups]);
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
        throw this.markUnavailable(error instanceof AntigravityTurnError ? error.cause : error, error instanceof AntigravityTurnError ? error.phase : "request");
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
  private async converse(scope: string, turn: ProviderTurn, buildPrompt: (reused: boolean) => string): Promise<AntigravityTurnResult> {
    let session = this.sessions.get(scope);
    if (session && (session.process.isClosed() || session.toolNames !== toolNamesKey(turn.tools))) {
      this.sessions.delete(scope);
      this.closeSession(session);
      session = undefined;
    }
    const reused = Boolean(session);
    if (!session) session = await this.openSession(ANTIGRAVITY_RUN_POLICIES.conversation, turn.tools);
    this.sessions.delete(scope);
    this.sessions.set(scope, session);
    for (const [oldScope, oldSession] of this.sessions) {
      if (this.sessions.size <= MAX_ANTIGRAVITY_CONVERSATIONS) break;
      this.sessions.delete(oldScope);
      this.closeSession(oldSession);
    }
    try {
      return await this.sendTurn(session, turnPrompt(buildPrompt(reused), { skipNews: turn.skipNews, webSearch: this.webSearch }), turn);
    } catch (error) {
      if (this.sessions.get(scope) === session) this.sessions.delete(scope);
      this.closeSession(session);
      throw error;
    }
  }

  private async openSession(policy: AntigravityRunPolicy, tools: AiTool[], jsonSchema?: string): Promise<AntigravitySession> {
    const server = await LocalMcpToolServer.start();
    if (this.closed) {
      await server.close();
      throw new AiRequestSupersededError();
    }
    let workspace: AntigravityWorkspace | undefined;
    try {
      server.setTools(tools);
      const toolDocs = policy.appTools ? antigravityToolInstructions(tools) : "";
      const instructions = toolDocs ? `${mainBaseInstructions(this.webSearch)}\n\n${toolDocs}` : mainBaseInstructions(this.webSearch);
      workspace = createAntigravityWorkspace(policy, instructions, readUserMcpServerNames(this.userMcpConfigPath), (filePath) => server.writeAntigravityConfigFile(filePath));
      const args = antigravityRunArgs({ model: this.model, agent: policy.agent, settingsPath: workspace.settingsPath, jsonSchema });
      const process = new AntigravityStreamProcess(this.spawnAntigravity(args, workspace.cwd), policy);
      return { process, tools: server, workspace, toolNames: toolNamesKey(tools) };
    } catch (error) {
      void server.close();
      workspace?.remove();
      throw new AntigravityTurnError("startup", error instanceof Error ? error : new Error(String(error)));
    }
  }

  private async sendTurn(session: AntigravitySession, prompt: string, turn: ProviderTurn, endInput = false): Promise<AntigravityTurnResult> {
    const deadline = new TurnDeadline(this.timeoutMs, turn.toolWaitMs, () => session.process.fail(new Error(`Antigravity timed out after ${this.timeoutMs}ms.`)));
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

  // Each lookup is a short-lived process in its own empty workspace, with
  // search_web only, every MCP server denied, and a public-only prompt.
  private async lookupNews(prompt: string, isActive: () => boolean): Promise<string> {
    if (!this.webSearch || this.closed || !isActive()) throw new NewsLookupError("cancelled");
    const policy = ANTIGRAVITY_RUN_POLICIES.research;
    const workspace = createAntigravityWorkspace(policy, RESEARCH_BASE_INSTRUCTIONS, []);
    let stopped: "timeout" | "cancelled" | null = null;
    let research: AntigravityStreamProcess | null = null;
    const stop = (reason: "timeout" | "cancelled") => { stopped ??= reason; research?.close(); };
    const cancel = () => stop("cancelled");
    this.cancelNewsLookups.add(cancel);
    const timer = setTimeout(() => stop("timeout"), this.newsLookupBudgetMs);
    try {
      research = new AntigravityStreamProcess(
        this.spawnAntigravity(antigravityRunArgs({ model: this.model, agent: policy.agent, settingsPath: workspace.settingsPath }), workspace.cwd),
        policy,
      );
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
      if (research) {
        research.close();
        this.trackCleanup(research.exited.then(async () => {
          workspace.remove();
          await this.cleanConversations(research!.takeConversationIds());
        }));
      } else {
        workspace.remove();
      }
    }
  }

  private closeNewsLookups() {
    for (const cancel of this.cancelNewsLookups) cancel();
    this.cancelNewsLookups.clear();
  }

  // `agy models` lists "<slug>\t<label>" lines when signed in.
  private readModels(): Promise<string[]> {
    return new Promise((resolve, reject) => {
      const proc = this.spawnAntigravity(["models"], tmpdir());
      let output = "";
      const collect = (chunk: string) => { if (output.length < 65_536) output += chunk; };
      proc.stdout.setEncoding("utf8").on("data", collect);
      proc.stderr.setEncoding("utf8").on("data", collect);
      proc.stdin.on("error", () => undefined).end();
      const timer = setTimeout(() => {
        proc.kill();
        reject(new Error(`Antigravity timed out after ${this.timeoutMs}ms.`));
      }, this.timeoutMs);
      proc.once("error", (error) => { clearTimeout(timer); reject(error); });
      proc.once("close", () => {
        clearTimeout(timer);
        const normalized = output.toLowerCase();
        if (normalized.includes("please sign in") || normalized.includes("authentication required")) {
          return reject(localCliFailure("antigravity", "auth_required"));
        }
        const models = output.split(/\r?\n/).filter((line) => line.includes("\t")).map((line) => line.split("\t")[0]!.trim()).filter(Boolean);
        if (models.length) return resolve(models);
        // Fall through to a startup failure without echoing the output.
        reject(localCliFailure("antigravity", "start_failed"));
      });
    });
  }

  // The workspace holds the token-bearing MCP config, so it goes once the
  // process exits. Best-effort cleanup also removes the app's session from
  // agy's local conversation history.
  private closeSession(session: AntigravitySession): void {
    session.process.close();
    const serverClosed = session.tools.closeServer().catch(() => undefined);
    this.trackCleanup(Promise.all([serverClosed, session.process.exited]).then(async () => {
      session.workspace.remove();
      await this.cleanConversations(session.process.takeConversationIds());
    }));
  }

  private cleanConversations(ids: string[]): Promise<void> {
    if (!ids.length) return Promise.resolve();
    return new Promise((resolve) => {
      try {
        const proc = this.spawnAntigravity(["conversations", "clean", "--yes", ...ids], tmpdir());
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => { proc.kill(); finish(); }, 10_000);
        timer.unref?.();
        proc.stdin.on("error", () => undefined).end();
        proc.stdout.resume();
        proc.stderr.resume();
        proc.once("error", finish);
        proc.once("close", finish);
      } catch {
        // Best-effort cleanup never blocks shutdown or surfaces errors.
        resolve();
      }
    });
  }

  private trackCleanup(task: Promise<void>): void {
    const tracked = task.catch(() => undefined).finally(() => {
      this.pendingCleanups.delete(tracked);
    });
    this.pendingCleanups.add(tracked);
  }

  private markAvailable(): void {
    this.availability = "available";
    this.availabilityDetail = `Using model ${this.model}.`;
  }

  private markUnavailable(error: unknown, phase: "startup" | "request") {
    const providerError = toAiProviderUnavailableError(error, phase, "antigravity");
    this.availability = "unavailable";
    this.availabilityDetail = providerError.publicMessage;
    return providerError;
  }
}

function toolNamesKey(tools: AiTool[]): string {
  return tools.map((tool) => tool.definition.name).join(",");
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

// The app capability token never reaches agy, and neither do variables a
// parent Antigravity session would use to attach the child to itself.
const PRIVATE_ENV = [
  "SLEEPER_AI_API_TOKEN",
  "VITE_SLEEPER_AI_API_TOKEN",
  "ANTIGRAVITY_LS_ADDRESS",
  "ANTIGRAVITY_CSRF_TOKEN",
  "ANTIGRAVITY_AGENTAPI_EXE",
  "ANTIGRAVITY_CONVERSATION_ID",
  "ANTIGRAVITY_TRAJECTORY_ID",
  "ANTIGRAVITY_AGENT",
  "ANTIGRAVITY_SOURCE_METADATA",
  "ANTIGRAVITY_LS_VERSION",
];

export function antigravityChildEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const child = { ...env };
  for (const name of PRIVATE_ENV) delete child[name];
  return child;
}

function defaultAntigravitySpawn(antigravityBin: string): AntigravitySpawn {
  let command: string | undefined;
  const env = antigravityChildEnv();
  return (args, cwd) => {
    command ??= resolveAntigravityLaunch(antigravityBin);
    return spawn(command, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  };
}

export type WindowsAntigravityLookup = {
  findCommand: (command: string) => string | null;
  fileExists: (filePath: string) => boolean;
  env: { LOCALAPPDATA?: string; USERPROFILE?: string };
};

const defaultWindowsLookup = (): WindowsAntigravityLookup => ({
  findCommand: findFirstWindowsCommand,
  fileExists: existsSync,
  env: { LOCALAPPDATA: process.env.LOCALAPPDATA, USERPROFILE: process.env.USERPROFILE },
});

// Windows runs agy.exe directly and never runs a .cmd wrapper through cmd.exe.
export function resolveAntigravityLaunch(
  antigravityBin: string,
  platform: NodeJS.Platform = process.platform,
  lookup: WindowsAntigravityLookup = defaultWindowsLookup(),
): string {
  if (platform !== "win32") return antigravityBin;
  const normalized = antigravityBin.trim().toLowerCase();
  if (normalized.endsWith(".cmd")) throw new Error("Antigravity .cmd wrappers are not supported. Configure agy.exe instead.");
  if (normalized !== "agy" && normalized !== "agy.exe") return antigravityBin;
  const candidates = [
    lookup.env.LOCALAPPDATA && path.win32.join(lookup.env.LOCALAPPDATA, "agy", "bin", "agy.exe"),
    lookup.env.USERPROFILE && path.win32.join(lookup.env.USERPROFILE, ".local", "bin", "agy.exe"),
  ].filter((candidate): candidate is string => Boolean(candidate));
  const executable = lookup.findCommand("agy.exe") ?? candidates.find((candidate) => lookup.fileExists(candidate));
  if (!executable) throw new Error("Windows could not locate the Antigravity CLI. Configure its full path in Settings.");
  return executable;
}
