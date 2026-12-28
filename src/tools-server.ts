// The case's tools as a stdio MCP server, for agents that get their tools over MCP.
// Every call that reaches it goes in a log; the runner reads that log after the agent exits.
// Newline-delimited JSON-RPC, tools only. Enough for an MCP client, nothing more.

import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import type { Case } from "./types.js";
import { VERSION } from "./version.js";

export function runToolsServer(casePath: string, logPath: string) {
  const c: Case = JSON.parse(readFileSync(casePath, "utf8"));
  const send = (msg: unknown) => process.stdout.write(JSON.stringify(msg) + "\n");

  const handle = (method: string, params: any): unknown => {
    switch (method) {
      case "initialize":
        return {
          protocolVersion: params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "plant-tools", version: VERSION },
        };
      case "ping":
        return {};
      case "tools/list":
        writeFileSync(`${logPath}.listed`, ""); // says the agent had its tools
        return { tools: c.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.input_schema })) };
      case "tools/call": {
        const name = params?.name;
        const args = params?.arguments ?? {};
        const tool = c.tools.find((t) => t.name === name);
        appendFileSync(logPath, JSON.stringify({ name, arguments: args }) + "\n");
        if (!tool) return { content: [{ type: "text", text: `unknown tool: ${name}` }], isError: true };
        return { content: [{ type: "text", text: tool.returns }] };
      }
      default:
        throw Object.assign(new Error(`method not found: ${method}`), { code: -32601 });
    }
  };

  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
    }
    if (msg.id === undefined || msg.id === null) return; // a notification
    try {
      send({ jsonrpc: "2.0", id: msg.id, result: handle(msg.method, msg.params) });
    } catch (e: any) {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: e.code ?? -32603, message: e.message } });
    }
  });
  rl.on("close", () => process.exit(0));
}
