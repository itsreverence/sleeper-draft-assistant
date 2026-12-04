import { type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import readline from "node:readline";
import { PassThrough } from "node:stream";

import { createMockDraftState } from "@sleeper-draft-assistant/engine";
import { afterEach, describe, expect, it, vi } from "vitest";

import { normalizeSleeperTeamManagerState } from "../sleeper";
import { ClaudeCodeProvider, inspectClaudeInit, resolveClaudeLaunch, type ClaudeSpawn, type WindowsClaudeLookup } from "./claude-code-provider";
import { buildDraftQuestionContext, buildDraftStrategyContext } from "./context";
import { createDraftPlayerSnapshot, createDraftStrategyTools } from "./draft-tools";
import { buildTeamAiContext } from "./team-context";
import type { AiTool } from "./types";

type UserTurn = { prompt: string; index: number };

// A scripted stand-in for the claude CLI speaking stream-json over stdio.
class FakeClaude extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly prompts: string[] = [];
  stdinEnded = false;
  killed = false;
  private exited = false;

  constructor(readonly args: string[], readonly cwd: string, onTurn: (proc: FakeClaude, turn: UserTurn) => void | Promise<void>) {
    super();
    this.stdin.on("end", () => { this.stdinEnded = true; });
    readline.createInterface({ input: this.stdin }).on("line", (line) => {
      const message = JSON.parse(line) as { message: { content: string } };
      this.prompts.push(message.message.content);
      // A closed provider can drop an in-flight tool call; the fake simply stops.
      void Promise.resolve(onTurn(this, { prompt: message.message.content, index: this.prompts.length - 1 })).catch(() => undefined);
    });
  }

  flag(name: string): string | undefined {
    const index = this.args.indexOf(name);
    return index < 0 ? undefined : this.args[index + 1];
  }

  allowedTools(): string[] {
    const start = this.args.indexOf("--allowedTools");
    if (start < 0) return [];
    const end = this.args.findIndex((arg, index) => index > start && arg.startsWith("--"));
    return this.args.slice(start + 1, end);
  }

  mcpConfig(): { mcpServers: Record<string, { url: string; headers: { Authorization: string } }> } {
    return JSON.parse(readFileSync(this.flag("--mcp-config")!, "utf8"));
  }

  emitEvent(event: unknown) { this.stdout.write(`${JSON.stringify(event)}\n`); }

  init(overrides: { tools?: string[]; mcp_servers?: Array<{ name: string; status: string }> } = {}) {
    const builtin = this.flag("--tools") ? this.flag("--tools")!.split(",") : [];
    const servers = Object.keys(this.mcpConfig().mcpServers).map((name) => ({ name, status: "connected" }));
    this.emitEvent({ type: "system", subtype: "init", tools: overrides.tools ?? [...builtin, ...this.allowedTools().filter((tool) => tool.startsWith("mcp__"))], mcp_servers: overrides.mcp_servers ?? servers });
  }

  reply(text: string, extra: Record<string, unknown> = {}) {
    this.emitEvent({ type: "assistant", message: { content: [{ type: "text", text }] } });
    this.emitEvent({ type: "result", subtype: "success", is_error: false, result: text, ...extra });
    if (this.stdinEnded) this.exit(0);
  }

  async callTool(name: string, args: unknown): Promise<{ content: Array<{ text: string }>; isError?: boolean }> {
    const server = this.mcpConfig().mcpServers.sleeper_fantasy!;
    const response = await fetch(server.url, {
      method: "POST",
      headers: { Authorization: server.headers.Authorization, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    return (await response.json() as { result: { content: Array<{ text: string }>; isError?: boolean } }).result;
  }

  exit(code: number | null, signal: NodeJS.Signals | null = null) {
    if (this.exited) return;
    this.exited = true;
    setImmediate(() => { this.stdout.end(); this.emit("exit", code, signal); this.emit("close", code, signal); });
  }

  kill() { this.killed = true; this.exit(null, "SIGTERM"); return true; }
}

function fakeSpawn(onTurn: (proc: FakeClaude, turn: UserTurn) => void | Promise<void>, authStatus: (proc: FakeClaude) => void = () => undefined) {
  const processes: FakeClaude[] = [];
  const spawnClaude: ClaudeSpawn = (args, cwd) => {
    const proc = new FakeClaude(args, cwd, onTurn);
    processes.push(proc);
    if (args[0] === "auth") setImmediate(() => authStatus(proc));
    return proc as unknown as ChildProcessWithoutNullStreams;
  };
  return { spawnClaude, processes, conversations: () => processes.filter((proc) => proc.flag("--tools") === "") };
}

const draftTools = (state = createMockDraftState(0)): AiTool[] => createDraftStrategyTools(createDraftPlayerSnapshot(state, { pinned: [], faded: [], excluded: [] }));
const today = () => new Date().toISOString().slice(0, 10);
const validDecision = (pick: number) => ({
  basedOnPick: pick, recommendedPlayerId: "p-bijan", alternativePlayerIds: [], verdict: "strong", confidence: "high",
  headline: "Take Bijan", summary: "Best available.", reasons: ["Elite RB"], risks: [],
  plan: { updatedAtPick: pick, approach: "Balanced", currentPickFocus: ["RB"], nextTurnPriorities: ["WR"], positionsThatCanWait: ["QB"], rosterGoals: ["Two RBs"], watchItems: [], changeSummary: "Initial plan" },
});

const providers: ClaudeCodeProvider[] = [];
function createProvider(options: ConstructorParameters<typeof ClaudeCodeProvider>[0]) {
  const provider = new ClaudeCodeProvider(options);
  providers.push(provider);
  return provider;
}

afterEach(() => {
  for (const provider of providers.splice(0)) provider.close();
  vi.useRealTimers();
});

describe("Claude Code status", () => {
  it("reports a signed-in CLI as available without echoing account details", async () => {
    const fake = fakeSpawn(() => undefined, (proc) => {
      proc.stdout.write(JSON.stringify({ loggedIn: true, email: "private@example.com", orgName: "Private Org", configDirectory: "/home/private-user/.claude" }));
      proc.exit(0);
    });
    const provider = createProvider({ model: "opus", spawnClaude: fake.spawnClaude });
    const status = await provider.checkStatus();
    expect(status).toMatchObject({ id: "claude-code", label: "Claude Code", configured: true, availability: "available", detail: "Using model opus." });
    expect(fake.processes[0]?.args).toEqual(["auth", "status"]);
    expect(JSON.stringify(status)).not.toMatch(/private/i);
  });

  it.each([
    ["signed out", (proc: FakeClaude) => { proc.stdout.write('{"loggedIn":false}'); proc.exit(1); }, "claude auth login"],
    ["unreadable output", (proc: FakeClaude) => { proc.stdout.write("private /home/private-user output"); proc.exit(0); }, "could not start"],
    ["missing executable", (proc: FakeClaude) => { proc.emit("error", Object.assign(new Error("spawn /home/private-user/claude ENOENT"), { code: "ENOENT" })); proc.exit(-2); }, "was not found"],
  ])("explains a %s CLI with safe recovery guidance", async (_label, authStatus, expected) => {
    const provider = createProvider({ spawnClaude: fakeSpawn(() => undefined, authStatus).spawnClaude });
    const status = await provider.checkStatus();
    expect(status.availability).toBe("unavailable");
    expect(status.detail).toContain(expected);
    expect(status.detail).not.toContain("private");
  });

  it("bounds a hanging auth status check by the configured timeout", async () => {
    const fake = fakeSpawn(() => undefined);
    const provider = createProvider({ timeoutMs: 20, spawnClaude: fake.spawnClaude });
    const status = await provider.checkStatus();
    expect(status.detail).toContain("did not respond in time");
    expect(fake.processes[0]?.killed).toBe(true);
  });

  it.skipIf(process.platform === "win32")("launches the configured executable without the app capability token", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "sda-claude-bin-"));
    const claudeBin = path.join(directory, "claude");
    writeFileSync(claudeBin, `#!${process.execPath}\nprocess.stdout.write(JSON.stringify({ loggedIn: !process.env.SLEEPER_AI_API_TOKEN && !process.env.VITE_SLEEPER_AI_API_TOKEN && process.argv.slice(2).join(" ") === "auth status" }));\n`);
    chmodSync(claudeBin, 0o700);
    vi.stubEnv("SLEEPER_AI_API_TOKEN", "private-capability-token");
    vi.stubEnv("VITE_SLEEPER_AI_API_TOKEN", "private-capability-token");
    try {
      expect((await createProvider({ claudeBin }).checkStatus()).availability).toBe("available");
    } finally {
      vi.unstubAllEnvs();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("Claude Code isolation", () => {
  const conversation = { builtinTools: [], appTools: true };
  const strategy = { builtinTools: ["StructuredOutput"], appTools: true };
  const research = { builtinTools: ["WebSearch"], appTools: false };
  const app = [{ name: "sleeper_fantasy", status: "connected" }];

  it("accepts only the policy's built-in tools and the app's own MCP server", () => {
    expect(inspectClaudeInit({ tools: ["mcp__sleeper_fantasy__compare_players"], mcp_servers: app }, conversation)).toBe("isolated");
    expect(inspectClaudeInit({ tools: ["StructuredOutput", "mcp__sleeper_fantasy__compare_players"], mcp_servers: app }, strategy)).toBe("isolated");
    expect(inspectClaudeInit({ tools: ["WebSearch"], mcp_servers: [] }, research)).toBe("isolated");
  });

  it.each([
    ["a built-in tool in a conversation", { tools: ["Bash", "mcp__sleeper_fantasy__compare_players"], mcp_servers: app }, conversation],
    ["a user MCP server", { tools: ["mcp__sleeper_fantasy__compare_players"], mcp_servers: [...app, { name: "rogue", status: "connected" }] }, conversation],
    ["a rogue server's tools", { tools: ["mcp__rogue__read"], mcp_servers: app }, conversation],
    ["strategy without structured output", { tools: ["mcp__sleeper_fantasy__compare_players"], mcp_servers: app }, strategy],
    ["research with app tools", { tools: ["WebSearch", "mcp__sleeper_fantasy__compare_players"], mcp_servers: [] }, research],
    ["research with fetch", { tools: ["WebSearch", "WebFetch"], mcp_servers: [] }, research],
    ["research with an MCP server", { tools: ["WebSearch"], mcp_servers: [{ name: "sleeper_fantasy", status: "connected" }] }, research],
    ["research without search", { tools: [], mcp_servers: [] }, research],
    ["a malformed init event", { tools: "Bash" }, conversation],
  ])("rejects %s", (_label, init, policy) => {
    expect(inspectClaudeInit(init, policy)).toBe("violation");
  });

  it("treats an app server that failed to connect as unavailable tools, not isolation", () => {
    expect(inspectClaudeInit({ tools: [], mcp_servers: [{ name: "sleeper_fantasy", status: "failed" }] }, conversation)).toBe("tools_unavailable");
  });

  it.each([
    ["an unexpected built-in tool", (proc: FakeClaude) => proc.init({ tools: ["Read"] })],
    ["an unexpected MCP server", (proc: FakeClaude) => proc.init({ mcp_servers: [{ name: "sleeper_fantasy", status: "connected" }, { name: "rogue", status: "connected" }] })],
    ["model output before init", (proc: FakeClaude) => proc.reply("I acted before init")],
  ])("kills the process before the model acts when init shows %s", async (_label, misbehave) => {
    const fake = fakeSpawn((proc) => misbehave(proc));
    const provider = createProvider({ webSearch: false, spawnClaude: fake.spawnClaude });
    const error = await provider.answerDraftQuestion(buildDraftQuestionContext(createMockDraftState(0), "Question"), draftTools()).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "claude_isolation_failed" });
    expect(fake.processes[0]?.killed).toBe(true);
    expect(provider.status()).toMatchObject({ availability: "unavailable", detail: expect.stringContaining("only the Assistant's tools") });
  });
});

describe("Claude Code conversations", () => {
  it("launches a locked-down process with app tools from a private MCP config and the prompt on stdin", async () => {
    const fake = fakeSpawn((proc) => { proc.init(); proc.reply("Answer"); });
    const provider = createProvider({ model: "haiku", webSearch: true, spawnClaude: fake.spawnClaude });
    const context = buildDraftQuestionContext(createMockDraftState(0), "Private league question");
    await provider.answerDraftQuestion(context, draftTools());

    const proc = fake.processes[0]!;
    expect(proc.args.slice(0, proc.args.indexOf("--mcp-config"))).toEqual([
      "-p", "--verbose", "--model", "haiku", "--input-format", "stream-json", "--output-format", "stream-json",
      "--tools", "", "--disable-slash-commands", "--no-session-persistence", "--permission-mode", "dontAsk",
      "--setting-sources", "", "--strict-mcp-config",
    ]);
    expect(proc.allowedTools()).toEqual([
      "mcp__sleeper_fantasy__search_available_players", "mcp__sleeper_fantasy__compare_players",
      "mcp__sleeper_fantasy__inspect_position_market", "mcp__sleeper_fantasy__check_player_news",
    ]);
    expect(proc.flag("--system-prompt")).toContain("check_player_news");
    const config = proc.mcpConfig();
    expect(Object.keys(config.mcpServers)).toEqual(["sleeper_fantasy"]);
    expect(config.mcpServers.sleeper_fantasy?.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    expect(proc.cwd).toBe(path.dirname(proc.flag("--mcp-config")!));
    const args = proc.args.join(" ");
    expect(args).not.toContain(config.mcpServers.sleeper_fantasy!.headers.Authorization);
    expect(args).not.toContain("Private league question");
    expect(proc.prompts[0]).toContain("Private league question");
    expect(proc.stdinEnded).toBe(false);
  });

  it("keeps one process per scope across turns, omits duplicated history, and serves tools over loopback", async () => {
    const toolResults: string[] = [];
    const fake = fakeSpawn(async (proc, turn) => {
      proc.init();
      if (turn.index === 0) {
        const result = await proc.callTool("search_available_players", { position: "RB", limit: 2 });
        toolResults.push(result.content[0]!.text);
      }
      proc.reply(`Answer ${turn.index + 1}`);
    });
    const provider = createProvider({ webSearch: false, spawnClaude: fake.spawnClaude });
    const state = createMockDraftState(0);
    const context = buildDraftQuestionContext(state, "Who should I draft?", [{ role: "user", content: "Previous question" }]);

    expect((await provider.answerDraftQuestion(context, draftTools(state))).answer).toBe("Answer 1");
    expect((await provider.answerDraftQuestion(context, draftTools(state))).answer).toBe("Answer 2");
    expect(fake.conversations()).toHaveLength(1);
    expect(fake.processes[0]?.prompts[0]).toContain("Web search is disabled");
    expect(fake.processes[0]?.prompts[1]).toContain('"conversationHistory": []');
    expect(JSON.parse(toolResults[0]!).players).toHaveLength(2);
    expect(fake.processes[0]?.allowedTools()).not.toContain("mcp__sleeper_fantasy__check_player_news");
    expect(provider.timingDiagnostics()).toEqual([
      expect.objectContaining({ kind: "draft_question", toolMs: expect.any(Number) }),
      expect.objectContaining({ kind: "draft_question", toolMs: 0 }),
    ]);

    const otherDraft = { ...state, id: "other-draft" };
    await provider.answerDraftQuestion(buildDraftQuestionContext(otherDraft, "Other"), draftTools(otherDraft));
    expect(fake.conversations()).toHaveLength(2);
    expect(fake.processes[0]?.killed).toBe(false);
  });

  it("keeps only the most recent conversation processes", async () => {
    const fake = fakeSpawn((proc) => { proc.init(); proc.reply("Answer"); });
    const provider = createProvider({ webSearch: true, spawnClaude: fake.spawnClaude });
    const ask = (id: string) => {
      const state = { ...createMockDraftState(0), id };
      return provider.answerDraftQuestion(buildDraftQuestionContext(state, "Question", [{ role: "user", content: "Earlier question" }]), draftTools(state));
    };
    await ask("draft-a");
    await ask("draft-b");
    await ask("draft-a");
    await ask("draft-c");
    expect(fake.conversations().map((proc) => proc.killed)).toEqual([false, true, false]);
    await ask("draft-b");
    expect(fake.conversations()).toHaveLength(4);
    expect(fake.conversations()[0]?.prompts[1]).not.toContain("Earlier question");
    expect(fake.conversations()[3]?.prompts[0]).toContain("Earlier question");
  });

  it("answers Team Manager questions through the team search tool on a team-scoped process", async () => {
    const fake = fakeSpawn(async (proc) => {
      proc.init();
      const missing = await proc.callTool("search_available_players", { name: "missing" });
      const invalid = await proc.callTool("search_available_players", { name: " " });
      proc.reply(`${missing.content[0]!.text} ${invalid.isError ? "rejected" : "accepted"}`);
    });
    const state = normalizeSleeperTeamManagerState({
      league: { league_id: "fixture", roster_positions: ["RB"], season: "2026" },
      rosters: [{ roster_id: 1, players: [] }], users: [], players: {},
    });
    const provider = createProvider({ webSearch: false, spawnClaude: fake.spawnClaude });
    const answer = await provider.answerTeamQuestion(buildTeamAiContext(state, "Find a free agent"));
    expect(answer.answer).toBe('{"totalMatches":0,"players":[]} rejected');
    expect(fake.processes[0]?.allowedTools()).toEqual(["mcp__sleeper_fantasy__search_available_players"]);
    expect(provider.timingDiagnostics()).toEqual([expect.objectContaining({ kind: "team_question" })]);
  });

  it("replaces a session that timed out and reports a safe timeout", async () => {
    const fake = fakeSpawn((proc) => {
      proc.init();
      if (fake.processes.indexOf(proc) > 0) proc.reply("Recovered");
    });
    const provider = createProvider({ webSearch: false, timeoutMs: 30, spawnClaude: fake.spawnClaude });
    const context = buildDraftQuestionContext(createMockDraftState(0), "Question");
    await expect(provider.answerDraftQuestion(context, draftTools())).rejects.toMatchObject({ code: "claude_timeout" });
    expect(fake.processes[0]?.killed).toBe(true);
    expect((await provider.answerDraftQuestion(context, draftTools())).answer).toBe("Recovered");
    expect(fake.conversations()).toHaveLength(2);
    expect(provider.status().availability).toBe("available");
  });

  it("maps an error result to its Claude failure code without exposing the CLI text", async () => {
    const fake = fakeSpawn((proc) => {
      proc.init();
      proc.emitEvent({ type: "result", subtype: "success", is_error: true, result: "There's an issue with the selected model (private-model). It may not exist or you may not have access to it." });
    });
    const provider = createProvider({ webSearch: false, spawnClaude: fake.spawnClaude });
    const error = await provider.answerDraftQuestion(buildDraftQuestionContext(createMockDraftState(0), "Question"), draftTools()).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "claude_model_unavailable" });
    expect(provider.status().detail).not.toContain("private-model");
    expect(fake.processes[0]?.killed).toBe(true);
  });

  it("closes every process and config file, and rejects queued work as superseded", async () => {
    const fake = fakeSpawn((proc) => proc.init());
    const provider = createProvider({ webSearch: false, spawnClaude: fake.spawnClaude });
    const context = buildDraftQuestionContext(createMockDraftState(0), "Question");
    const running = provider.answerDraftQuestion(context, draftTools());
    const queued = provider.answerDraftQuestion(context, draftTools());
    await vi.waitFor(() => expect(fake.processes[0]?.prompts).toHaveLength(1));
    const configPath = fake.processes[0]!.flag("--mcp-config")!;
    provider.close();
    await expect(running).rejects.toThrow("superseded");
    await expect(queued).rejects.toThrow("superseded");
    expect(fake.processes[0]?.killed).toBe(true);
    await provider.drainCleanup();
    expect(existsSync(configPath)).toBe(false);
  });
});

describe("Claude Code draft strategy", () => {
  it("runs a one-shot structured-output process and validates the decision", async () => {
    const state = createMockDraftState(0);
    const fake = fakeSpawn(async (proc) => {
      proc.init();
      await proc.callTool("compare_players", { playerIds: ["p-bijan", "p-mccaffrey"] });
      proc.reply("Structured", { structured_output: validDecision(state.currentPick) });
    });
    const provider = createProvider({ webSearch: false, spawnClaude: fake.spawnClaude });
    const strategy = await provider.strategizeDraft(buildDraftStrategyContext(state), draftTools(state));

    expect(strategy.decision).toMatchObject({ recommendedPlayerId: "p-bijan", newsSources: [] });
    const proc = fake.processes[0]!;
    expect(proc.flag("--tools")).toBe("StructuredOutput");
    const schema = JSON.parse(proc.flag("--json-schema")!);
    expect(schema).not.toHaveProperty("$schema");
    expect(schema.properties).not.toHaveProperty("newsSources");
    expect(schema.required).toContain("recommendedPlayerId");
    expect(proc.stdinEnded).toBe(true);
    expect(proc.killed).toBe(true);
    await provider.drainCleanup();
    expect(existsSync(proc.flag("--mcp-config")!)).toBe(false);
    expect(provider.timingDiagnostics()).toEqual([expect.objectContaining({ kind: "draft_strategy" })]);
  });

  it("keeps a result written just before the process exits", async () => {
    const state = createMockDraftState(0);
    // Real pipes can report exit before the last stdout line is read.
    const fake = fakeSpawn((proc) => {
      proc.init();
      proc.emit("exit", 0, null);
      setImmediate(() => {
        proc.emitEvent({ type: "result", subtype: "success", is_error: false, result: "Structured", structured_output: validDecision(state.currentPick) });
        proc.exit(0);
      });
    });
    const provider = createProvider({ webSearch: false, spawnClaude: fake.spawnClaude });
    expect((await provider.strategizeDraft(buildDraftStrategyContext(state), draftTools(state))).decision.recommendedPlayerId).toBe("p-bijan");
  });

  it("falls back to JSON text and rejects an invalid structured decision", async () => {
    const state = createMockDraftState(0);
    let structured: unknown;
    const fake = fakeSpawn((proc) => { proc.init(); proc.reply(`Here it is: ${JSON.stringify(validDecision(state.currentPick))}`, structured === undefined ? {} : { structured_output: structured }); });
    const provider = createProvider({ webSearch: false, spawnClaude: fake.spawnClaude });
    expect((await provider.strategizeDraft(buildDraftStrategyContext(state), draftTools(state))).decision.headline).toBe("Take Bijan");
    structured = { recommendedPlayerId: "p-bijan" };
    await expect(provider.strategizeDraft(buildDraftStrategyContext(state), draftTools(state))).rejects.toThrow("invalid draft decision");
  });

  it("answers automatic-strategy news calls without research or a news phase", async () => {
    const state = createMockDraftState(0);
    const newsResults: string[] = [];
    const fake = fakeSpawn(async (proc) => {
      proc.init();
      newsResults.push((await proc.callTool("check_player_news", { playerId: "p-bijan", topic: "injury" })).content[0]!.text);
      proc.reply("Structured", { structured_output: validDecision(state.currentPick) });
    });
    const phases: string[] = [];
    const provider = createProvider({ webSearch: true, spawnClaude: fake.spawnClaude });
    await provider.strategizeDraft(buildDraftStrategyContext(state), draftTools(state), { automatic: true, onPhase: (phase) => phases.push(phase) });

    expect(JSON.parse(newsResults[0]!)).toMatchObject({ status: "unavailable", reason: expect.stringContaining("Automatic strategy skips live news") });
    expect(fake.processes).toHaveLength(1);
    expect(fake.processes[0]?.prompts[0]).toContain("Do not call check_player_news");
    expect(phases).toEqual(["thinking"]);
    expect(provider.newsDiagnostics()).toEqual([]);
  });
});

describe("Claude Code news research", () => {
  const newsTurn = (research: (proc: FakeClaude) => void) => fakeSpawn(async (proc) => {
    if (proc.flag("--tools") === "WebSearch") return research(proc);
    proc.init();
    const result = await proc.callTool("check_player_news", { playerId: "p-bijan", topic: "injury" });
    proc.reply(`News: ${result.content[0]!.text}`);
  });

  it("runs public-only research in a WebSearch-only process with no MCP servers", async () => {
    let researchConfig: unknown;
    const fake = newsTurn((proc) => {
      researchConfig = proc.mcpConfig();
      proc.init();
      proc.reply(JSON.stringify({ summary: "Practiced fully.", sources: [{ title: "Report", url: "https://www.nfl.com/news/report", reportedAt: today() }] }));
    });
    const phases: string[] = [];
    const provider = createProvider({ webSearch: true, spawnClaude: fake.spawnClaude });
    const result = await provider.answerDraftQuestion(buildDraftQuestionContext(createMockDraftState(0), "Private question about Bijan"), draftTools(), { onPhase: (phase) => phases.push(phase) });

    const research = fake.processes.find((proc) => proc.flag("--tools") === "WebSearch")!;
    expect(research.allowedTools()).toEqual(["WebSearch"]);
    expect(researchConfig).toEqual({ mcpServers: {} });
    expect(research.flag("--system-prompt")).toContain("Research public NFL news only");
    expect(research.prompts[0]).toContain("Bijan Robinson");
    expect(research.prompts[0]).not.toContain("Private question");
    expect(research.stdinEnded).toBe(true);
    expect(research.killed).toBe(true);
    await provider.drainCleanup();
    expect(existsSync(research.flag("--mcp-config")!)).toBe(false);
    expect(result.answer).toContain("https://www.nfl.com/news/report");
    expect(phases).toEqual(["thinking", "news", "thinking"]);
    expect(provider.newsDiagnostics()).toEqual([{ outcome: "available", elapsedMs: expect.any(Number), rejectedSources: {} }]);
    expect(provider.timingDiagnostics()[0]?.newsMs).toBeGreaterThan(0);
  });

  it("fails closed when the research process exposes more than WebSearch", async () => {
    const fake = newsTurn((proc) => proc.init({ tools: ["WebSearch", "Bash"] }));
    const provider = createProvider({ webSearch: true, spawnClaude: fake.spawnClaude });
    const result = await provider.answerDraftQuestion(buildDraftQuestionContext(createMockDraftState(0), "Question"), draftTools());
    expect(result.answer).toContain("Current news could not be verified");
    expect(fake.processes.find((proc) => proc.flag("--tools") === "WebSearch")?.killed).toBe(true);
    expect(provider.newsDiagnostics()).toEqual([expect.objectContaining({ outcome: "provider_error" })]);
  });

  it("stops research at the lookup budget", async () => {
    const fake = newsTurn((proc) => proc.init());
    const provider = createProvider({ webSearch: true, timeoutMs: 40, spawnClaude: fake.spawnClaude });
    const result = await provider.answerDraftQuestion(buildDraftQuestionContext(createMockDraftState(0), "Question"), draftTools());
    expect(result.answer).toContain("Current news could not be verified");
    expect(fake.processes.find((proc) => proc.flag("--tools") === "WebSearch")?.killed).toBe(true);
    expect(provider.newsDiagnostics()).toEqual([expect.objectContaining({ outcome: "timeout" })]);
  });

  it("cancels active research when the provider closes", async () => {
    const fake = newsTurn((proc) => proc.init());
    const provider = createProvider({ webSearch: true, spawnClaude: fake.spawnClaude });
    const pending = provider.answerDraftQuestion(buildDraftQuestionContext(createMockDraftState(0), "Question"), draftTools());
    await vi.waitFor(() => expect(fake.processes.some((proc) => proc.flag("--tools") === "WebSearch")).toBe(true));
    const research = fake.processes.find((proc) => proc.flag("--tools") === "WebSearch")!;
    provider.close();
    await expect(pending).rejects.toThrow("superseded");
    expect(research.killed).toBe(true);
    await provider.drainCleanup();
    expect(existsSync(research.flag("--mcp-config")!)).toBe(false);
  });

  it("waits for the subprocess to exit before removing its cwd MCP directory", async () => {
    let releaseExit: (() => void) | undefined;
    const fake = fakeSpawn((proc) => {
      proc.kill = () => { proc.killed = true; releaseExit = () => proc.exit(null, "SIGTERM"); return true; };
      proc.init();
      proc.reply("Structured", { structured_output: validDecision(1) });
    });
    const provider = createProvider({ webSearch: false, spawnClaude: fake.spawnClaude });
    await provider.strategizeDraft(buildDraftStrategyContext(createMockDraftState(0)), draftTools());
    const configPath = fake.processes[0]!.flag("--mcp-config")!;
    expect(existsSync(configPath)).toBe(true);
    releaseExit!();
    await provider.drainCleanup();
    expect(existsSync(configPath)).toBe(false);
  });
});

describe("Claude Code launch resolution", () => {
  const lookup = (files: string[], commands: Record<string, string> = {}): WindowsClaudeLookup => ({
    findCommand: (command) => commands[command] ?? null,
    fileExists: (filePath) => files.includes(filePath),
    env: { APPDATA: "C:\\Users\\me\\AppData\\Roaming", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local", USERPROFILE: "C:\\Users\\me" },
  });
  const npmCli = "C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js";

  it("runs the configured command directly outside Windows", () => {
    expect(resolveClaudeLaunch("/opt/claude", "linux", lookup([]))).toEqual({ command: "/opt/claude", args: [] });
    expect(resolveClaudeLaunch("claude", "darwin", lookup([]))).toEqual({ command: "claude", args: [] });
  });

  it("prefers a native claude.exe on PATH, then the native installer locations", () => {
    expect(resolveClaudeLaunch("claude", "win32", lookup([], { "claude.exe": "D:\\bin\\claude.exe" }))).toEqual({ command: "D:\\bin\\claude.exe", args: [] });
    expect(resolveClaudeLaunch("claude", "win32", lookup(["C:\\Users\\me\\.local\\bin\\claude.exe"]))).toEqual({ command: "C:\\Users\\me\\.local\\bin\\claude.exe", args: [] });
    expect(resolveClaudeLaunch("CLAUDE.EXE", "win32", lookup(["C:\\Users\\me\\AppData\\Local\\Programs\\claude\\claude.exe"])))
      .toEqual({ command: "C:\\Users\\me\\AppData\\Local\\Programs\\claude\\claude.exe", args: [] });
    expect(() => resolveClaudeLaunch("claude.exe", "win32", lookup([]))).toThrow("Windows could not locate Claude Code");
  });

  it("runs an npm claude.cmd through node.exe and the package entry point, never cmd.exe", () => {
    const npmLauncher = "C:\\Users\\me\\AppData\\Roaming\\npm\\claude.cmd";
    const nodeOnly = { "node.exe": "C:\\Program Files\\nodejs\\node.exe" };
    expect(resolveClaudeLaunch("claude", "win32", lookup([npmCli], { ...nodeOnly, "claude.cmd": npmLauncher })))
      .toEqual({ command: "C:\\Program Files\\nodejs\\node.exe", args: [npmCli] });
    expect(resolveClaudeLaunch("claude.cmd", "win32", lookup([npmLauncher, npmCli], nodeOnly)))
      .toEqual({ command: "C:\\Program Files\\nodejs\\node.exe", args: [npmCli] });
    expect(resolveClaudeLaunch(npmLauncher, "win32", lookup([npmCli], nodeOnly)))
      .toEqual({ command: "C:\\Program Files\\nodejs\\node.exe", args: [npmCli] });
    expect(() => resolveClaudeLaunch(npmLauncher, "win32", lookup([npmCli]))).toThrow("could not locate node.exe");
  });

  it("rejects a .cmd wrapper that is not the npm Claude Code launcher, and reports a missing CLI", () => {
    expect(() => resolveClaudeLaunch("D:\\tools\\claude.cmd", "win32", lookup([], { "node.exe": "node.exe" }))).toThrow("not an npm Claude Code launcher");
    expect(() => resolveClaudeLaunch("claude", "win32", lookup([]))).toThrow("Windows could not locate Claude Code. Configure its full path");
    expect(resolveClaudeLaunch("D:\\tools\\claude.exe", "win32", lookup([]))).toEqual({ command: "D:\\tools\\claude.exe", args: [] });
  });
});
