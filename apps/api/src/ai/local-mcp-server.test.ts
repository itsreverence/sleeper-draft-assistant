import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { LocalMcpToolServer, MAX_TOOL_CALLS_PER_TURN, mcpToolName, writeMcpConfigFile } from "./local-mcp-server";
import type { AiTool } from "./types";

const echoTool = (name = "search_available_players", result: (args: unknown) => unknown = (args) => ({ echoed: args })): AiTool => ({
  definition: { type: "function", name, description: `${name} fixture`, inputSchema: { type: "object", properties: {}, additionalProperties: true } },
  execute: async (args) => result(args),
});

function authorization(configPath: string): string {
  const config = JSON.parse(readFileSync(configPath, "utf8")) as { mcpServers: { sleeper_fantasy: { headers: { Authorization: string } } } };
  return config.mcpServers.sleeper_fantasy.headers.Authorization;
}

describe("LocalMcpToolServer", () => {
  let server: LocalMcpToolServer;
  let auth: string;
  let configPath: string;
  const rpc = async (method: string, params?: unknown, id: number | null = 1) => {
    const response = await fetch(server.url, {
      method: "POST",
      headers: { Authorization: auth, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", ...(id === null ? {} : { id }), method, ...(params === undefined ? {} : { params }) }),
    });
    return { status: response.status, body: response.status === 200 ? await response.json() as { result?: any; error?: any } : null };
  };

  afterEach(async () => { await server?.close(); });

  async function startWith(tools: AiTool[]) {
    server = await LocalMcpToolServer.start();
    server.setTools(tools);
    configPath = server.writeConfigFile();
    auth = authorization(configPath);
  }

  it("binds an ephemeral loopback port and writes a private config holding the bearer token", async () => {
    await startWith([]);
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    expect(auth).toMatch(/^Bearer [0-9a-f]{64}$/);
    expect(JSON.parse(readFileSync(configPath, "utf8"))).toEqual({
      mcpServers: { sleeper_fantasy: { type: "http", url: server.url, headers: { Authorization: auth } } },
    });
    if (process.platform !== "win32") expect(statSync(configPath).mode & 0o777).toBe(0o600);
  });

  it("writes Antigravity's workspace config with the same server and bearer token", async () => {
    await startWith([echoTool()]);
    const antigravityPath = path.join(mkdtempSync(path.join(tmpdir(), "sda-agy-mcp-")), "mcp_config.json");
    try {
      server.writeAntigravityConfigFile(antigravityPath);
      expect(JSON.parse(readFileSync(antigravityPath, "utf8"))).toEqual({
        mcpServers: { sleeper_fantasy: { serverUrl: server.url, headers: { Authorization: auth } } },
      });
      if (process.platform !== "win32") expect(statSync(antigravityPath).mode & 0o777).toBe(0o600);
      expect(() => server.writeAntigravityConfigFile(antigravityPath)).toThrow();
    } finally {
      rmSync(path.dirname(antigravityPath), { recursive: true, force: true });
    }
  });

  it("rejects requests without the exact bearer token, other methods, and other paths", async () => {
    await startWith([echoTool()]);
    const post = (headers: Record<string, string>, url = server.url) => fetch(url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect((await post({})).status).toBe(401);
    expect((await post({ Authorization: "Bearer wrong" })).status).toBe(401);
    expect((await post({ Authorization: `${auth}0` })).status).toBe(401);
    expect((await post({ Authorization: auth.replace(/[0-9a-f]+$/, (hex) => hex.toUpperCase()) })).status).toBe(401);
    expect((await fetch(server.url, { headers: { Authorization: auth } })).status).toBe(405);
    expect((await fetch(server.url, { method: "DELETE", headers: { Authorization: auth } })).status).toBe(405);
    expect((await post({ Authorization: auth }, server.url.replace("/mcp", "/other"))).status).toBe(404);
    expect((await post({ Authorization: auth })).status).toBe(200);
  });

  it("negotiates initialize, accepts notifications, and lists the current tool snapshot", async () => {
    await startWith([echoTool("search_available_players"), echoTool("check_player_news")]);
    const initialized = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    expect(initialized.body?.result).toEqual({
      protocolVersion: "2025-06-18", capabilities: { tools: { listChanged: false } }, serverInfo: { name: "sleeper_fantasy", version: "1.0.0" },
    });
    expect((await rpc("initialize", { protocolVersion: "1999-01-01" })).body?.result.protocolVersion).toBe("2025-11-25");
    expect((await rpc("notifications/initialized", undefined, null)).status).toBe(202);
    expect((await rpc("tools/list")).body?.result.tools.map((tool: { name: string }) => tool.name)).toEqual(["search_available_players", "check_player_news"]);
    expect((await rpc("resources/list")).body?.error).toEqual({ code: -32601, message: "Method not found" });

    const malformed = await fetch(server.url, { method: "POST", headers: { Authorization: auth }, body: "{" });
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({ error: { code: -32700 } });
  });

  it("runs tool calls, hides tool failures, and enforces the per-turn call limit until the next snapshot", async () => {
    await startWith([echoTool(), echoTool("compare_players", () => { throw new Error("private failure /home/me"); })]);
    const call = (name: string, args: unknown = { position: "RB" }) => rpc("tools/call", { name, arguments: args });

    expect((await call("search_available_players")).body?.result).toEqual({ content: [{ type: "text", text: JSON.stringify({ echoed: { position: "RB" } }) }] });
    const failed = (await call("compare_players")).body?.result;
    expect(failed).toEqual({ isError: true, content: [{ type: "text", text: JSON.stringify({ error: "The draft tool rejected those arguments." }) }] });
    expect(JSON.stringify(failed)).not.toContain("/home/me");
    expect((await call("read_file")).body?.result.content[0].text).toContain("Unknown or unavailable draft tool");

    for (let index = 3; index < MAX_TOOL_CALLS_PER_TURN; index++) await call("search_available_players");
    const limited = (await call("search_available_players")).body?.result;
    expect(limited.isError).toBe(true);
    expect(limited.content[0].text).toContain("tool-call limit");

    server.setTools([echoTool("inspect_position_market")]);
    expect((await call("search_available_players")).body?.result.content[0].text).toContain("Unknown or unavailable");
    expect((await call("inspect_position_market")).body?.result.isError).toBeUndefined();
  });

  it("closes the listener and deletes its config files", async () => {
    await startWith([echoTool()]);
    const secondConfig = server.writeConfigFile();
    await server.close();
    expect(existsSync(configPath)).toBe(false);
    expect(existsSync(secondConfig)).toBe(false);
    await expect(fetch(server.url, { method: "POST", headers: { Authorization: auth }, body: "{}" })).rejects.toThrow();
    await server.close();
  });

  it("can stop the listener before removing config directories so Windows subprocesses can exit first", async () => {
    await startWith([echoTool()]);
    await server.closeServer();
    expect(existsSync(configPath)).toBe(true);
    await expect(fetch(server.url, { method: "POST", headers: { Authorization: auth }, body: "{}" })).rejects.toThrow();
    server.removeConfigFiles();
    expect(existsSync(configPath)).toBe(false);
  });

  it("writes an empty private MCP config for isolated runs", () => {
    const file = writeMcpConfigFile({ mcpServers: {} });
    expect(JSON.parse(readFileSync(file.path, "utf8"))).toEqual({ mcpServers: {} });
    file.remove();
    expect(existsSync(file.path)).toBe(false);
  });

  it("prefixes app tool names the way Claude Code reports them", () => {
    expect(mcpToolName("check_player_news")).toBe("mcp__sleeper_fantasy__check_player_news");
  });
});
