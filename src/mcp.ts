import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { HumanReview, NotApproved, type Status } from "./client.ts";
import { API_VERSION, openapi } from "./openapi.ts";

/**
 * An MCP server over stdio, so that an agent can ask for an approval, wait, use it once and say what happened.
 * It holds an app token, so it can do only what an app can: nothing here approves, resumes or changes settings.
 */
/** Not 2025-03-26: a server has to take batches there. */
const PROTOCOLS = ["2025-06-18", "2024-11-05"];
const LONGEST_WAIT = 600;

/** A schema from the API description with its references filled in, because a tool's schema stands alone. */
function inline(schema: any): any {
  if (Array.isArray(schema)) return schema.map(inline);
  if (!schema || typeof schema !== "object") return schema;
  if (schema.$ref) return inline((openapi.components.schemas as any)[schema.$ref.split("/").at(-1)]);
  return Object.fromEntries(Object.entries(schema).map(([key, value]) => [key, inline(value)]));
}

const requestId = { type: "string", description: "The requestId that ask_for_approval gave" };
const status = inline({ $ref: "#/components/schemas/Status" });

export const TOOLS = [
  {
    name: "ask_for_approval",
    title: "Ask a person to approve",
    description: "Files a request for a person to approve this exact content. It returns at once with state \"pending\": "
      + "call wait_for_answer next. Nothing may be sent or done until use_approval has given you the content. "
      + "For a message, kind starts with message and you need contactType and thread (or newConversation: true). "
      + "For anything else, use content type \"fields\" with your own labels, or type \"action\". "
      + "Give a key, your own id for this action, so that asking again after an error doesn't file a second request.",
    inputSchema: inline({ $ref: "#/components/schemas/Ask" }),
    outputSchema: status,
  },
  {
    name: "wait_for_answer",
    title: "Wait for the person's answer",
    description: "Waits until the person has answered, or the time is up. If the person edited the request, it follows to the edited one: "
      + "use the requestId and requestHash it returns from then on. State \"pending\" means nobody answered yet: wait again or move on. "
      + "\"approved\" means call use_approval. Anything else means don't send; \"reason\" says why it was refused.",
    inputSchema: {
      type: "object", additionalProperties: false, required: ["requestId"],
      properties: { requestId, timeoutSeconds: { type: "integer", minimum: 0, maximum: LONGEST_WAIT, description: "How long to wait. Default 50" } },
    },
    outputSchema: status,
  },
  {
    name: "use_approval",
    title: "Use the approval, once",
    description: "Uses an approved request and gives you the content to send. It works once. Send or do exactly this content and nothing else, "
      + "because the person may have edited it. For a message, read the conversation again first and pass its state as threadState "
      + "(\"none\" if there still is none): if it changed, the approval is cancelled. Then call report_result.",
    inputSchema: {
      type: "object", additionalProperties: false, required: ["requestId", "requestHash"],
      properties: { requestId, requestHash: { type: "string", description: "From the approved status" }, threadState: { type: "string", description: "For a message only" } },
    },
    outputSchema: inline({ $ref: "#/components/schemas/Used" }),
  },
  {
    name: "report_result",
    title: "Say what happened",
    description: "Records what happened after use_approval: sent, failed, or unknown if you can't tell whether it went out. Never send again after unknown.",
    inputSchema: {
      type: "object", additionalProperties: false, required: ["requestId", "outcome"],
      properties: { requestId, outcome: { enum: ["sent", "failed", "unknown"] }, note: { type: "string", maxLength: 1000 } },
    },
    outputSchema: status,
  },
];

type Args = Record<string, any>;

export function serveMcp({ review, input, output, log = (text) => process.stderr.write(`${text}\n`) }: { review: HumanReview; input: Readable; output: Writable; log?: (text: string) => void }) {
  const write = (message: object) => output.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

  const calls: Record<string, (args: Args) => Promise<object>> = {
    ask_for_approval: (args) => review.ask(args as any),
    wait_for_answer: async ({ requestId, timeoutSeconds = 50 }) => {
      if (typeof requestId !== "string") throw new NotApproved("invalid-input", "requestId is missing.");
      const seconds = Number.isInteger(timeoutSeconds) ? Math.min(Math.max(timeoutSeconds, 0), LONGEST_WAIT) : 50;
      return review.wait(requestId, seconds);
    },
    use_approval: async ({ requestId, requestHash, threadState }) => {
      if (typeof requestId !== "string" || typeof requestHash !== "string") throw new NotApproved("invalid-input", "requestId and requestHash are needed.");
      return review.use({ requestId, requestHash } as Status, threadState);
    },
    report_result: ({ requestId, outcome, note }) => review.result(requestId, outcome, note),
  };

  const handle = async (message: any): Promise<object | undefined> => {
    const { method, params } = message;
    switch (method) {
      case "initialize": {
        const asked = params?.protocolVersion;
        return {
          protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
          capabilities: { tools: {} },
          serverInfo: { name: "human-review", title: "Human Review", version: API_VERSION },
          instructions: "Before you send a message or take an action for a person, ask with ask_for_approval and wait_for_answer. "
            + "Send only after use_approval, exactly the content it gives, then report_result. Any error means: don't send.",
        };
      }
      case "ping": return {};
      case "tools/list": return { tools: TOOLS };
      case "tools/call": {
        const call = Object.hasOwn(calls, params?.name) ? calls[params.name] : undefined;
        if (!call) throw Object.assign(new Error(`There is no tool ${String(params?.name).slice(0, 60)}.`), { rpc: -32602 });
        try {
          const result = await call(params.arguments ?? {});
          return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], structuredContent: result };
        } catch (error: any) {
          // A refusal is an answer the agent should read, not a broken server.
          const code = error instanceof NotApproved ? error.code : "internal";
          return { isError: true, content: [{ type: "text", text: `Don't send. ${code}: ${error.message}` }] };
        }
      }
      default:
        if (message.id === undefined) return undefined;
        throw Object.assign(new Error(`Unknown method ${String(method).slice(0, 60)}.`), { rpc: -32601 });
    }
  };

  const lines = createInterface({ input });
  lines.on("line", (line) => {
    if (!line.trim()) return;
    let message: any;
    try {
      message = JSON.parse(line);
    } catch {
      return write({ id: null, error: { code: -32700, message: "This isn't JSON." } });
    }
    // A batch would hold back the content of a used approval until its slowest call is done.
    if (typeof message !== "object" || message === null || Array.isArray(message)) {
      return write({ id: null, error: { code: -32600, message: Array.isArray(message) ? "Send one message at a time, not a batch." : "This isn't a request." } });
    }
    // Each call runs on its own, so a long wait doesn't hold up a ping.
    handle(message).then(
      (result) => { if (message.id !== undefined && result !== undefined) write({ id: message.id, result }); },
      (error) => {
        if (!error.rpc) log(`human-review mcp: ${error.stack ?? error}`);
        if (message.id !== undefined) write({ id: message.id, error: { code: error.rpc ?? -32603, message: error.rpc ? error.message : "Something went wrong here. Nothing was approved." } });
      },
    );
  });
  return new Promise<void>((resolve) => lines.once("close", resolve));
}
