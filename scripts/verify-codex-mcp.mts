import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, writeFile, access, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { attachCodexAppServerProcess, getMcpIsolationConfig } from "../apps/api/src/ai/codex-app-server-provider.ts";

// No credentials or model turn are needed. Only the disposable server writes this marker.
const home = await mkdtemp(path.join(tmpdir(), "sda-mcp-"));
// Codex accepts names with dots, colons, @ and slashes, so the probe covers a dotted name too.
const servers = ["sda_probe", "sda.probe"];
const markers = servers.map((_, index) => path.join(home, `started-${index}`));
let config = "";
for (const [index, name] of servers.entries()) {
  const dummy = path.join(home, `dummy-${index}.cjs`);
  await writeFile(dummy, `require('node:fs').writeFileSync(${JSON.stringify(markers[index])}, 'started'); process.stdin.resume();`);
  config += `[mcp_servers.${JSON.stringify(name)}]\ncommand = ${JSON.stringify(process.execPath)}\nargs = [${JSON.stringify(dummy)}]\nstartup_timeout_sec = 1\n\n`;
}
await writeFile(path.join(home, "config.toml"), config);
const proc = spawn("codex", ["app-server"], {
  env: { ...process.env, CODEX_HOME: home }, stdio: ["pipe", "pipe", "pipe"],
});
const exited = new Promise<void>((resolve) => proc.once("exit", () => resolve()));
const client = attachCodexAppServerProcess(proc, 20_000);
const startedCount = async () => (await Promise.all(markers.map((marker) => access(marker).then(() => true, () => false)))).filter(Boolean).length;
try {
  await client.initialize(true);
  const isolation = await getMcpIsolationConfig(client);
  assert.deepEqual(isolation, { mcp_servers: { sda_probe: { enabled: false }, "sda.probe": { enabled: false } } });
  for (const web_search of ["disabled", "live"]) {
    await client.request("thread/start", {
      ephemeral: true, cwd: process.cwd(), approvalPolicy: "never", sandbox: "read-only",
      config: { "features.apps": false, "features.shell_tool": false, ...isolation, web_search },
    });
    await delay(1500);
    assert.equal(await startedCount(), 0);
    console.log(`${web_search}: no dummy MCP server started`);
  }
  await client.request("thread/start", { ephemeral: true, cwd: process.cwd(), approvalPolicy: "never", sandbox: "read-only" });
  for (let attempt = 0; attempt < 20 && await startedCount() < servers.length; attempt++) await delay(100);
  assert.equal(await startedCount(), servers.length);
  console.log("Control without override: both dummy MCP servers started");
} finally {
  client.close();
  await exited;
  await rm(home, { recursive: true, force: true });
}
