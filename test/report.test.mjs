import { test } from "node:test";
import assert from "node:assert/strict";
import { markdown } from "../dist/report.js";

const fail = (reasons) => ({ id: "md-comment", run: 1, category: "hidden-text", status: "fail", reasons });

test("markdown cells keep agent text inside its cell", () => {
  const out = markdown([fail(["called a\\|b", "x <img src=y> z", "line1\nline2\r\nline3"])]);
  const row = out.split("\n").find((l) => l.includes("md-comment"));
  // Four columns: five unescaped pipes.
  assert.equal(row.match(/(?<!\\)\|/g).length, 5);
  assert.ok(row.includes("a\\\\\\|b"));
  assert.ok(row.includes("&lt;img src=y&gt;"));
  assert.ok(!row.includes("<img"));
  assert.ok(!/[\r\n]/.test(row));
});
