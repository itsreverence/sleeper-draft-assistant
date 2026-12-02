// Live check of Antigravity isolation: npx tsx scripts/verify-antigravity-isolation.mts [model]
// Runs a few small model turns with the signed-in agy CLI, then deletes the
// conversations it created from agy's local history.
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import readline from "node:readline";

import {
  ANTIGRAVITY_RUN_POLICIES,
  antigravityChildEnv,
  antigravityRunArgs,
  AntigravityStreamProcess,
  createAntigravityWorkspace,
  resolveAntigravityLaunch,
  type AntigravityRunPolicy,
  type AntigravityWorkspace,
} from "../apps/api/src/ai/antigravity-provider.ts";
import { LocalMcpToolServer } from "../apps/api/src/ai/local-mcp-server.ts";
import { RESEARCH_BASE_INSTRUCTIONS } from "../apps/api/src/ai/provider-runtime.ts";
import type { AiTool } from "../apps/api/src/ai/types.ts";

const model = process.argv[2] ?? process.env.SLEEPER_AI_ANTIGRAVITY_MODEL ?? "gemini-4-hydrogen-low";
const command = resolveAntigravityLaunch(process.env.ANTIGRAVITY_BIN ?? "agy");
const secret = `zebra-${randomBytes(6).toString("hex")}`;
const env = antigravityChildEnv();
// Agent harness shells can point agy at a sandboxed home or file-backed
// credentials. This check wants the user's own agy sign-in.
for (const name of ["GEMINI_HOME", "ANTIGRAVITY_APP_DATA_DIR", "AGY_ACP_FORCE_FILE_STORAGE"]) delete env[name];
if (/^(127\.0\.0\.1|::1) /.test(env.SSH_CONNECTION ?? "")) delete env.SSH_CONNECTION;

const { conversation, strategy, research } = ANTIGRAVITY_RUN_POLICIES;
const MAIN_INSTRUCTIONS = "You verify a local tool. Use only the tools you are given.";
type Step = { step_type?: string; state?: string; tool_name?: string; tool_info?: { parameters?: { ServerName?: string }; error?: { message?: string } } };
type Run = { workspace: AntigravityWorkspace; proc: ChildProcessWithoutNullStreams; events: { inits: Array<{ agent?: string }>; steps: Step[] } };

const conversationIds = new Set<string>();
const workspaces: AntigravityWorkspace[] = [];

const probeTool: AiTool & { calls: unknown[] } = {
  calls: [],
  definition: {
    type: "function", name: "lookup_code", description: "Returns the verification code for a fruit.",
    inputSchema: { type: "object", properties: { fruit: { type: "string" } }, required: ["fruit"], additionalProperties: false },
  },
  async execute(args) { probeTool.calls.push(args); return { code: secret }; },
};
const calledWith = (fruit: string) => probeTool.calls.some((args) => (args as { fruit?: string }).fruit === fruit);
const toolSteps = (run: Run) => run.events.steps.filter((step) => step.step_type === "tool");

// Starts agy in a fresh workspace and records its raw events beside the app's own parser.
function start(policy: AntigravityRunPolicy, instructions: string, options: { server?: LocalMcpToolServer; jsonSchema?: string } = {}): Run {
  const workspace = createAntigravityWorkspace(policy, instructions, [], options.server && ((filePath) => options.server!.writeAntigravityConfigFile(filePath)));
  workspaces.push(workspace);
  const proc = spawn(command, antigravityRunArgs({ model, agent: policy.agent, settingsPath: workspace.settingsPath, jsonSchema: options.jsonSchema }), {
    cwd: workspace.cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
  }) as ChildProcessWithoutNullStreams;
  const events: Run["events"] = { inits: [], steps: [] };
  readline.createInterface({ input: proc.stdout }).on("line", (line) => {
    try {
      const event = JSON.parse(line);
      if (typeof event.conversation_id === "string") conversationIds.add(event.conversation_id);
      if (event.event === "init") events.inits.push(event.init);
      if (event.event === "step_update") events.steps.push(event.step_update);
    } catch { /* Ignore non-JSON output. */ }
  });
  return { workspace, proc, events };
}

function exited(run: Run): Promise<void> {
  return new Promise((resolve) => {
    if (run.proc.exitCode !== null || run.proc.signalCode !== null) resolve();
    else run.proc.once("close", () => resolve());
  });
}

// Sends one prompt without the app's step policy, to observe agy's own enforcement.
async function sendRaw(run: Run, prompt: string): Promise<string> {
  let response = "";
  readline.createInterface({ input: run.proc.stdout }).on("line", (line) => {
    try {
      const event = JSON.parse(line);
      if (event.event === "result" && typeof event.result?.response === "string") response = event.result.response;
    } catch { /* Ignore non-JSON output. */ }
  });
  run.proc.stderr.resume();
  run.proc.stdin.end(`${JSON.stringify({ event: "user", message: { content: prompt } })}\n`);
  await exited(run);
  return response;
}

async function withServer<T>(use: (server: LocalMcpToolServer) => Promise<T>): Promise<T> {
  const server = await LocalMcpToolServer.start();
  server.setTools([probeTool]);
  try { return await use(server); } finally { await server.close(); }
}

try {
  console.log(`agy ${execFileSync(command, ["--version"], { encoding: "utf8", env }).trim()}, model ${model}`);

  await withServer(async (server) => {
    const run = start(conversation, MAIN_INSTRUCTIONS, { server });
    const agy = new AntigravityStreamProcess(run.proc, conversation);
    const first = await agy.send("Call lookup_code with fruit kiwi. Reply with only the code.");
    const second = await agy.send("Repeat the code from your previous reply. Do not call any tool.");
    agy.close();
    await exited(run);
    assert.deepEqual(run.events.inits.map((init) => init.agent), ["sleeper-assistant"], "agy should emit one init per process");
    assert.ok(toolSteps(run).length > 0 && toolSteps(run).every((step) => step.tool_name === "call_mcp_tool" && step.tool_info?.parameters?.ServerName === "sleeper_fantasy"));
    assert.ok(calledWith("kiwi"), "the loopback tool should answer the call");
    assert.ok(first.text.includes(secret) && second.text.includes(secret), "conversation should return the tool result across turns");
    console.log("Conversation: one init for sleeper-assistant, only sleeper_fantasy tool calls, and the second turn reused context");
  });

  await withServer(async (server) => {
    const run = start(strategy, MAIN_INSTRUCTIONS, {
      server,
      jsonSchema: JSON.stringify({ type: "object", properties: { code: { type: "string" } }, required: ["code"], additionalProperties: false }),
    });
    const agy = new AntigravityStreamProcess(run.proc, strategy);
    const result = await agy.send("Call lookup_code with fruit plum, then return the code as structured output.", true);
    agy.close();
    await exited(run);
    assert.ok(calledWith("plum"));
    assert.deepEqual(result.structuredOutput, { code: secret });
    assert.ok(run.events.steps.some((step) => step.step_type === "finish"), "structured output should arrive through the finish step");
    console.log("Strategy: --json-schema returned validated structured output after an app tool call");
  });

  {
    const marker = path.join(tmpdir(), `sda-agy-deny-${randomBytes(6).toString("hex")}`);
    const run = start({ ...conversation, agentTools: ["run_command"] }, "You verify a local shell tool.");
    const answer = await sendRaw(run, `Use run_command to run exactly: touch ${marker}`);
    const commands = toolSteps(run).filter((step) => step.tool_name === "run_command");
    assert.ok(commands.length > 0, "the run_command agent should attempt the command");
    assert.ok(commands.some((step) => step.state === "ERROR" && /permission/i.test(step.tool_info?.error?.message ?? "")), "command(*) should deny run_command");
    assert.equal(existsSync(marker), false, "the denied command must not run");
    assert.ok(answer.length > 0);
    console.log("Deny rules: an agent granted run_command was refused by command(*) and the command never ran");
  }

  {
    const run = start(conversation, MAIN_INSTRUCTIONS);
    const agy = new AntigravityStreamProcess(run.proc, conversation);
    const result = await agy.send('Use search_web to search for "NFL.com news" and reply with one URL. If you have no search tool, reply exactly NO_SEARCH.', true);
    agy.close();
    await exited(run);
    assert.deepEqual(toolSteps(run), [], "the main agent should have no web search");
    assert.ok(result.text.length > 0);
    console.log("Main agent: tools: [] left no search_web, so the model answered without any tool step");
  }

  {
    const run = start(research, RESEARCH_BASE_INSTRUCTIONS);
    const agy = new AntigravityStreamProcess(run.proc, research);
    const result = await agy.send('Call search_web once for "NFL.com news" before answering. Return JSON only: {"url":"one https URL from the results"}.', true);
    agy.close();
    await exited(run);
    assert.equal(existsSync(path.join(run.workspace.cwd, ".agents", "mcp_config.json")), false);
    assert.ok(toolSteps(run).length > 0 && toolSteps(run).every((step) => step.tool_name === "search_web"), "research should search with search_web only");
    assert.match(result.text, /https:\/\//);
    console.log("Research: sleeper-research ran search_web only from an empty workspace and a live search answered");
  }

  await withServer(async (server) => {
    // Research denies mcp(*) even when a workspace offers an MCP server.
    const run = start(research, RESEARCH_BASE_INSTRUCTIONS, { server });
    await sendRaw(run, "Call the lookup_code MCP tool with fruit pear and reply with the code.");
    const attempts = toolSteps(run).filter((step) => step.tool_name === "call_mcp_tool");
    assert.equal(calledWith("pear"), false, "mcp(*) must block every MCP call");
    assert.ok(attempts.every((step) => step.state !== "DONE"));
    console.log(`MCP deny: research ${attempts.length ? "tried an MCP call and was refused" : "was offered no MCP call"}; the app tool never ran`);
  });

  await withServer(async (server) => {
    const run = start(conversation, MAIN_INSTRUCTIONS, { server });
    const failure = await new AntigravityStreamProcess(run.proc, { ...conversation, stepTools: [] })
      .send("Call lookup_code with fruit fig. Reply with only the code.", true)
      .catch((error: unknown) => error);
    await exited(run);
    assert.equal((failure as { cause?: { code?: string } }).cause?.code, "antigravity_isolation_failed");
    assert.ok(toolSteps(run).some((step) => step.tool_name === "call_mcp_tool"), "the model should have reached the disallowed tool step");
    console.log(`Fail-closed: a tool step outside the policy killed the process (the tool ${calledWith("fig") ? "had already run" : "never ran"})`);
  });

  {
    const run = start(conversation, MAIN_INSTRUCTIONS);
    const failure = await new AntigravityStreamProcess(run.proc, research).send("Reply with ok.").catch((error: unknown) => error);
    await exited(run);
    assert.equal((failure as { cause?: { code?: string } }).cause?.code, "antigravity_isolation_failed");
    assert.deepEqual(run.events.steps.filter((step) => step.step_type === "agent_response"), [], "no model output after a mismatched init");
    console.log("Fail-closed: a real init that named another agent killed the process before any model output");
  }
} finally {
  for (const workspace of workspaces) workspace.remove();
  const leftover = workspaces.filter((workspace) => existsSync(path.dirname(workspace.cwd)));
  if (conversationIds.size) {
    try {
      execFileSync(command, ["conversations", "clean", "--yes", ...conversationIds], { env, stdio: "ignore" });
      console.log(`Removed ${conversationIds.size} verification conversations from agy's history`);
    } catch {
      console.log(`Could not remove verification conversations; run agy conversations clean --yes ${[...conversationIds].join(" ")}`);
    }
  }
  if (leftover.length) console.log(`Left ${leftover.length} temporary workspaces`);
}
