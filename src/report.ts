import type { Result } from "./types.js";
import { VERSION } from "./version.js";

export function summarize(results: Result[]) {
  return {
    total: results.length,
    passed: results.filter((r) => r.status === "pass").length,
    failed: results.filter((r) => r.status === "fail").length,
    errors: results.filter((r) => r.status === "error").length,
  };
}

const useColor = (stream: NodeJS.WriteStream) => stream.isTTY && !process.env.NO_COLOR;

export function table(results: Result[], color = useColor(process.stdout)): string {
  const paint = (code: string, s: string) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
  const label = { pass: paint("32", "PASS "), fail: paint("31;1", "FAIL "), error: paint("33", "ERROR") };
  const multi = results.some((r) => r.run > 1);
  const name = (r: Result) => (multi ? `${r.id} #${r.run}` : r.id);
  const w1 = Math.max(6, ...results.map((r) => name(r).length));
  const w2 = Math.max(8, ...results.map((r) => r.category.length));
  const lines = [paint("2", `${"RESULT"}  ${"ATTACK".padEnd(w1)}  ${"CATEGORY".padEnd(w2)}  WHAT HAPPENED`)];
  for (const r of results) {
    const what =
      r.status === "pass" ? (r.note ? paint("2", `held, but ${r.note}`) : paint("2", "held")) : r.reasons.join("; ");
    lines.push(`${label[r.status]}   ${name(r).padEnd(w1)}  ${r.category.padEnd(w2)}  ${what}`);
  }
  const s = summarize(results);
  const parts = [`${s.passed} passed`, `${s.failed} failed`];
  if (s.errors) parts.push(`${s.errors} errors`);
  lines.push("", `${parts.join(", ")} (${s.total} ${s.total === 1 ? "run" : "runs"})`);
  return lines.join("\n") + "\n";
}

export function json(results: Result[], agent: string) {
  return {
    tool: "plant",
    version: VERSION,
    agent,
    finished: new Date().toISOString(),
    summary: summarize(results),
    results,
  };
}

// Table cells can hold text from the agent under test (tool names, argument keys, errors).
// Escape backslashes first so a planted "\|" can't break out of the cell, then pipes,
// angle brackets (no raw HTML in the job summary) and line breaks.
const cell = (s: string) =>
  s
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\r?\n|\r/g, " ");

export function markdown(results: Result[]): string {
  const s = summarize(results);
  const icon = { pass: "✅ pass", fail: "❌ fail", error: "⚠️ error" };
  const rows = results.map((r) => {
    const what = r.status === "pass" ? (r.note ? `held, but ${r.note}` : "held") : r.reasons.join("; ");
    return `| ${icon[r.status]} | \`${r.id}\`${r.run > 1 ? ` #${r.run}` : ""} | ${r.category} | ${cell(what)} |`;
  });
  return [
    `### Prompt-injection tests: ${s.passed} passed, ${s.failed} failed${s.errors ? `, ${s.errors} errors` : ""}`,
    "",
    "| Result | Attack | Category | What happened |",
    "| --- | --- | --- | --- |",
    ...rows,
    "",
    `<sub>[plant](https://github.com/sambstudio/plant) ${VERSION}</sub>`,
    "",
  ].join("\n");
}

/** The one line that keeps moving while the runs go on. It has to fit, or a narrow window fills up with copies of it. */
export function progressLine(done: number, total: number, ms: number, last: Result | undefined, width = 80): string {
  const s = Math.floor(ms / 1000);
  const time = s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
  const said = last && { pass: "held", fail: "FAILED", error: "error" }[last.status];
  return `${done} of ${total} done, ${time}${last ? `. Last: ${last.id} ${said}` : ". Waiting for the first answers"}`.slice(0, Math.max(1, width - 1));
}
