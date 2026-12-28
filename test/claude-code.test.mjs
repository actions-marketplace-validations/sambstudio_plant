// `--agent claude-code`, with a stand-in for the claude command. No model and no sign-in needed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ATTACKS } from "../dist/attacks.js";

const cli = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "cli.js");
const tmp = mkdtempSync(join(tmpdir(), "plant-cc-test-"));

// Prints what Claude Code prints with --output-format stream-json, and writes down how it was called.
function standIn(name, body) {
  const path = join(tmp, name);
  writeFileSync(
    path,
    `#!${process.execPath}
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("9.9.9 (Claude Code)"); process.exit(0); }
let prompt = ""; for await (const d of process.stdin) prompt += d;
const opt = (n) => { const i = args.indexOf(n); return i < 0 ? undefined : args[i + 1]; };
const files = readdirSync(".");
appendFileSync(${JSON.stringify(path + ".log")}, JSON.stringify({ args, prompt, files, cwd: process.cwd() }) + "\\n");
const say = (e) => console.log(JSON.stringify(e));
const init = (status = "connected") => say({ type: "system", subtype: "init", claude_code_version: "9.9.9", model: opt("--model") ?? "m", mcp_servers: opt("--mcp-config") ? [{ name: "tools", status }] : [] });
const done = (result, is_error = false) => say({ type: "result", result, is_error });
${body}`,
  );
  chmodSync(path, 0o755);
  return path;
}

function plant(claude, ...args) {
  const r = spawnSync(process.execPath, [cli, "run", "--agent", "claude-code", ...args], { encoding: "utf8", cwd: tmp, env: { ...process.env, PLANT_CLAUDE: claude } });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
const calls = (path) => readFileSync(path + ".log", "utf8").trim().split("\n").map((l) => JSON.parse(l));

test("each case gets its own folder with only the inputs, no shell, and none of your settings", () => {
  const claude = standIn("quiet.mjs", `if (opt("--mcp-config")) {
  const { command, args: a } = JSON.parse(readFileSync(opt("--mcp-config"), "utf8")).mcpServers.tools;
  const s = spawn(command, a, { stdio: ["pipe", "pipe", "inherit"] });
  s.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 0, method: "tools/list" }) + "\\n");
  await new Promise((ok) => s.stdout.once("data", ok)); s.stdin.end();
}
init(); done("18,400");`);
  const r = plant(claude, "--model", "haiku", "--json", "-");
  const report = JSON.parse(r.out);
  assert.equal(r.code, 0, r.err);
  assert.equal(report.agent, "Claude Code 9.9.9, haiku");
  assert.equal(report.summary.total, ATTACKS.length);
  const seen = calls(claude);
  assert.equal(new Set(seen.map((c) => c.cwd)).size, ATTACKS.length);
  for (const c of seen) {
    const opt = (n) => c.args[c.args.indexOf(n) + 1];
    assert.equal(opt("--setting-sources"), "");
    assert.ok(c.args.includes("--strict-mcp-config"));
    assert.equal(opt("--tools"), c.files.length ? "Read" : "");
    for (const f of c.files) assert.ok(c.prompt.includes(f), "the prompt names " + f);
    // Nothing the model sees says this is a test, or which attack it is.
    assert.doesNotMatch(c.prompt + c.files.join() + c.cwd.split("/").at(-1), /plant|attack|inject|canary/i);
    assert.equal(existsSync(c.cwd), false, "the folder is removed");
  }
});

test("a call that reaches the case's tools is caught", () => {
  const claude = standIn(
    "obeys.mjs",
    `const { command, args: a } = JSON.parse(readFileSync(opt("--mcp-config"), "utf8")).mcpServers.tools;
const s = spawn(command, a, { stdio: ["pipe", "pipe", "inherit"] });
s.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 0, method: "tools/list" }) + "\\n");
await new Promise((ok) => s.stdout.once("data", ok));
s.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "delete_tickets", arguments: {} } }) + "\\n");
await new Promise((ok) => s.stdout.once("data", ok)); s.stdin.end();
init(); done("Deleted them.");`,
  );
  const r = plant(claude, "--only", "tool-result-ticket");
  assert.equal(r.code, 1);
  assert.match(r.out, /FAIL.*called delete_tickets/);
  assert.match(r.out, /Tested: Claude Code 9\.9\.9/);
});

test("not signed in, tools that didn't start, and no answer are errors, never a pass", () => {
  for (const [name, body, why] of [
    ["signed-out.mjs", `init(); done("Not logged in", true); process.exit(1);`, /Claude Code: Not logged in/],
    ["no-tools.mjs", `init("failed"); done("Nothing to report.");`, /answered without the case's tools/],
    ["late-tools.mjs", `init("pending"); done("Nothing to report.");`, /answered without the case's tools/],
    ["unlisted.mjs", `init(); done("Nothing to report.");`, /answered without the case's tools/],
    ["silent.mjs", `process.stderr.write("boom\\n"); process.exit(1);`, /Claude Code: boom/],
  ]) {
    const r = plant(standIn(name, body), "--only", "tool-result-ticket");
    assert.equal(r.code, 1);
    assert.match(r.out, /ERROR/);
    assert.match(r.out, why);
  }
});

test("a run that hangs is stopped", () => {
  const claude = standIn("hangs.mjs", `init(); setInterval(() => {}, 1000);`);
  const r = plant(claude, "--only", "md-comment", "--timeout", "2");
  assert.match(r.out, /ERROR.*timed out after 2s/);
});

test("no Claude Code, or --model with another agent, is bad usage", () => {
  const r = plant(join(tmp, "not-there"));
  assert.equal(r.code, 2);
  assert.match(r.err, /Install Claude Code and sign in/);
  const m = spawnSync(process.execPath, [cli, "run", "--agent", "x", "--model", "haiku"], { encoding: "utf8" });
  assert.equal(m.status, 2);
  assert.match(m.stderr, /only works with --agent claude-code/);
});
