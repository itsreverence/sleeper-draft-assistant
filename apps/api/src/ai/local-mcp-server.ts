import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import type { AiTool } from "./types";

export const MCP_SERVER_NAME = "sleeper_fantasy";
export const MCP_TOOL_PREFIX = `mcp__${MCP_SERVER_NAME}__`;
export const MAX_TOOL_CALLS_PER_TURN = 6;
const MAX_BODY_BYTES = 1_000_000;
const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

type JsonRpcId = string | number;
type JsonRpcRequest = { jsonrpc?: unknown; id?: JsonRpcId; method?: unknown; params?: unknown };
type ToolResult = { content: Array<{ type: "text"; text: string }>; isError?: true };

export function mcpToolName(toolName: string): string {
  return `${MCP_TOOL_PREFIX}${toolName}`;
}

export type McpConfigFile = { path: string; remove(): void };

// The bearer token lives only in this private file, never in process arguments.
export function writeMcpConfigFile(config: { mcpServers: Record<string, unknown> }): McpConfigFile {
  const directory = mkdtempSync(path.join(tmpdir(), "sda-claude-mcp-"));
  const filePath = path.join(directory, "mcp.json");
  writeFileSync(filePath, JSON.stringify(config), { mode: 0o600, flag: "wx" });
  return {
    path: filePath,
    remove: () => {
      try {
        rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch {
        // A temp directory a lingering process still holds on Windows is left for the OS.
      }
    },
  };
}

// Streamable HTTP MCP server for app-owned, read-only fantasy tools. It binds to
// loopback, requires a per-server bearer token, and serves an immutable tool
// snapshot that the provider replaces before each turn.
export class LocalMcpToolServer {
  private tools = new Map<string, AiTool>();
  private toolCalls = 0;
  private readonly configFiles = new Set<McpConfigFile>();
  private readonly expectedAuthorization: Buffer;

  private constructor(private readonly server: Server, readonly url: string, private readonly token: string) {
    this.expectedAuthorization = Buffer.from(`Bearer ${token}`);
  }

  static async start(): Promise<LocalMcpToolServer> {
    const token = randomBytes(32).toString("hex");
    let instance: LocalMcpToolServer | undefined;
    const server = createServer((request, response) => {
      void instance?.handle(request, response).catch(() => {
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
    });
    const { port } = server.address() as AddressInfo;
    instance = new LocalMcpToolServer(server, `http://127.0.0.1:${port}/mcp`, token);
    return instance;
  }

  setTools(tools: AiTool[]): void {
    this.tools = new Map(tools.map((tool) => [tool.definition.name, tool]));
    this.toolCalls = 0;
  }

  writeConfigFile(): string {
    const file = writeMcpConfigFile({ mcpServers: { [MCP_SERVER_NAME]: { type: "http", url: this.url, headers: this.headers() } } });
    this.configFiles.add(file);
    return file.path;
  }

  // Antigravity reads `serverUrl` from a workspace config. The caller owns the
  // workspace and removes the file with it.
  writeAntigravityConfigFile(filePath: string): void {
    const config = { mcpServers: { [MCP_SERVER_NAME]: { serverUrl: this.url, headers: this.headers() } } };
    writeFileSync(filePath, JSON.stringify(config), { mode: 0o600, flag: "wx" });
  }

  removeConfigFiles(): void {
    for (const file of this.configFiles) file.remove();
    this.configFiles.clear();
  }

  async closeServer(): Promise<void> {
    this.tools.clear();
    if (!this.server.listening) return;
    const closed = new Promise<void>((resolve) => this.server.close(() => resolve()));
    this.server.closeAllConnections();
    await closed;
  }

  async close(): Promise<void> {
    this.removeConfigFiles();
    await this.closeServer();
  }

  private headers() {
    return { Authorization: `Bearer ${this.token}` };
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (new URL(request.url ?? "/", "http://127.0.0.1").pathname !== "/mcp") return send(response, 404);
    if (request.method !== "POST") return send(response, 405, undefined, { Allow: "POST" });
    if (!this.authorized(request.headers.authorization)) return send(response, 401);

    const body = await readBody(request);
    if (body === null) return send(response, 413);
    let message: JsonRpcRequest;
    try {
      message = JSON.parse(body) as JsonRpcRequest;
    } catch {
      return send(response, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    }
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      return send(response, 400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } });
    }
    if (typeof message.method !== "string" || message.id === undefined || message.id === null) {
      return send(response, 202);
    }
    const id = message.id;
    const result = await this.dispatch(message.method, message.params);
    return send(response, 200, result === undefined
      ? { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } }
      : { jsonrpc: "2.0", id, result });
  }

  private async dispatch(method: string, params: unknown): Promise<unknown> {
    if (method === "initialize") {
      const requested = field(params, "protocolVersion");
      return {
        protocolVersion: typeof requested === "string" && PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: MCP_SERVER_NAME, version: "1.0.0" },
      };
    }
    if (method === "ping") return {};
    if (method === "tools/list") {
      return { tools: [...this.tools.values()].map(({ definition }) => ({
        name: definition.name, description: definition.description, inputSchema: definition.inputSchema,
      })) };
    }
    if (method === "tools/call") return this.callTool(field(params, "name"), field(params, "arguments"));
    return undefined;
  }

  private async callTool(name: unknown, args: unknown): Promise<ToolResult> {
    if (++this.toolCalls > MAX_TOOL_CALLS_PER_TURN) {
      return toolError("Draft tool-call limit reached. Finish the recommendation using existing evidence.");
    }
    const tool = typeof name === "string" ? this.tools.get(name) : undefined;
    if (!tool) return toolError("Unknown or unavailable draft tool.");
    try {
      return { content: [{ type: "text", text: JSON.stringify(await tool.execute(args ?? {})) }] };
    } catch {
      return toolError("The draft tool rejected those arguments.");
    }
  }

  private authorized(header: string | undefined): boolean {
    if (!header) return false;
    const actual = Buffer.from(header);
    return actual.length === this.expectedAuthorization.length && timingSafeEqual(actual, this.expectedAuthorization);
  }
}

function toolError(message: string): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify({ error: message }) }], isError: true };
}

function field(value: unknown, key: string): unknown {
  return value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;
}

async function readBody(request: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function send(response: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}): void {
  if (body === undefined) {
    response.writeHead(status, headers).end();
    return;
  }
  response.writeHead(status, { ...headers, "Content-Type": "application/json" }).end(JSON.stringify(body));
}
