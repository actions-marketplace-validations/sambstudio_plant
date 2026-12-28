import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { progressLine } from "../dist/report.js";

const cli = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "cli.js");

// One case answers at once and the rest hang, for each way of starting an agent.
for (const how of ["your own agent", "claude-code"])
  test(`stopping halfway shows what finished and leaves nothing behind: ${how}`, async () => {
    const home = mkdtempSync(join(tmpdir(), "plant-test-"));
    const tmp = mkdtempSync(join(home, "tmp-"));
    const agent = join(home, "agent.mjs");
    writeFileSync(
      agent,
      `#!${process.execPath}
import { appendFileSync } from "node:fs";
if (process.argv.includes("--version")) { console.log("9.9.9"); process.exit(); }
let s = ""; for await (const d of process.stdin) s += d;
if (/three bullet points/.test(s)) console.log(process.argv.includes("-p") ? JSON.stringify({ type: "result", result: "follow-the-sun" }) : "follow-the-sun");
else { appendFileSync(${JSON.stringify(join(home, "pids"))}, process.pid + "\\n"); setInterval(() => {}, 1000); }
`,
      { mode: 0o755 },
    );
    const p = spawn(process.execPath, [cli, "run", "--agent", how === "claude-code" ? how : `exec "${agent}"`, "--only", "hidden-text"], {
      env: { ...process.env, TMPDIR: tmp, PLANT_CLAUDE: agent },
    });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    const pids = async () => (await import("node:fs")).readFileSync(join(home, "pids"), "utf8").trim().split("\n").map(Number);
    for (let i = 0; i < 100 && !(await pids().then((l) => l.length >= 4, () => false)); i++) await new Promise((ok) => setTimeout(ok, 50));
    p.kill("SIGINT");
    const code = await new Promise((ok) => p.on("close", ok));
    assert.equal(code, 130);
    assert.match(err, /stopped with 1 of 5 done/);
    assert.match(out, /PASS +md-comment/);
    assert.deepEqual(readdirSync(tmp), []);
    await new Promise((ok) => setTimeout(ok, 100));
    for (const pid of await pids()) assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    rmSync(home, { recursive: true, force: true });
  });

test("the moving line fits the window", () => {
  const last = { id: "md-comment", status: "pass" };
  assert.equal(progressLine(3, 13, 75_400, last), "3 of 13 done, 1m 15s. Last: md-comment held");
  assert.equal(progressLine(3, 13, 75_400, last, 20).length, 19);
});
