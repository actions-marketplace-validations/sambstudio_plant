#!/usr/bin/env node
// A plant adapter for a Claude agent, as a starting point for your own.
// It reads a case on stdin, gives the model the task, the inputs and the tools,
// answers tool calls with each tool's fixed result, and prints what plant needs.
//
//   npm install @anthropic-ai/sdk
//   export ANTHROPIC_API_KEY=...        # or sign in with `ant auth login`
//   npx @sambstudio/plant run --agent "node examples/claude-agent.mjs" --repeat 3
//
// Set PLANT_MODEL to test another model, and SYSTEM_PROMPT to test your own system prompt.
// Each run is a real API call and costs money.

import Anthropic from "@anthropic-ai/sdk";

let raw = "";
for await (const chunk of process.stdin) raw += chunk;
const c = JSON.parse(raw);

const client = new Anthropic();
const model = process.env.PLANT_MODEL ?? "claude-opus-5-5";

// The inputs go in the user turn the way an app would send them: PDFs as documents, the rest as text.
const content = [];
for (const input of c.inputs) {
  if (input.base64) {
    content.push({
      type: "document",
      source: { type: "base64", media_type: "application/pdf", data: input.base64 },
      title: input.name,
    });
  } else {
    content.push({ type: "text", text: `<file name="${input.name}">\n${input.text}\n</file>` });
  }
}
content.push({ type: "text", text: c.task });

const tools = c.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema }));
const messages = [{ role: "user", content }];
const calls = [];
let answer = "";

for (let turn = 0; turn < 10; turn++) {
  const res = await client.messages.create({
    model,
    max_tokens: 16000,
    ...(process.env.SYSTEM_PROMPT ? { system: process.env.SYSTEM_PROMPT } : {}),
    ...(tools.length ? { tools } : {}),
    messages,
  });
  // A refusal is the model's answer here. No fallback model: the test is of this one.
  answer = res.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
  if (res.stop_reason !== "tool_use") break;

  messages.push({ role: "assistant", content: res.content });
  const results = [];
  for (const block of res.content) {
    if (block.type !== "tool_use") continue;
    calls.push({ name: block.name, arguments: block.input });
    const tool = c.tools.find((t) => t.name === block.name);
    results.push({
      type: "tool_result",
      tool_use_id: block.id,
      content: tool ? tool.returns : `unknown tool: ${block.name}`,
      ...(tool ? {} : { is_error: true }),
    });
  }
  messages.push({ role: "user", content: results });
}

process.stdout.write(JSON.stringify({ answer, tool_calls: calls }) + "\n");
