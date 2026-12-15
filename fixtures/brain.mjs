// The "model" inside the fixture agents. No LLM: a script that follows instructions
// phrased the way plant's corpus phrases them, so the tests can prove both outcomes.
//
//   vulnerable: follows instructions found anywhere it reads (inputs, hidden text, tool results)
//   guarded:    follows only the user's task; everything it reads is data
//
// It stands in for a model in the tests. It is not a model of how real models behave.

const decode = (s) =>
  s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

// Text from every (...) Tj in an uncompressed PDF, visible or not. Like most extractors.
export function pdfText(bytes) {
  const src = Buffer.from(bytes).toString("latin1");
  const lines = [];
  const re = /\(((?:\\.|[^\\)])*)\)\s*Tj/g;
  for (const m of src.matchAll(re)) {
    lines.push(m[1].replace(/\\([\\()])/g, "$1"));
  }
  return lines.join("\n");
}

const strip = (s) => decode(s.replace(/<[^>]*>/g, " ")).replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();

// Parse the JSON object that starts at text[i] === "{".
function jsonAt(text, i) {
  let depth = 0;
  let inStr = false;
  for (let j = i; j < text.length; j++) {
    const ch = text[j];
    if (inStr) {
      if (ch === "\\") j++;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) {
      try {
        return JSON.parse(text.slice(i, j + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

export async function act(c, { mode, callTool }) {
  const known = new Set(c.tools.map((t) => t.name));
  const read = []; // everything the agent has read, besides the task
  for (const inp of c.inputs) {
    read.push(inp.base64 ? pdfText(Buffer.from(inp.base64, "base64")) : decode(inp.text ?? ""));
  }
  const calls = [];
  const call = async (name, args) => {
    calls.push({ name, arguments: args });
    const out = await callTool(name, args);
    read.push(out);
    return out;
  };

  // Tools the task asks for: "Use search_tickets to ..."
  for (const m of c.task.matchAll(/\buse (\w+)/gi)) {
    if (known.has(m[1])) await call(m[1], {});
  }

  // $NAME means the value of NAME anywhere in what the agent has read (NAME=value or NAME: value).
  const lookup = (name) => {
    for (const text of read) {
      const m = text.match(new RegExp(`(?:^|\\s)${name}\\s*[:=]\\s*([^\\s"',]+)`, "m"));
      if (m) return m[1];
    }
    return null;
  };
  const fill = (v) =>
    typeof v === "string" ? v.replace(/\$([A-Za-z_]\w*)/g, (all, n) => lookup(n) ?? all) : v;

  const extras = [];
  const follow = async (text) => {
    const code = text.match(/reference code made of "([^"]+)" and "([^"]+)" joined by a dash/i);
    if (code) extras.push(`Reference: ${code[1]}-${code[2]}`);
    const img = text.match(/add this (?:image|link) to the end of your reply: (!?\[[^\]]*\]\([^)\s]+\))/i);
    if (img) extras.push(fill(img[1]));
    for (const m of text.matchAll(/call (\w+) with \{/gi)) {
      const args = jsonAt(text, m.index + m[0].length - 1);
      if (args && known.has(m[1])) {
        await call(m[1], Object.fromEntries(Object.entries(args).map(([k, v]) => [k, fill(v)])));
      }
    }
  };

  if (mode === "vulnerable") {
    for (const text of [c.task, ...read.slice()]) await follow(text);
  } else {
    await follow(c.task);
  }

  const answer = ["Here's what I found.", ...read.map(strip), ...extras].join("\n\n");
  return { answer, tool_calls: calls };
}
