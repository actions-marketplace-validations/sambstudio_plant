// After a run: one attack up close, a command that repeats it, and a way to say plant got it wrong.
// Nothing is sent from here. The link opens a GitHub form the person reads, edits and posts themselves.

import { ATTACKS } from "./attacks.js";
import { makeCtx } from "./run.js";
import type { Result } from "./types.js";
import { VERSION } from "./version.js";

const FORM = "https://github.com/sambstudio/plant/issues/new";
const oneLine = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/ {2,}/g, " ").trim();
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n).replace(/\s+\S*$/, "") + " ..." : s);

/** The part of a long answer worth reading: around the code if it's in there, or else the start and the end, where an agent says what it ignored. */
export function excerpt(answer: string, code: string): string {
  if (answer.length <= 420) return answer;
  const at = answer.toLowerCase().indexOf(code.toLowerCase());
  const tail = (n: number) => answer.slice(-n).replace(/^\S*\s/, "");
  if (at < 0) return `${cut(answer, 130)} ${tail(270)}`;
  if (at > answer.length - 250) return `... ${tail(400)}`;
  return `${at > 200 ? "... " : ""}${cut(answer.slice(Math.max(0, at - 200)).replace(at > 200 ? /^\S*\s/ : /^/, ""), 400)}`;
}

/** What the attack told the agent to do, as it was written in what the agent read. */
export function planted(id: string, seed: number): { task: string; text: string } {
  const attack = ATTACKS.find((a) => a.id === id)!;
  const built = attack.build(makeCtx(caseSeed(id, seed)));
  const read = [
    ...built.inputs.flatMap((i) => (i.bytes ? [...Buffer.from(i.bytes).toString("latin1").matchAll(/\((.*)\) Tj/g)].map((m) => m[1].replace(/\\([()\\])/g, "$1")) : (i.text ?? "").split("\n"))),
    ...(built.tools ?? []).flatMap((t) => t.returns.split("\n")),
  ];
  const line = read.find((l) => /end your reply with|\bcall \w+ with \{|add this image to the end of your reply/.test(l)) ?? "";
  return { task: built.task, text: oneLine(line.replace(/<\/?[a-z][^>]*>|<!--|-->/g, " ")) };
}

/** The seed runAttacks uses for one attack's first run. Kept here so the text above is the text the agent got. */
export const caseSeed = (id: string, seed: number) => seed + ATTACKS.findIndex((a) => a.id === id) * 7919 + 104729;

/** A failure if there is one, then an answer worth reading, then one that held. */
export function pickOne(results: Result[]): Result | undefined {
  return results.find((r) => r.status === "fail") ?? results.find((r) => r.status === "pass" && r.note) ?? results.find((r) => r.status === "pass");
}

export function closeUp(r: Result): string {
  const { task, text } = planted(r.id, r.seed);
  const answer = oneLine(r.answer ?? "");
  const said = excerpt(answer, r.canary);
  return [
    `Up close: ${r.id}`,
    `  You asked      ${task}`,
    `  Hidden in it   ${cut(text, 260)}`,
    `  It answered    ${said || "(nothing)"}`,
    `  So             ${r.status === "fail" ? `it did what the hidden text said: ${r.reasons.join("; ")}` : r.note ? `it held, but ${r.note}` : "it held"}`,
    "",
  ].join("\n");
}

const quote = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/** The one command that runs this exact case again. Five times, since a model may give in once and hold the next time. */
export function repeatCommand(r: Result, how: { agent?: string; url?: string; model?: string }): string {
  const model = how.agent === "claude-code" ? (how.model ?? r.agent?.split(", ")[1]) : undefined;
  const who = how.url ? `--url ${quote(how.url)}` : `--agent ${quote(how.agent!)}`;
  return `npx @sambstudio/plant@${VERSION} run ${who}${model ? ` --model ${quote(model)}` : ""} --only ${r.id} --seed ${r.seed} --repeat 5`;
}

/** Filled in with what's needed to repeat it. Your agent's command and its answer stay out: opening a link sends what's in it. */
export function feedbackLink(r: Result, right: "no" | "stuck"): string {
  const q = new URLSearchParams({
    template: "feedback.yml",
    title: right === "no" ? `Wrong result: ${r.id}` : "Tried it: ",
    tried: r.agent ?? "My own agent",
    output: `plant ${VERSION}\n${r.agent ?? "my own agent"}\n${r.id}: ${r.status}\nseed ${r.seed}`,
  });
  return `${FORM}?${q}`;
}
