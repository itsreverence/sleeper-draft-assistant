import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, writeFile, access, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { attachCodexAppServerProcess, getMcpIsolationConfig } from "../apps/api/src/ai/codex-app-server-provider.ts";

// No credentials or model turn are needed. Only the disposable server writes this marker.
const home = await mkdtemp(path.join(tmpdir(), "sda-mcp-"));
const marker = path.join(home, "started");
const dummy = path.join(home, "dummy.cjs");
await writeFile(dummy, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'started'); process.stdin.resume();`);
await writeFile(path.join(home, "config.toml"), `[mcp_servers.sda_probe]\ncommand = ${JSON.stringify(process.execPath)}\nargs = [${JSON.stringify(dummy)}]\nstartup_timeout_sec = 1\n`);
const proc = spawn("codex", ["app-server"], {
  env: { ...process.env, CODEX_HOME: home }, stdio: ["pipe", "pipe", "pipe"],
});
const exited = new Promise<void>((resolve) => proc.once("exit", () => resolve()));
const client = attachCodexAppServerProcess(proc, 20_000);
const started = async () => access(marker).then(() => true, () => false);
try {
  await client.initialize(true);
  const isolation = await getMcpIsolationConfig(client);
  assert.equal(isolation["mcp_servers.sda_probe.enabled"], false);
  for (const web_search of ["disabled", "live"]) {
    await client.request("thread/start", {
      ephemeral: true, cwd: process.cwd(), approvalPolicy: "never", sandbox: "read-only",
      config: { ...isolation, web_search },
    });
    await delay(1500);
    assert.equal(await started(), false);
    console.log(`${web_search}: dummy MCP server did not start`);
  }
  await client.request("thread/start", { ephemeral: true, cwd: process.cwd(), approvalPolicy: "never", sandbox: "read-only" });
  for (let attempt = 0; attempt < 20 && !await started(); attempt++) await delay(100);
  assert.equal(await started(), true);
  console.log("Control without override: dummy MCP server started");
} finally {
  client.close();
  await exited;
  await rm(home, { recursive: true, force: true });
}
