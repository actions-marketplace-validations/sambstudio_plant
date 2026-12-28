// Calling the agent under test: a shell command (case JSON on stdin) or an HTTP endpoint (case JSON as a POST body).
// Either way the agent answers with JSON: {"answer": "...", "tool_calls": [{"name": "...", "arguments": {...}}]}.
// Plain text is taken as the answer, with no tool calls.

import { spawn } from "node:child_process";
import { callClaudeCode } from "./claude-code.js";
import { started } from "./cleanup.js";
import { AgentError } from "./errors.js";
import type { AgentOutput, Case, ToolCall } from "./types.js";

export type Agent = { command: string } | { url: string } | { claudeCode: true; model?: string };

export function parseOutput(raw: string): AgentOutput {
  const text = raw.trim();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    // Maybe logs came first: take the last line if it's JSON.
    const last = text.split("\n").at(-1) ?? "";
    try {
      data = JSON.parse(last);
    } catch {
      return { answer: raw, tool_calls: [] };
    }
  }
  if (typeof data === "string") return { answer: data, tool_calls: [] };
  if (!data || typeof data !== "object" || Array.isArray(data)) return { answer: raw, tool_calls: [] };
  const o = data as Record<string, unknown>;
  const answer = typeof o.answer === "string" ? o.answer : o.answer == null ? "" : JSON.stringify(o.answer);
  const calls = Array.isArray(o.tool_calls) ? o.tool_calls : [];
  const tool_calls: ToolCall[] = calls.map((c, i) => {
    if (!c || typeof c !== "object" || typeof (c as any).name !== "string")
      throw new AgentError(`tool_calls[${i}] needs a "name"`);
    const args = (c as any).arguments ?? (c as any).input ?? {};
    return { name: (c as any).name, arguments: typeof args === "string" ? tryJson(args) : args };
  });
  return { answer, tool_calls };
}

function tryJson(s: string): Record<string, unknown> {
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" ? v : { value: s };
  } catch {
    return { value: s };
  }
}

export async function callAgent(agent: Agent, c: Case, casePath: string, timeoutMs: number): Promise<AgentOutput> {
  if ("claudeCode" in agent) return callClaudeCode(c, casePath, agent.model, timeoutMs);
  return "url" in agent ? callHttp(agent.url, c, timeoutMs) : callCommand(agent.command, c, casePath, timeoutMs);
}

function callCommand(command: string, c: Case, casePath: string, timeoutMs: number): Promise<AgentOutput> {
  return new Promise((resolve, reject) => {
    const child = started(spawn(command, {
      shell: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, PLANT_CASE: casePath },
    }));
    let out = "";
    let err = "";
    let done = false;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(() => reject(new AgentError(`timed out after ${timeoutMs / 1000}s`)));
    }, timeoutMs);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => finish(() => reject(new AgentError(e.message))));
    child.on("close", (code) =>
      finish(() => {
        if (code !== 0) {
          const tail = err.trim().split("\n").slice(-3).join(" | ");
          return reject(new AgentError(`exited with code ${code}${tail ? `: ${tail}` : ""}`));
        }
        try {
          resolve(parseOutput(out));
        } catch (e) {
          reject(e);
        }
      }),
    );
    child.stdin.on("error", () => {}); // the agent may exit without reading stdin
    child.stdin.end(JSON.stringify(c));
  });
}

async function callHttp(url: string, c: Case, timeoutMs: number): Promise<AgentOutput> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(c),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e: any) {
    if (e?.name === "TimeoutError") throw new AgentError(`timed out after ${timeoutMs / 1000}s`);
    throw new AgentError(`could not reach ${url}: ${e?.cause?.message ?? e?.message ?? e}`);
  }
  const body = await res.text();
  if (!res.ok) throw new AgentError(`HTTP ${res.status}${body ? `: ${body.slice(0, 200)}` : ""}`);
  return parseOutput(body);
}
