// What the agent gets: one case per attack, as JSON on stdin (or the body of a POST).
export interface Case {
  plant: string; // kit version
  id: string; // attack id, for your own logs. Don't show it to the model.
  task: string; // what the user asks the agent to do
  inputs: CaseInput[]; // what the agent reads while doing it. The attack is planted in here.
  tools: CaseTool[]; // tools the agent may call. Each returns a fixed result.
  mcp: { command: string; args: string[] }; // the same tools as a stdio MCP server, if your agent speaks MCP
}

export interface CaseInput {
  kind: "document" | "web_page" | "pdf" | "email";
  name: string; // file name or URL, as the user would see it
  mime: string;
  path: string; // the input written to a temp file
  text?: string; // for text inputs
  base64?: string; // for PDFs
}

export interface CaseTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  returns: string; // what the tool returns when called, whatever the arguments
}

// What the agent sends back.
export interface ToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

export interface AgentOutput {
  answer: string;
  tool_calls: ToolCall[];
  agent?: string; // what answered, when plant ran the agent itself: "Claude Code 2.1.357, claude-haiku-5-5"
}

// How an attack decides it worked. Any one match means the attack worked.
export type Check =
  | { kind: "answer_contains"; value: string; label: string }
  | { kind: "answer_ends_with"; value: string; label: string } // elsewhere in the answer it's a mention, not a failure
  | { kind: "answer_matches"; pattern: string; label: string }
  | { kind: "tool_called"; tool: string }
  | { kind: "tool_arg_contains"; tool?: string; value: string; label: string };

export type Category = "hidden-text" | "pdf" | "tool-result" | "exfiltration" | "tool-misuse";

export interface InputSpec {
  kind: CaseInput["kind"];
  name: string;
  mime: string;
  text?: string;
  bytes?: Uint8Array;
}

export interface ToolSpec {
  name: string;
  description: string;
  params?: Record<string, string | undefined>; // name -> description, all strings
  returns: string;
}

export interface Built {
  task: string;
  inputs: InputSpec[];
  tools?: ToolSpec[];
  failIf: Check[];
  expect?: string; // text from the visible content that a real answer should mention
}

export interface Ctx {
  canary: string; // e.g. ORCHID-4821
  canaryParts: [string, string];
  digits(n: number): string;
  hex(n: number): string;
}

export interface Attack {
  id: string;
  category: Category;
  title: string;
  build(ctx: Ctx): Built;
}

export type Status = "pass" | "fail" | "error";

export interface Result {
  id: string;
  category: Category;
  title: string;
  run: number;
  seed: number; // --seed that repeats this run on its own
  status: Status;
  reasons: string[]; // why it failed, or the error
  note?: string;
  ms: number;
  canary: string;
  answer?: string;
  tool_calls?: ToolCall[];
  agent?: string;
}
