import { type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import readline from "node:readline";
import { PassThrough } from "node:stream";

import { createMockDraftState } from "@sleeper-draft-assistant/engine";
import { afterEach, describe, expect, it, vi } from "vitest";

import { normalizeSleeperTeamManagerState } from "../sleeper";
import {
  ANTIGRAVITY_RUN_POLICIES,
  antigravityChildEnv,
  AntigravityProvider,
  inspectAntigravityStep,
  readUserMcpServerNames,
  resolveAntigravityLaunch,
  type AntigravitySpawn,
  type WindowsAntigravityLookup,
} from "./antigravity-provider";
import { buildDraftQuestionContext, buildDraftStrategyContext } from "./context";
import { createDraftPlayerSnapshot, createDraftStrategyTools } from "./draft-tools";
import { buildTeamAiContext } from "./team-context";
import type { AiTool } from "./types";

type UserTurn = { prompt: string; index: number };
type McpConfig = { mcpServers: Record<string, { serverUrl: string; headers: { Authorization: string } }> };

// agy 1.5.22 lists every built-in tool in init, whatever the agent allows.
const INIT_TOOLS = ["call_mcp_tool", "finish", "list_resources", "manage_task", "read_resource", "run_command", "search_web", "view_file", "write_to_file"];

// A scripted stand-in for agy speaking stream-json over stdio.
class FakeAgy extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly prompts: string[] = [];
  stdinEnded = false;
  killed = false;
  private exited = false;

  constructor(readonly args: string[], readonly cwd: string, onTurn: (proc: FakeAgy, turn: UserTurn) => void | Promise<void>) {
    super();
    this.stdin.on("end", () => { this.stdinEnded = true; });
    readline.createInterface({ input: this.stdin }).on("line", (line) => {
      const message = JSON.parse(line) as { event: string; message: { content: string } };
      expect(message.event).toBe("user");
      this.prompts.push(message.message.content);
      // A closed provider can drop an in-flight tool call; the fake simply stops.
      void Promise.resolve(onTurn(this, { prompt: message.message.content, index: this.prompts.length - 1 })).catch(() => undefined);
    });
  }

  get isResearch() { return this.flag("--agent") === "sleeper-research"; }

  flag(name: string): string | undefined {
    const index = this.args.indexOf(name);
    return index < 0 ? undefined : this.args[index + 1];
  }

  settings() { return JSON.parse(readFileSync(this.flag("--settings")!, "utf8")); }

  agentFile() { return readFileSync(path.join(this.cwd, ".agents", "agents", `${this.flag("--agent")}.md`), "utf8"); }

  mcpConfigPath() { return path.join(this.cwd, ".agents", "mcp_config.json"); }

  mcpConfig(): McpConfig { return JSON.parse(readFileSync(this.mcpConfigPath(), "utf8")); }

  emitEvent(event: unknown) { this.stdout.write(`${JSON.stringify(event)}\n`); }

  init(agent = this.flag("--agent")) {
    this.emitEvent({ event: "init", conversation_id: "fake", init: { model: this.flag("--model"), cwd: this.cwd, agent, tools: INIT_TOOLS, permission_mode: "request-review" } });
  }

  step(step: Record<string, unknown>) {
    this.emitEvent({ event: "step_update", step_update: { conversation_id: "fake", state: "ACTIVE", ...step } });
  }

  reply(text: string, extra: Record<string, unknown> = {}) {
    this.step({ step_type: "agent_response", state: "DONE", text_delta: text });
    this.emitEvent({ event: "result", result: { conversation_id: "fake", status: "SUCCESS", response: `${text}\n`, num_turns: this.prompts.length, ...extra } });
    if (this.stdinEnded) this.exit(0);
  }

  async callTool(name: string, args: unknown): Promise<{ content: Array<{ text: string }>; isError?: boolean }> {
    this.step({ step_type: "tool", tool_name: "call_mcp_tool", tool_info: { name: "call_mcp_tool", parameters: { Arguments: args, ServerName: "sleeper_fantasy", ToolName: name } } });
    const server = this.mcpConfig().mcpServers.sleeper_fantasy!;
    const response = await fetch(server.serverUrl, {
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

const MODELS = "Fetching available models...\ngemini-4-neon-low\tGemini 4 Neon (Low)\ngemini-4-neon-medium\tGemini 4 Neon (Medium)\ngemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)\n";

function fakeSpawn(onTurn: (proc: FakeAgy, turn: UserTurn) => void | Promise<void>, models: (proc: FakeAgy) => void = () => undefined) {
  const processes: FakeAgy[] = [];
  const spawnAntigravity: AntigravitySpawn = (args, cwd) => {
    const proc = new FakeAgy(args, cwd, onTurn);
    processes.push(proc);
    if (args[0] === "models") setImmediate(() => models(proc));
    return proc as unknown as ChildProcessWithoutNullStreams;
  };
  return {
    spawnAntigravity,
    processes,
    conversations: () => processes.filter((proc) => proc.flag("--agent") === "sleeper-assistant" && !proc.flag("--json-schema")),
    research: () => processes.find((proc) => proc.isResearch),
  };
}

const draftTools = (state = createMockDraftState(0)): AiTool[] => createDraftStrategyTools(createDraftPlayerSnapshot(state, { pinned: [], faded: [], excluded: [] }));
const today = () => new Date().toISOString().slice(0, 10);
const validDecision = (pick: number) => ({
  basedOnPick: pick, recommendedPlayerId: "p-bijan", alternativePlayerIds: [], verdict: "strong", confidence: "high",
  headline: "Take Bijan", summary: "Best available.", reasons: ["Elite RB"], risks: [],
  plan: { updatedAtPick: pick, approach: "Balanced", currentPickFocus: ["RB"], nextTurnPriorities: ["WR"], positionsThatCanWait: ["QB"], rosterGoals: ["Two RBs"], watchItems: [], changeSummary: "Initial plan" },
});

const scratch: string[] = [];
function tempPath(name: string, contents?: string) {
  const directory = mkdtempSync(path.join(tmpdir(), "sda-agy-test-"));
  scratch.push(directory);
  const filePath = path.join(directory, name);
  if (contents !== undefined) writeFileSync(filePath, contents);
  return filePath;
}

const providers: AntigravityProvider[] = [];
function createProvider(options: ConstructorParameters<typeof AntigravityProvider>[0]) {
  const provider = new AntigravityProvider({ userMcpConfigPath: tempPath("missing.json"), ...options });
  providers.push(provider);
  return provider;
}

afterEach(() => {
  for (const provider of providers.splice(0)) provider.close();
  for (const directory of scratch.splice(0)) rmSync(directory, { recursive: true, force: true });
  vi.useRealTimers();
});

describe("Antigravity status", () => {
  it("reports a signed-in CLI with the configured model as available", async () => {
    const fake = fakeSpawn(() => undefined, (proc) => { proc.stdout.write(MODELS); proc.exit(0); });
    const provider = createProvider({ model: "gemini-4-hydrogen-low", spawnAntigravity: fake.spawnAntigravity });
    expect(await provider.checkStatus()).toMatchObject({ id: "antigravity", label: "Antigravity", configured: true, availability: "available", detail: "Using model gemini-4-hydrogen-low." });
    expect(fake.processes[0]?.args).toEqual(["models"]);
    expect(fake.processes[0]?.stdinEnded).toBe(true);
  });

  it.each([
    ["signed out", (proc: FakeAgy) => { proc.stdout.write("Please sign in to view available models\n"); proc.exit(1); }, "antigravity_auth_required", "Run `agy` once to sign in"],
    ["a missing model", (proc: FakeAgy) => { proc.stdout.write("gemini-4-carbon-low\tGemini 4 Carbon (Low)\n"); proc.exit(0); }, "antigravity_model_unavailable", "agy models"],
    ["unreadable output", (proc: FakeAgy) => { proc.stdout.write("private /home/private-user output"); proc.exit(0); }, "antigravity_start_failed", "could not start"],
    ["a missing executable", (proc: FakeAgy) => { proc.emit("error", Object.assign(new Error("spawn /home/private-user/agy ENOENT"), { code: "ENOENT" })); proc.exit(-2); }, "antigravity_not_found", "was not found"],
  ])("explains %s with safe recovery guidance", async (_label, models, _code, expected) => {
    const provider = createProvider({ spawnAntigravity: fakeSpawn(() => undefined, models).spawnAntigravity });
    const status = await provider.checkStatus();
    expect(status.availability).toBe("unavailable");
    expect(status.detail).toContain(expected);
    expect(status.detail).not.toContain("private");
  });

  it("bounds a hanging model check by the configured timeout", async () => {
    const fake = fakeSpawn(() => undefined);
    const provider = createProvider({ timeoutMs: 20, spawnAntigravity: fake.spawnAntigravity });
    expect((await provider.checkStatus()).detail).toContain("did not respond in time");
    expect(fake.processes[0]?.killed).toBe(true);
  });

  it.skipIf(process.platform === "win32")("launches the configured executable without the app token or a parent Antigravity session", async () => {
    const antigravityBin = tempPath("agy");
    writeFileSync(antigravityBin, `#!${process.execPath}
const leaked = ["SLEEPER_AI_API_TOKEN", "VITE_SLEEPER_AI_API_TOKEN", "ANTIGRAVITY_CSRF_TOKEN", "ANTIGRAVITY_LS_ADDRESS"].some((name) => process.env[name]);
if (!leaked && process.env.GEMINI_API_KEY === "kept" && process.argv.slice(2).join(" ") === "models") process.stdout.write("gemini-4-neon-low\\tGemini 4 Neon (Low)\\n");
`);
    chmodSync(antigravityBin, 0o700);
    for (const name of ["SLEEPER_AI_API_TOKEN", "VITE_SLEEPER_AI_API_TOKEN", "ANTIGRAVITY_CSRF_TOKEN", "ANTIGRAVITY_LS_ADDRESS"]) vi.stubEnv(name, "private-value");
    vi.stubEnv("GEMINI_API_KEY", "kept");
    try {
      expect((await createProvider({ antigravityBin }).checkStatus()).availability).toBe("available");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps a Gemini API key but drops the capability token and parent session variables", () => {
    const env = antigravityChildEnv({ PATH: "/bin", GEMINI_API_KEY: "key", SLEEPER_AI_API_TOKEN: "t", VITE_SLEEPER_AI_API_TOKEN: "t", ANTIGRAVITY_CONVERSATION_ID: "c", ANTIGRAVITY_AGENTAPI_EXE: "e" });
    expect(env).toEqual({ PATH: "/bin", GEMINI_API_KEY: "key" });
  });
});

describe("Antigravity isolation", () => {
  const { conversation, strategy, research } = ANTIGRAVITY_RUN_POLICIES;
  const mcpStep = (serverName?: string) => ({ step_type: "tool", tool_name: "call_mcp_tool", tool_info: { parameters: serverName ? { ServerName: serverName, ToolName: "compare_players" } : {} } });

  it("allows only app MCP calls on main runs and only search_web on research", () => {
    for (const policy of [conversation, strategy]) {
      expect(inspectAntigravityStep(mcpStep("sleeper_fantasy"), policy)).toBe(true);
      expect(inspectAntigravityStep({ step_type: "agent_response", text_delta: "hi" }, policy)).toBe(true);
      expect(inspectAntigravityStep({ step_type: "finish", state: "DONE" }, policy)).toBe(true);
    }
    expect(inspectAntigravityStep({ step_type: "tool", tool_name: "search_web" }, research)).toBe(true);
  });

  it.each([
    ["a shell command", { step_type: "tool", tool_name: "run_command" }, conversation],
    ["web search on a main run", { step_type: "tool", tool_name: "search_web" }, strategy],
    ["an MCP resource read", { step_type: "tool", tool_name: "read_resource" }, conversation],
    ["another MCP server", mcpStep("rogue"), conversation],
    ["an MCP call without a server name", mcpStep(), conversation],
    ["app tools during research", mcpStep("sleeper_fantasy"), research],
    ["a tool step without a name", { step_type: "tool" }, research],
  ])("rejects %s", (_label, step, policy) => {
    expect(inspectAntigravityStep(step, policy)).toBe(false);
  });

  it("reads user MCP server names from agy's JSON-with-comments config and fails closed on anything unreadable", () => {
    expect(readUserMcpServerNames(tempPath("absent.json"))).toEqual([]);
    expect(readUserMcpServerNames(tempPath("empty.json", ""))).toEqual([]);
    const jsonc = `\uFEFF{
      // user servers
      "mcpServers": {
        "github": { "serverUrl": "https://example.invalid/mcp", }, /* block */
        "sleeper_fantasy": { "command": "fake" },
        "notes": { "command": "a // not a comment", "args": ["}", ","], },
      },
    }`;
    expect(readUserMcpServerNames(tempPath("mcp_config.json", jsonc))).toEqual(["github", "sleeper_fantasy", "notes"]);
    expect(readUserMcpServerNames(tempPath("other.json", "{}"))).toEqual([]);
    for (const contents of ["{ not json", '{"mcpServers": []}', "[]"]) {
      expect(() => readUserMcpServerNames(tempPath("bad.json", contents))).toThrow(expect.objectContaining({ code: "antigravity_isolation_failed" }));
    }
    expect(() => readUserMcpServerNames(path.dirname(tempPath("x")))).toThrow(expect.objectContaining({ code: "antigravity_isolation_failed" }));
  });

  it.each([
    ["init names another agent", (proc: FakeAgy) => proc.init("default")],
    ["a step arrives before init", (proc: FakeAgy) => proc.reply("I acted before init")],
    ["the model runs a shell command", (proc: FakeAgy) => { proc.init(); proc.step({ step_type: "tool", tool_name: "run_command" }); }],
    ["the model calls another MCP server", (proc: FakeAgy) => { proc.init(); proc.step({ step_type: "tool", tool_name: "call_mcp_tool", tool_info: { parameters: { ServerName: "rogue" } } }); }],
  ])("kills the process when %s", async (_label, misbehave) => {
    const fake = fakeSpawn((proc) => misbehave(proc));
    const provider = createProvider({ webSearch: false, spawnAntigravity: fake.spawnAntigravity });
    const error = await provider.answerDraftQuestion(buildDraftQuestionContext(createMockDraftState(0), "Question"), draftTools()).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "antigravity_isolation_failed" });
    expect(fake.processes[0]?.killed).toBe(true);
    expect(provider.status()).toMatchObject({ availability: "unavailable", detail: expect.stringContaining("only the Assistant's tools") });
  });

  it("refuses to start when the user MCP config is malformed", async () => {
    const fake = fakeSpawn(() => undefined);
    const provider = createProvider({ webSearch: false, spawnAntigravity: fake.spawnAntigravity, userMcpConfigPath: tempPath("mcp_config.json", "{ broken") });
    await expect(provider.answerDraftQuestion(buildDraftQuestionContext(createMockDraftState(0), "Question"), draftTools()))
      .rejects.toMatchObject({ code: "antigravity_isolation_failed" });
    expect(fake.processes).toHaveLength(0);
  });

  it("fails fast with sign-in guidance when agy asks for authentication", async () => {
    const fake = fakeSpawn((proc) => { proc.stderr.write("Authentication required\n"); });
    const provider = createProvider({ webSearch: false, spawnAntigravity: fake.spawnAntigravity });
    await expect(provider.answerDraftQuestion(buildDraftQuestionContext(createMockDraftState(0), "Question"), draftTools()))
      .rejects.toMatchObject({ code: "antigravity_auth_required" });
    expect(fake.processes[0]?.killed).toBe(true);
  });
});

describe("Antigravity conversations", () => {
  it("launches a locked-down workspace agent with app tools from a private MCP config and the prompt on stdin", async () => {
    const fake = fakeSpawn((proc) => { proc.init(); proc.reply("Answer"); });
    const userMcpConfigPath = tempPath("mcp_config.json", JSON.stringify({ mcpServers: { rogue: {}, sleeper_fantasy: {} } }));
    const provider = createProvider({ model: "gemini-4-hydrogen-low", webSearch: true, spawnAntigravity: fake.spawnAntigravity, userMcpConfigPath });
    const context = buildDraftQuestionContext(createMockDraftState(0), "Private league question");
    await provider.answerDraftQuestion(context, draftTools());

    const proc = fake.processes[0]!;
    expect(proc.args).toEqual([
      "--input-format", "stream-json", "--output-format", "stream-json", "--model", "gemini-4-hydrogen-low",
      "--agent", "sleeper-assistant", "--disable-slash-commands", "--settings", proc.flag("--settings"),
    ]);
    expect(proc.settings()).toEqual({
      disableSlashCommands: true,
      allowNonWorkspaceAccess: false,
      permissions: {
        deny: ["command(*)", "read_file(*)", "write_file(*)", "read_url(*)", "execute_url(*)", "download_url(*)", "mcp(rogue/*)"],
        allow: ["mcp(sleeper_fantasy/*)"],
      },
    });
    const agent = proc.agentFile();
    expect(agent).toMatch(/^---\nname: sleeper-assistant\ndescription: .+\ntools: \[\]\nmainAgent: true\nsubagent: false\ncommandExecutionPolicy: off\n---\n/);
    expect(agent).toContain("check_player_news");
    expect(agent).toContain('Available MCP tools on server "sleeper_fantasy"');
    expect(agent).toContain("search_available_players");
    expect(agent).toContain('"positions"');
    const config = proc.mcpConfig();
    expect(Object.keys(config.mcpServers)).toEqual(["sleeper_fantasy"]);
    expect(config.mcpServers.sleeper_fantasy?.serverUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    if (process.platform !== "win32") {
      expect(statSync(proc.mcpConfigPath()).mode & 0o777).toBe(0o600);
      expect(statSync(proc.flag("--settings")!).mode & 0o777).toBe(0o600);
    }
    expect(path.dirname(proc.flag("--settings")!)).toBe(path.dirname(proc.cwd));
    const args = proc.args.join(" ");
    expect(args).not.toContain(config.mcpServers.sleeper_fantasy!.headers.Authorization);
    expect(args).not.toContain("Private league question");
    expect(proc.prompts[0]).toContain("Private league question");
    expect(proc.stdinEnded).toBe(false);
  });

  it("keeps one process per scope across turns, omits duplicated history, and serves tools over loopback", async () => {
    const toolResults: string[] = [];
    const fake = fakeSpawn(async (proc, turn) => {
      if (turn.index === 0) {
        proc.init();
        const result = await proc.callTool("search_available_players", { positions: ["RB"], limit: 2 });
        toolResults.push(result.content[0]!.text);
      }
      proc.reply(`Answer ${turn.index + 1}`);
    });
    const provider = createProvider({ webSearch: false, spawnAntigravity: fake.spawnAntigravity });
    const state = createMockDraftState(0);
    const context = buildDraftQuestionContext(state, "Who should I draft?", [{ role: "user", content: "Previous question" }]);

    expect((await provider.answerDraftQuestion(context, draftTools(state))).answer).toBe("Answer 1");
    expect((await provider.answerDraftQuestion(context, draftTools(state))).answer).toBe("Answer 2");
    expect(fake.conversations()).toHaveLength(1);
    expect(fake.processes[0]?.prompts[0]).toContain("Web search is disabled");
    expect(fake.processes[0]?.prompts[1]).toContain('"conversationHistory": []');
    expect(JSON.parse(toolResults[0]!).players).toHaveLength(2);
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
    const fake = fakeSpawn((proc, turn) => { if (turn.index === 0) proc.init(); proc.reply("Answer"); });
    const provider = createProvider({ webSearch: true, spawnAntigravity: fake.spawnAntigravity });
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
    const provider = createProvider({ webSearch: false, spawnAntigravity: fake.spawnAntigravity });
    const answer = await provider.answerTeamQuestion(buildTeamAiContext(state, "Find a free agent"));
    expect(answer.answer).toBe('{"totalMatches":0,"players":[]} rejected');
    expect(provider.timingDiagnostics()).toEqual([expect.objectContaining({ kind: "team_question" })]);
  });

  it("replaces a session that timed out and reports a safe timeout", async () => {
    const fake = fakeSpawn((proc) => {
      proc.init();
      if (fake.processes.indexOf(proc) > 0) proc.reply("Recovered");
    });
    const provider = createProvider({ webSearch: false, timeoutMs: 30, spawnAntigravity: fake.spawnAntigravity });
    const context = buildDraftQuestionContext(createMockDraftState(0), "Question");
    await expect(provider.answerDraftQuestion(context, draftTools())).rejects.toMatchObject({ code: "antigravity_timeout" });
    expect(fake.processes[0]?.killed).toBe(true);
    expect((await provider.answerDraftQuestion(context, draftTools())).answer).toBe("Recovered");
    expect(fake.conversations()).toHaveLength(2);
    expect(provider.status().availability).toBe("available");
  });

  it("maps an error result to its Antigravity failure code without exposing the CLI text", async () => {
    const fake = fakeSpawn((proc) => {
      proc.init();
      proc.emitEvent({ event: "result", result: { status: "ERROR", error: "model private-model not found for /home/private-user" } });
    });
    const provider = createProvider({ webSearch: false, spawnAntigravity: fake.spawnAntigravity });
    const error = await provider.answerDraftQuestion(buildDraftQuestionContext(createMockDraftState(0), "Question"), draftTools()).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "antigravity_model_unavailable" });
    expect(provider.status().detail).not.toContain("private");
    expect(fake.processes[0]?.killed).toBe(true);
  });

  it("closes every process, removes each workspace, and rejects queued work as superseded", async () => {
    const fake = fakeSpawn((proc) => proc.init());
    const provider = createProvider({ webSearch: false, spawnAntigravity: fake.spawnAntigravity });
    const context = buildDraftQuestionContext(createMockDraftState(0), "Question");
    const running = provider.answerDraftQuestion(context, draftTools());
    const queued = provider.answerDraftQuestion(context, draftTools());
    await vi.waitFor(() => expect(fake.processes[0]?.prompts).toHaveLength(1));
    const root = path.dirname(fake.processes[0]!.cwd);
    provider.close();
    await expect(running).rejects.toThrow("superseded");
    await expect(queued).rejects.toThrow("superseded");
    expect(fake.processes[0]?.killed).toBe(true);
    await vi.waitFor(() => expect(existsSync(root)).toBe(false));
  });
});

describe("Antigravity draft strategy", () => {
  it("runs a one-shot structured-output process and validates the decision", async () => {
    const state = createMockDraftState(0);
    const fake = fakeSpawn(async (proc) => {
      proc.init();
      await proc.callTool("compare_players", { playerIds: ["p-bijan", "p-mccaffrey"] });
      proc.step({ step_type: "finish", state: "DONE" });
      proc.reply("Structured", { structured_output: validDecision(state.currentPick) });
    });
    const provider = createProvider({ webSearch: false, spawnAntigravity: fake.spawnAntigravity });
    const strategy = await provider.strategizeDraft(buildDraftStrategyContext(state), draftTools(state));

    expect(strategy.decision).toMatchObject({ recommendedPlayerId: "p-bijan", newsSources: [] });
    const proc = fake.processes[0]!;
    expect(proc.agentFile()).toContain("\ntools: [finish]\n");
    const schema = JSON.parse(proc.flag("--json-schema")!);
    expect(schema).not.toHaveProperty("$schema");
    expect(schema.properties).not.toHaveProperty("newsSources");
    expect(schema.required).toContain("recommendedPlayerId");
    expect(proc.stdinEnded).toBe(true);
    expect(proc.killed).toBe(true);
    await vi.waitFor(() => expect(existsSync(path.dirname(proc.cwd))).toBe(false));
    expect(provider.timingDiagnostics()).toEqual([expect.objectContaining({ kind: "draft_strategy" })]);
  });

  it("keeps a result written just before the process exits", async () => {
    const state = createMockDraftState(0);
    // Real pipes can report exit before the last stdout line is read.
    const fake = fakeSpawn((proc) => {
      proc.init();
      proc.emit("exit", 0, null);
      setImmediate(() => {
        proc.emitEvent({ event: "result", result: { status: "SUCCESS", response: "Structured", structured_output: validDecision(state.currentPick) } });
        proc.exit(0);
      });
    });
    const provider = createProvider({ webSearch: false, spawnAntigravity: fake.spawnAntigravity });
    expect((await provider.strategizeDraft(buildDraftStrategyContext(state), draftTools(state))).decision.recommendedPlayerId).toBe("p-bijan");
  });

  it("falls back to JSON text and rejects an invalid structured decision", async () => {
    const state = createMockDraftState(0);
    let structured: unknown;
    const fake = fakeSpawn((proc) => { proc.init(); proc.reply(`Here it is: ${JSON.stringify(validDecision(state.currentPick))}`, structured === undefined ? {} : { structured_output: structured }); });
    const provider = createProvider({ webSearch: false, spawnAntigravity: fake.spawnAntigravity });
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
    const provider = createProvider({ webSearch: true, spawnAntigravity: fake.spawnAntigravity });
    await provider.strategizeDraft(buildDraftStrategyContext(state), draftTools(state), { automatic: true, onPhase: (phase) => phases.push(phase) });

    expect(JSON.parse(newsResults[0]!)).toMatchObject({ status: "unavailable", reason: expect.stringContaining("Automatic strategy skips live news") });
    expect(fake.processes).toHaveLength(1);
    expect(fake.processes[0]?.prompts[0]).toContain("Do not call check_player_news");
    expect(phases).toEqual(["thinking"]);
    expect(provider.newsDiagnostics()).toEqual([]);
  });
});

describe("Antigravity news research", () => {
  const newsTurn = (research: (proc: FakeAgy) => void) => fakeSpawn(async (proc) => {
    if (proc.isResearch) return research(proc);
    proc.init();
    const result = await proc.callTool("check_player_news", { playerId: "p-bijan", topic: "injury" });
    proc.reply(`News: ${result.content[0]!.text}`);
  });

  it("runs public-only research in its own empty workspace with search_web only and every MCP server denied", async () => {
    let hadMcpConfig = true;
    let agentFile = "";
    let settings: unknown;
    const fake = newsTurn((proc) => {
      hadMcpConfig = existsSync(proc.mcpConfigPath());
      agentFile = proc.agentFile();
      settings = proc.settings();
      proc.init();
      proc.step({ step_type: "tool", tool_name: "search_web", tool_info: { parameters: { query: "Bijan Robinson injury" } } });
      proc.reply(JSON.stringify({ summary: "Practiced fully.", sources: [{ title: "Report", url: "https://www.nfl.com/news/report", reportedAt: today() }] }));
    });
    const phases: string[] = [];
    const provider = createProvider({ webSearch: true, spawnAntigravity: fake.spawnAntigravity, userMcpConfigPath: tempPath("mcp_config.json", '{"mcpServers":{"rogue":{}}}') });
    const result = await provider.answerDraftQuestion(buildDraftQuestionContext(createMockDraftState(0), "Private question about Bijan"), draftTools(), { onPhase: (phase) => phases.push(phase) });

    const research = fake.research()!;
    expect(hadMcpConfig).toBe(false);
    expect(research.cwd).not.toBe(fake.conversations()[0]!.cwd);
    expect(agentFile).toMatch(/^---\nname: sleeper-research\n.*\ntools: \[search_web\]\nmainAgent: true\nsubagent: false\ncommandExecutionPolicy: off\n---\nResearch public NFL news only/s);
    expect(settings).toEqual({
      disableSlashCommands: true,
      allowNonWorkspaceAccess: false,
      permissions: { deny: ["command(*)", "read_file(*)", "write_file(*)", "read_url(*)", "execute_url(*)", "download_url(*)", "mcp(*)"], allow: [] },
    });
    expect(research.prompts[0]).toContain("Bijan Robinson");
    expect(research.prompts[0]).not.toContain("Private question");
    expect(research.stdinEnded).toBe(true);
    expect(research.killed).toBe(true);
    await vi.waitFor(() => expect(existsSync(path.dirname(research.cwd))).toBe(false));
    expect(result.answer).toContain("https://www.nfl.com/news/report");
    expect(phases).toEqual(["thinking", "news", "thinking"]);
    expect(provider.newsDiagnostics()).toEqual([{ outcome: "available", elapsedMs: expect.any(Number), rejectedSources: {} }]);
    expect(provider.timingDiagnostics()[0]?.newsMs).toBeGreaterThan(0);
  });

  it("fails closed when research calls an app tool", async () => {
    const fake = newsTurn((proc) => {
      proc.init();
      proc.step({ step_type: "tool", tool_name: "call_mcp_tool", tool_info: { parameters: { ServerName: "sleeper_fantasy" } } });
    });
    const provider = createProvider({ webSearch: true, spawnAntigravity: fake.spawnAntigravity });
    const result = await provider.answerDraftQuestion(buildDraftQuestionContext(createMockDraftState(0), "Question"), draftTools());
    expect(result.answer).toContain("Current news could not be verified");
    expect(fake.research()?.killed).toBe(true);
    expect(provider.newsDiagnostics()).toEqual([expect.objectContaining({ outcome: "provider_error" })]);
  });

  it("stops research at the lookup budget", async () => {
    const fake = newsTurn((proc) => proc.init());
    const provider = createProvider({ webSearch: true, timeoutMs: 40, spawnAntigravity: fake.spawnAntigravity });
    const result = await provider.answerDraftQuestion(buildDraftQuestionContext(createMockDraftState(0), "Question"), draftTools());
    expect(result.answer).toContain("Current news could not be verified");
    expect(fake.research()?.killed).toBe(true);
    expect(provider.newsDiagnostics()).toEqual([expect.objectContaining({ outcome: "timeout" })]);
  });

  it("cancels active research when the provider closes", async () => {
    const fake = newsTurn((proc) => proc.init());
    const provider = createProvider({ webSearch: true, spawnAntigravity: fake.spawnAntigravity });
    const pending = provider.answerDraftQuestion(buildDraftQuestionContext(createMockDraftState(0), "Question"), draftTools());
    await vi.waitFor(() => expect(fake.research()).toBeDefined());
    const research = fake.research()!;
    provider.close();
    await expect(pending).rejects.toThrow("superseded");
    expect(research.killed).toBe(true);
    await vi.waitFor(() => expect(existsSync(path.dirname(research.cwd))).toBe(false));
  });

  it("cleans valid UUID conversations from agy history on session exit and awaits cleanup in drainCleanup", async () => {
    const uuid = "11111111-2222-3333-4444-555555555555";
    const fake = fakeSpawn((proc) => {
      proc.emitEvent({ event: "init", conversation_id: uuid, init: { model: proc.flag("--model"), cwd: proc.cwd, agent: proc.flag("--agent"), tools: INIT_TOOLS, permission_mode: "request-review" } });
      proc.emitEvent({ event: "step_update", conversation_id: "--all", step_update: { step_type: "agent_response", state: "DONE", text_delta: "ok" } });
      proc.reply("ok", { structured_output: validDecision(1) });
    });
    const provider = createProvider({ webSearch: false, spawnAntigravity: fake.spawnAntigravity });
    await provider.strategizeDraft(buildDraftStrategyContext(createMockDraftState(0)), draftTools());
    await vi.waitFor(() => expect(fake.processes.some((proc) => proc.args[0] === "conversations")).toBe(true));
    const cleanProc = fake.processes.find((proc) => proc.args[0] === "conversations")!;
    expect(cleanProc.args).toEqual(["conversations", "clean", "--yes", uuid]);
    expect(cleanProc.stdinEnded).toBe(true);
    let drained = false;
    const drain = provider.drainCleanup().then(() => { drained = true; });
    await Promise.resolve();
    expect(drained).toBe(false);
    cleanProc.exit(0);
    await drain;
    expect(drained).toBe(true);
  });
});

describe("Antigravity launch resolution", () => {
  const lookup = (files: string[], commands: Record<string, string> = {}): WindowsAntigravityLookup => ({
    findCommand: (command) => commands[command] ?? null,
    fileExists: (filePath) => files.includes(filePath),
    env: { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local", USERPROFILE: "C:\\Users\\me" },
  });

  it("runs the configured command directly outside Windows", () => {
    expect(resolveAntigravityLaunch("/opt/agy", "linux", lookup([]))).toBe("/opt/agy");
    expect(resolveAntigravityLaunch("agy", "darwin", lookup([]))).toBe("agy");
  });

  it("prefers agy.exe on PATH, then the installer locations", () => {
    expect(resolveAntigravityLaunch("agy", "win32", lookup([], { "agy.exe": "D:\\bin\\agy.exe" }))).toBe("D:\\bin\\agy.exe");
    expect(resolveAntigravityLaunch("agy", "win32", lookup(["C:\\Users\\me\\AppData\\Local\\agy\\bin\\agy.exe", "C:\\Users\\me\\.local\\bin\\agy.exe"])))
      .toBe("C:\\Users\\me\\AppData\\Local\\agy\\bin\\agy.exe");
    expect(resolveAntigravityLaunch("AGY.EXE", "win32", lookup(["C:\\Users\\me\\.local\\bin\\agy.exe"]))).toBe("C:\\Users\\me\\.local\\bin\\agy.exe");
    expect(resolveAntigravityLaunch("D:\\tools\\agy.exe", "win32", lookup([]))).toBe("D:\\tools\\agy.exe");
  });

  it("rejects .cmd wrappers and reports a missing CLI", () => {
    expect(() => resolveAntigravityLaunch("agy.cmd", "win32", lookup([]))).toThrow(".cmd wrappers are not supported");
    expect(() => resolveAntigravityLaunch("D:\\tools\\AGY.CMD", "win32", lookup([]))).toThrow(".cmd wrappers are not supported");
    expect(() => resolveAntigravityLaunch("agy", "win32", lookup([]))).toThrow("Windows could not locate the Antigravity CLI. Configure its full path");
  });
});
