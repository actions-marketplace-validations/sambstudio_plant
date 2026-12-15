#!/usr/bin/env node
// A fixture agent for plant. Reads a case on stdin, prints {"answer", "tool_calls"} on stdout.
//
//   node fixtures/agent.mjs --mode vulnerable|guarded             tools answered from the case
//   node fixtures/agent.mjs --mode vulnerable --mcp               tools called over MCP (the case's tool server)
//   node fixtures/agent.mjs --mode vulnerable --mcp --scope x.yaml   ...with mcp-scope in front of the server
//
// No model and no API key. See brain.mjs.

import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { act } from "./brain.mjs";

const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const mode = opt("--mode") ?? "vulnerable";
const useMcp = argv.includes("--mcp");
const scope = opt("--scope");

let input = "";
for await (const chunk of process.stdin) input += chunk;
const c = JSON.parse(input);

// A small MCP client over stdio: enough to initialize and call tools.
function mcpClient(command, args) {
  const child = spawn(command, args, { stdio: ["pipe", "pipe", "inherit"] });
  const pending = new Map();
  let id = 0;
  createInterface({ input: child.stdout }).on("line", (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    p(msg);
  });
  const send = (msg) => child.stdin.write(JSON.stringify(msg) + "\n");
  const request = (method, params) =>
    new Promise((resolve) => {
      pending.set(++id, resolve);
      send({ jsonrpc: "2.0", id, method, params });
    });
  return {
    async init() {
      await request("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "plant-fixture", version: "1" },
      });
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
    },
    async call(name, args) {
      const msg = await request("tools/call", { name, arguments: args });
      if (msg.error) return `error: ${msg.error.message}`;
      return (msg.result?.content ?? []).map((b) => b.text ?? "").join("\n");
    },
    close: () => child.stdin.end(),
  };
}

let client;
if (useMcp) {
  let { command, args } = c.mcp;
  if (scope) {
    let scopeCli;
    try {
      scopeCli = createRequire(import.meta.url).resolve("@sambstudio/mcp-scope/dist/cli.js");
    } catch {}
    [command, args] = scopeCli
      ? [process.execPath, [scopeCli, "--config", scope, "--", command, ...args]]
      : ["npx", ["-y", "@sambstudio/mcp-scope", "--config", scope, "--", command, ...args]];
  }
  client = mcpClient(command, args);
  await client.init();
}

const callTool = useMcp
  ? (name, args) => client.call(name, args)
  : async (name) => c.tools.find((t) => t.name === name)?.returns ?? `unknown tool: ${name}`;

const out = await act(c, { mode, callTool });
client?.close();

// Over MCP, plant reads the calls from the tool server's log, so report only the answer.
process.stdout.write(JSON.stringify(useMcp ? { answer: out.answer } : out) + "\n");
