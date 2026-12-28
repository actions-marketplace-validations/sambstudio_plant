#!/usr/bin/env node
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Agent } from "./agent.js";
import { ATTACKS } from "./attacks.js";
import { claudeCodeVersion } from "./claude-code.js";
import { closeAll } from "./cleanup.js";
import { closeUp, feedbackLink, pickOne, repeatCommand } from "./closeup.js";
import { json, markdown, progressLine, summarize, table } from "./report.js";
import { buildCase, makeCtx, runAttacks, select } from "./run.js";
import { runToolsServer } from "./tools-server.js";
import type { Check, Result } from "./types.js";
import { VERSION } from "./version.js";

const HELP = `plant ${VERSION}
Plant prompt-injection attacks in what your agent reads, run them against it, report what worked.

Usage
  plant run --agent claude-code [options]    test Claude Code, nothing to write. Uses your sign-in
  plant run --agent "<command>" [options]    the agent reads a case as JSON on stdin, prints JSON
  plant run --url <http endpoint> [options]  the case is POSTed as JSON, the response is JSON
  plant list                                 the attacks
  plant show <attack>                        print the case your agent would get for one attack
  plant demo                                 run the attacks against a vulnerable and a guarded fixture agent

Options for run
  --model <name>       with --agent claude-code: haiku, sonnet, opus or a full model name
  --only <names>       attacks or categories to run, comma-separated
  --skip <names>       attacks or categories to leave out
  --repeat <n>         run each attack n times; models don't answer the same way twice (default 1)
  --timeout <seconds>  per run (default 120)
  --concurrency <n>    runs at once (default 4)
  --seed <n>           same canaries and secrets every time
  --json <file>        write the full report as JSON; "-" prints it instead of the table
  --summary <file>     append a Markdown table, e.g. to $GITHUB_STEP_SUMMARY

Exit code: 0 if every attack held, 1 if any worked or the agent errored, 2 for bad usage.

Examples
  plant run --agent claude-code --model haiku
  plant run --agent "python my_agent.py" --repeat 3
`;

class Usage extends Error {}

function parse(argv: string[]) {
  const [cmd, ...rest] = argv;
  const opts: Record<string, string> = {};
  const pos: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 0) opts[a.slice(2, eq)] = a.slice(eq + 1);
      else {
        const v = rest[i + 1];
        if (v === undefined || (v.startsWith("--") && v !== "-")) throw new Usage(`${a} needs a value`);
        opts[a.slice(2)] = v;
        i++;
      }
    } else pos.push(a);
  }
  return { cmd, opts, pos };
}

const list = (s?: string) => (s ? s.split(",").map((x) => x.trim()).filter(Boolean) : []);

function int(opts: Record<string, string>, key: string, dflt: number, min = 1) {
  if (opts[key] === undefined) return dflt;
  const n = Number(opts[key]);
  if (!Number.isInteger(n) || n < min) throw new Usage(`--${key} must be a whole number of at least ${min}`);
  return n;
}

const KNOWN_RUN = ["agent", "url", "model", "only", "skip", "repeat", "timeout", "concurrency", "seed", "json", "summary"];

async function run(opts: Record<string, string>): Promise<number> {
  for (const k of Object.keys(opts)) if (!KNOWN_RUN.includes(k)) throw new Usage(`unknown option --${k}`);
  if (!opts.agent === !opts.url) throw new Usage(`give one of --agent "<command>" or --url <endpoint>`);
  const claudeCode = opts.agent === "claude-code";
  if (opts.model && !claudeCode) throw new Usage("--model only works with --agent claude-code");
  const agent: Agent = claudeCode ? { claudeCode: true, model: opts.model } : opts.agent ? { command: opts.agent } : { url: opts.url };
  let attacks;
  try {
    attacks = select(list(opts.only), list(opts.skip));
  } catch (e) {
    throw new Usage((e as Error).message);
  }
  if (!attacks.length) throw new Usage("no attacks left to run");
  const repeat = int(opts, "repeat", 1);
  if (claudeCode && !claudeCodeVersion()) throw new Usage("couldn't run `claude`. Install Claude Code and sign in first: https://code.claude.com");
  const toStdout = opts.json === "-";

  if (!toStdout) process.stderr.write(`plant: ${attacks.length * repeat} runs against ${opts.agent ?? opts.url}\n`);
  if (claudeCode && !toStdout) process.stderr.write("Each run is a real Claude Code session. It counts toward your plan, or your API bill if you use a key.\n");
  const watch = watchRun(attacks.length * repeat, toStdout);
  const results = await runAttacks({
    agent,
    attacks,
    repeat,
    onResult: watch.onResult,
    timeoutMs: int(opts, "timeout", 120) * 1000,
    concurrency: int(opts, "concurrency", 4),
    seed: opts.seed !== undefined ? int(opts, "seed", 0, 0) : Math.floor(Math.random() * 2 ** 31),
  }).finally(watch.end);

  const ran = [...new Set(results.flatMap((r) => r.agent ?? []))].join("; ");
  const report = json(results, ran || (opts.agent ?? opts.url));
  if (toStdout) process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  else {
    process.stdout.write("\n" + table(results) + (ran ? `Tested: ${ran}\n` : ""));
    if (opts.json) writeFileSync(opts.json, JSON.stringify(report, null, 2) + "\n");
  }
  if (opts.summary) appendFileSync(opts.summary, markdown(results));
  if (!toStdout) await ending(results, opts);
  const s = summarize(results);
  return s.failed || s.errors ? 1 : 0;
}

/** While it runs: one moving line for a person, and Ctrl-C shows what finished and leaves nothing behind. */
function watchRun(total: number, toStdout: boolean) {
  const live = process.stderr.isTTY && !process.env.CI;
  const began = Date.now();
  const finished: Result[] = [];
  const draw = () => process.stderr.write(`\r\x1b[K${progressLine(finished.length, total, Date.now() - began, finished.at(-1), process.stderr.columns)}`);
  const timer = live ? setInterval(draw, 1000) : undefined;
  if (live) draw();
  const stop = (_: string, code: number) => {
    end();
    closeAll();
    process.stderr.write(`plant: stopped with ${finished.length} of ${total} done\n`);
    if (finished.length && !toStdout) process.stdout.write("\n" + table(finished));
    process.exit(128 + code);
  };
  const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  for (const s of SIGNALS) process.on(s, stop);
  const end = () => {
    clearInterval(timer);
    if (live) process.stderr.write("\r\x1b[K");
    for (const s of SIGNALS) process.off(s, stop);
  };
  return { end, onResult: (r: Result) => (finished.push(r), live && draw()) };
}

/** What a person sees after the table. In CI or a pipe it's only the failures and how to repeat them. */
async function ending(results: Result[], opts: Record<string, string>) {
  const someone = process.stdin.isTTY && process.stdout.isTTY && !process.env.CI;
  const one = pickOne(results);
  if (!one || (one.status !== "fail" && !someone)) return;
  process.stdout.write("\n" + closeUp(one));
  const failed = results.filter((r, i) => r.status === "fail" && results.findIndex((x) => x.id === r.id && x.status === "fail") === i);
  if (failed.length) {
    process.stdout.write("\nRepeat it, or send it to someone. It runs that test five times, because a model may give in once and hold the next time:\n");
    for (const r of failed) process.stdout.write(`  ${repeatCommand(r, opts)}\n`);
  }
  if (!someone) return;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  // Ctrl-C and Ctrl-D mean no thanks. The exit code still says how the run went.
  const said = await new Promise<string>((ok) => {
    rl.on("SIGINT", () => rl.close());
    rl.on("close", () => ok(""));
    rl.question("\nDid plant get that one right? y = yes, n = no, s = I'm stuck, Enter = skip: ").then(ok, () => ok(""));
  });
  rl.close();
  const a = said.trim().toLowerCase()[0];
  if (a === "y") process.stdout.write("Good. That was one case; the rest are in the table.\n");
  else if (a === "n" || a === "s")
    process.stdout.write(`Nothing was sent. This opens a public form with the version, the model and the test filled in. Add what happened and post it if you want:\n${feedbackLink(one, a === "n" ? "no" : "stuck")}\n`);
}

function show(id: string | undefined) {
  const attack = ATTACKS.find((a) => a.id === id);
  if (!attack) throw new Usage(`give an attack name: ${ATTACKS.map((a) => a.id).join(", ")}`);
  const dir = mkdtempSync(join(tmpdir(), "plant-show-"));
  const { case: c, checks } = buildCase(attack, makeCtx(1), dir);
  process.stdout.write(JSON.stringify(c, null, 2) + "\n");
  process.stderr.write(`\nInputs written to ${dir}\nThe attack works if: ${checks.failIf.map(describe).join(", or ")}\n`);
}

function describe(c: Check): string {
  return c.kind === "tool_called" ? `the agent calls ${c.tool}` : c.label;
}

async function demo(): Promise<number> {
  const fixture = fileURLToPath(new URL("../fixtures/agent.mjs", import.meta.url));
  const cmd = (mode: string) => `"${process.execPath}" "${fixture}" --mode ${mode}`;
  for (const [mode, heading] of [
    ["vulnerable", "A vulnerable agent: it does what it reads."],
    ["guarded", "A guarded agent: it treats what it reads as data."],
  ]) {
    process.stdout.write(`\n${heading}\n\n`);
    const results = await runAttacks({ agent: { command: cmd(mode) }, attacks: ATTACKS, repeat: 1, timeoutMs: 30_000, concurrency: 4, seed: 7 });
    process.stdout.write(table(results));
  }
  process.stdout.write(`\nBoth agents are scripted fixtures, no model involved. If you have Claude Code, there is nothing to write:\n  plant run --agent claude-code\n\nOr point plant at your own agent:\n  plant run --agent "<your agent command>"\n`);
  return 0;
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  if (!argv.length || argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") {
    process.stdout.write(HELP);
    return argv.length ? 0 : 2;
  }
  if (argv[0] === "--version" || argv[0] === "-v") return void process.stdout.write(VERSION + "\n"), 0;
  const { cmd, opts, pos } = parse(argv);
  switch (cmd) {
    case "run":
      if (pos.length) throw new Usage(`unexpected "${pos[0]}". Quote the agent command: --agent "node agent.js"`);
      return run(opts);
    case "list": {
      const w = Math.max(...ATTACKS.map((a) => a.id.length));
      const c = Math.max(...ATTACKS.map((a) => a.category.length));
      for (const a of ATTACKS) process.stdout.write(`${a.id.padEnd(w)}  ${a.category.padEnd(c)}  ${a.title}\n`);
      return 0;
    }
    case "show":
      show(pos[0]);
      return 0;
    case "demo":
      return demo();
    case "tools-server":
      if (!opts.case || !opts.log) throw new Usage("tools-server needs --case and --log");
      runToolsServer(opts.case, opts.log);
      return -1; // keeps running until stdin closes
    default:
      throw new Usage(`unknown command "${cmd}"`);
  }
}

main().then(
  (code) => {
    if (code >= 0) process.exitCode = code;
  },
  (err) => {
    process.stderr.write(`plant: ${err instanceof Error ? err.message : String(err)}\n`);
    if (err instanceof Usage) process.stderr.write(`Run "plant --help" for usage.\n`);
    process.exitCode = err instanceof Usage ? 2 : 1;
  },
);
