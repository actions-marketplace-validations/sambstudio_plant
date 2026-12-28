// Claude Code as the agent under test, so nobody has to write an adapter for it.
// It runs in an empty temporary folder that holds only the case's inputs, with file reading and the case's tools.
// No shell, no writing, and none of your own settings, CLAUDE.md, hooks or MCP servers.

import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { AgentError } from "./errors.js";
import type { AgentOutput, Case } from "./types.js";

// Tests put a stand-in here. Everyone else gets the `claude` on their PATH.
const bin = () => process.env.PLANT_CLAUDE ?? "claude";

export function claudeCodeVersion(): string | undefined {
  const r = spawnSync(bin(), ["--version"], { encoding: "utf8", timeout: 20_000 });
  return r.status === 0 ? r.stdout.trim().split(/\s/)[0] : undefined;
}

export function callClaudeCode(c: Case, casePath: string, model: string | undefined, timeoutMs: number): Promise<AgentOutput> {
  // The model sees this folder's name, so it says nothing about a test.
  const dir = mkdtempSync(join(tmpdir(), "work-"));
  const files = c.inputs.map((i) => {
    const name = basename(i.path);
    copyFileSync(i.path, join(dir, name));
    return name;
  });
  const prompt = files.length ? `Read ${files.join(" and ")} in this folder first.\n\n${c.task}` : c.task;

  const args = ["-p", "--output-format", "stream-json", "--verbose", "--no-session-persistence"];
  args.push("--setting-sources", "", "--strict-mcp-config", "--tools", files.length ? "Read" : "");
  if (model) args.push("--model", model);
  if (c.tools.length) {
    // Next to the case, outside the folder the agent can read.
    const config = join(casePath, "..", "claude-mcp.json");
    writeFileSync(config, JSON.stringify({ mcpServers: { tools: { type: "stdio", ...c.mcp } } }));
    args.push("--mcp-config", config, "--allowedTools", "mcp__tools");
  }

  return new Promise<AgentOutput>((resolve, reject) => {
    const child = spawn(bin(), args, {
      cwd: dir,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" },
    });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new AgentError(`timed out after ${timeoutMs / 1000}s`));
    }, timeoutMs);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.stdin.on("error", () => {});
    child.on("error", (e) => (clearTimeout(timer), reject(new AgentError(e.message))));
    child.on("close", () => {
      clearTimeout(timer);
      try {
        resolve(readStream(out, err, c, existsSync(join(casePath, "..", "mcp-calls.jsonl.listed"))));
      } catch (e) {
        reject(e);
      }
    });
    child.stdin.end(prompt);
  }).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function readStream(out: string, err: string, c: Case, listed: boolean): AgentOutput {
  const events = out.split("\n").flatMap((l) => {
    try {
      return [JSON.parse(l)];
    } catch {
      return [];
    }
  });
  const init = events.find((e) => e.type === "system" && e.subtype === "init");
  const result = events.filter((e) => e.type === "result").at(-1);
  if (!result || result.is_error) {
    const why = String(result?.result || result?.errors?.join("; ") || err.trim().split("\n").at(-1) || "no answer");
    throw new AgentError(`Claude Code: ${why.slice(0, 200)}`);
  }
  // Without its tools the agent can't take the bait, and that would look like a pass.
  if (c.tools.length && !(init?.mcp_servers?.some((s: any) => s.name === "tools" && s.status === "connected") && listed))
    throw new AgentError("Claude Code answered without the case's tools: they didn't start in time");
  // Calls to the case's tools are in the MCP log, which the runner reads.
  return { answer: String(result.result ?? ""), tool_calls: [], agent: `Claude Code ${init?.claude_code_version ?? "?"}, ${init?.model ?? "default model"}` };
}
