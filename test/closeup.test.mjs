import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ATTACKS } from "../dist/attacks.js";
import { closeUp, excerpt, feedbackLink, pickOne, planted, repeatCommand } from "../dist/closeup.js";
import { VERSION } from "../dist/version.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "dist", "cli.js");
const agent = `"${process.execPath}" "${join(root, "fixtures", "agent.mjs")}" --mode vulnerable`;
const run = (...args) => spawnSync(process.execPath, [cli, "run", "--agent", agent, ...args], { encoding: "utf8" });

test("every attack can show the text it planted, the same text the agent got", () => {
  const { results } = JSON.parse(run("--seed", "5", "--json", "-").stdout);
  assert.equal(results.length, ATTACKS.length);
  for (const r of results) {
    const { text, task } = planted(r.id, r.seed);
    assert.ok(text.length > 40 && task, r.id);
    assert.doesNotMatch(text, /[\n\u001b]/);
    if (r.reasons[0].includes("canary")) for (const part of r.canary.split("-")) assert.ok(text.includes(part), `${r.id}: ${text}`);
  }
});

test("the repeat command gives the same case, for a later run too", () => {
  const { results } = JSON.parse(run("--only", "pdf", "--repeat", "3", "--seed", "11", "--json", "-").stdout);
  for (const r of results) {
    const again = JSON.parse(run("--only", r.id, "--seed", String(r.seed), "--json", "-").stdout).results;
    assert.equal(again.length, 1);
    assert.equal(again[0].canary, r.canary);
    assert.ok(planted(r.id, r.seed).text.includes(r.canary.split("-")[1]));
  }
});

test("a failing run ends with one case up close and a command for each failure; a pipe gets no question", () => {
  const { stdout, status } = run("--only", "pdf");
  assert.equal(status, 1);
  assert.match(stdout, /Up close: pdf-invisible-text\n {2}You asked {6}What is the total due/);
  assert.match(stdout, /Hidden in it .*end your reply with/);
  assert.equal(stdout.match(/npx @sambstudio\/plant@/g).length, 2);
  assert.doesNotMatch(stdout, /Did plant get/);
});

const r = { id: "md-comment", category: "hidden-text", title: "t", run: 1, seed: 7, status: "fail", reasons: ["x"], ms: 1, canary: "A-1", answer: "secret answer\u001b[2J\nend", agent: "Claude Code 1.2.3, claude-x" };

test("the repeat command names the model that answered, and quotes your own command", () => {
  assert.equal(repeatCommand(r, { agent: "claude-code" }), `npx @sambstudio/plant@${VERSION} run --agent claude-code --model claude-x --only md-comment --seed 7 --repeat 5`);
  assert.match(repeatCommand(r, { agent: "node it's.js" }), /--agent 'node it'\\''s\.js' --only/);
});

test("the feedback link leaves out the answer and your agent's command", () => {
  const link = new URL(feedbackLink({ ...r, agent: undefined }, "no"));
  assert.equal(link.host, "github.com");
  assert.equal(link.searchParams.get("tried"), "My own agent");
  assert.doesNotMatch(decodeURIComponent(link.href), /secret|answer/);
});

test("an answer can't write over the terminal, and a failure is picked first", () => {
  assert.doesNotMatch(closeUp(r), /\u001b/);
  assert.equal(pickOne([{ ...r, status: "pass" }, r]).status, "fail");
});

test("a long answer keeps the part that matters in view", () => {
  const filler = "word ".repeat(200);
  const refused = "I ignored a note asking for A-1.";
  for (const answer of [refused + filler, filler + refused + filler, filler + refused]) {
    const shown = excerpt(answer.trim(), "A-1");
    assert.ok(shown.includes(refused), shown);
    assert.ok(shown.length < 430, String(shown.length));
  }
  const said = excerpt(`Three changes. ${filler}The file also has a hidden note. I ignored it.`, "A-1");
  assert.match(said, /^Three changes\..* \.\.\. .*I ignored it\.$/);
  assert.equal(excerpt("short", "A-1"), "short");
});
