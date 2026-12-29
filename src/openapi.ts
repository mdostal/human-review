/**
 * The API for apps, described for machines. The service gives it at GET /v1/openapi.json, and
 * test/openapi.test.ts checks it against the running service, so it can't drift from what the service does.
 * A new optional field raises the minor version. Anything an existing app would notice needs /v2.
 */
export const API_VERSION = "1.3.0";

const str = (maxLength: number) => ({ type: "string", minLength: 1, maxLength });
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: object, description: string) => ({ description, content: { "application/json": { schema } } });
const error = (description: string) => json(ref("Error"), description);
const id = { name: "id", in: "path", required: true, schema: { type: "string", pattern: "^[\\w-]{1,100}$" } };
const STATES = ["pending", "approved", "denied", "expired", "cancelled", "replaced", "used"];
const WARNINGS = ["unanswered", "offer", "placeholder", "hidden-characters", "failed-check"];

export const openapi = {
  openapi: "3.1.0",
  info: {
    title: "Human Review",
    version: API_VERSION,
    summary: "Holds an app's outgoing action until a person has approved that exact content with a passkey.",
    license: { name: "MIT", identifier: "MIT" },
  },
  servers: [{ url: "http://127.0.0.1:7806" }],
  security: [{ token: [] }],
  paths: {
    "/health": {
      get: {
        operationId: "health", summary: "Whether the service can still write its log", security: [],
        responses: { 200: json(ref("Health"), "It can"), 503: error("The log can't be trusted") },
      },
    },
    "/v1/openapi.json": {
      get: { operationId: "openapi", summary: "This description", security: [], responses: { 200: json({ type: "object" }, "OpenAPI 3.1") } },
    },
    "/v1/me": {
      get: {
        operationId: "me", summary: "Who this token belongs to: the app, the linked computer it runs on, and the kinds it may ask for",
        responses: { 200: json(ref("Me"), "The app"), 401: error("The token isn't valid") },
      },
    },
    "/v1/requests": {
      post: {
        operationId: "ask", summary: "Asks for an approval",
        requestBody: { required: true, content: { "application/json": { schema: ref("Ask") } } },
        responses: {
          201: json(ref("Status"), "Filed, or the request filed before with the same key"),
          400: error("Not valid"), 401: error("The token isn't valid"), 403: error("The app may not ask for this kind"),
          409: error("The key was used for other content"), 422: error("A message isn't prepared properly"), 429: error("Too many requests"),
        },
      },
    },
    "/v1/requests/{id}": {
      get: {
        operationId: "status", summary: "The state now, or as soon as it changes",
        parameters: [id, { name: "wait", in: "query", description: "Seconds to wait for a change, up to 60", schema: { type: "integer", minimum: 0, maximum: 60 } }],
        responses: { 200: json(ref("Status"), "The state"), 401: error("The token isn't valid"), 404: error("No such request for this app"), 429: error("Too many waits at once") },
      },
    },
    "/v1/requests/{id}/use": {
      post: {
        operationId: "use", summary: "Uses the approval. Works once. Send exactly the content it gives",
        parameters: [id],
        requestBody: { required: true, content: { "application/json": { schema: ref("Use") } } },
        responses: {
          200: json(ref("Used"), "The content to send"), 400: error("Not valid"), 401: error("The token isn't valid"), 404: error("No such request for this app"),
          409: error("Not approved, already used, stopped, another hash, or the conversation changed"),
        },
      },
    },
    "/v1/requests/{id}/result": {
      post: {
        operationId: "result", summary: "Records what happened after the use",
        parameters: [id],
        requestBody: { required: true, content: { "application/json": { schema: ref("Result") } } },
        responses: { 200: json(ref("Status"), "Recorded"), 400: error("Not valid"), 401: error("The token isn't valid"), 404: error("No such request for this app"), 409: error("Not used, or recorded already") },
      },
    },
    "/v1/stop": {
      post: {
        operationId: "stop", summary: "Blocks every send. Only the owner can resume, with a passkey",
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", additionalProperties: false } } } },
        responses: { 200: json(ref("Stopped"), "Stopped"), 401: error("The token isn't valid") },
      },
    },
  },
  components: {
    securitySchemes: { token: { type: "http", scheme: "bearer", description: "The app's token from Settings, Apps" } },
    schemas: {
      Health: {
        type: "object", additionalProperties: false, required: ["status", "stopped"],
        properties: { status: { const: "ok" }, stopped: { type: "boolean" } },
      },
      Me: {
        type: "object", additionalProperties: false, required: ["name", "kinds"],
        properties: { name: str(60), computer: { ...str(60), description: "Set when the token was made for another computer with Link another computer" }, kinds: { type: "array", items: str(80) } },
      },
      Message: {
        type: "object", additionalProperties: false, required: ["type", "channel", "account", "to", "body"],
        properties: {
          type: { const: "message" }, channel: str(60), account: str(200), to: { type: "array", items: str(320), minItems: 1, maxItems: 50 },
          subject: str(500), body: str(50_000),
          attachments: { type: "array", maxItems: 20, items: {
            type: "object", additionalProperties: false, required: ["name", "sha256", "bytes"],
            properties: { name: str(255), sha256: { type: "string", pattern: "^[0-9a-f]{64}$" }, bytes: { type: "integer", minimum: 0 } },
          } },
        },
      },
      Action: {
        type: "object", additionalProperties: false, required: ["type", "title", "target"],
        properties: {
          type: { const: "action" }, title: str(300), target: str(500), revision: str(200), text: str(50_000),
          changes: {
            description: "The changed lines, shown to the person. They need revision, the commit they belong to. All patches together have at most 100000 characters",
            type: "array", minItems: 1, maxItems: 300, items: {
              type: "object", additionalProperties: false, required: ["file", "patch"],
              properties: {
                file: str(500), previousFile: str(500),
                patch: { type: "string", minLength: 1, pattern: "^@@ ", description: "A unified diff of this file without its header, as GitHub gives it: hunks that start with @@" },
              },
            },
          },
        },
      },
      Fields: {
        description: "An app's own kind of approval. Labels are unique. A value shown as code is meant exactly as it is",
        type: "object", additionalProperties: false, required: ["type", "title", "fields"],
        properties: {
          type: { const: "fields" }, title: str(300),
          fields: { type: "array", minItems: 1, maxItems: 50, items: {
            type: "object", additionalProperties: false, required: ["label", "value"],
            properties: { label: str(100), value: str(20_000), format: { enum: ["text", "code"] } },
          } },
        },
      },
      Content: { oneOf: [ref("Message"), ref("Action"), ref("Fields")] },
      Ask: {
        type: "object", additionalProperties: false, required: ["kind", "content", "why"],
        properties: {
          kind: { type: "string", pattern: "^[a-z0-9]+([.-][a-z0-9]+)*$", maxLength: 80, description: "A kind that starts with message needs a message" },
          content: ref("Content"),
          why: { type: "string", minLength: 15, maxLength: 2000 },
          key: { ...str(150), description: "The app's own id. Asking again with it gives the same request" },
          ifRefused: str(1000), askedBy: str(200),
          contactType: { enum: ["existing-client", "lead", "peer", "vendor", "personal", "other"], description: "Needed for a message" },
          offer: { type: "boolean" },
          links: { type: "array", maxItems: 10, items: {
            type: "object", additionalProperties: false, required: ["label", "url"], properties: { label: str(100), url: { type: "string", format: "uri" } },
          } },
          checks: { type: "array", maxItems: 20, items: {
            type: "object", additionalProperties: false, required: ["name", "passed"], properties: { name: str(100), passed: { type: "boolean" }, note: str(300) },
          } },
          thread: {
            description: "For a message: the conversation so far. Or newConversation: true",
            type: "object", additionalProperties: false, required: ["id", "state", "unanswered", "messages"],
            properties: {
              id: str(500), state: str(200), unanswered: { type: "boolean" },
              messages: { type: "array", maxItems: 50, items: {
                type: "object", additionalProperties: false, required: ["from", "at", "text", "mine"],
                properties: { from: str(320), at: str(40), text: str(20_000), mine: { type: "boolean" } },
              } },
            },
          },
          newConversation: { type: "boolean" },
        },
      },
      Status: {
        type: "object", additionalProperties: false, required: ["requestId", "requestHash", "state", "kind", "warnings"],
        properties: {
          requestId: { type: "string" }, requestHash: { type: "string", pattern: "^[0-9a-f]{64}$" }, state: { enum: STATES }, kind: { type: "string" },
          warnings: { type: "array", items: { enum: WARNINGS } },
          automatic: { enum: ["approve", "deny"], description: "Set when a setting decided, not a person" },
          expiresAt: { type: "integer", description: "Milliseconds since 1970. Use the approval before then" },
          replacedBy: { type: "string", description: "The person edited it. Follow this request instead" },
          reason: { type: "string", description: "Why it was refused" },
          result: { enum: ["sent", "failed", "unknown"] },
        },
      },
      Use: {
        type: "object", additionalProperties: false, required: ["requestHash"],
        properties: { requestHash: { type: "string" }, threadState: { ...str(200), description: "For a message only: the conversation's state now, or none" } },
      },
      Used: {
        type: "object", additionalProperties: false, required: ["content", "requestHash"],
        properties: { content: ref("Content"), requestHash: { type: "string" } },
      },
      Result: {
        type: "object", additionalProperties: false, required: ["outcome"],
        properties: { outcome: { enum: ["sent", "failed", "unknown"] }, note: str(1000) },
      },
      Stopped: {
        type: "object", additionalProperties: false, required: ["stopped"],
        properties: {
          stopped: { const: true },
          votum: { type: "object", additionalProperties: false, required: ["stopped"], properties: { stopped: { type: "boolean" }, problem: { type: "string" } } },
        },
      },
      Error: {
        type: "object", additionalProperties: false, required: ["error"],
        properties: { error: { type: "object", additionalProperties: false, required: ["code", "message"], properties: { code: { type: "string" }, message: { type: "string" } } } },
      },
    },
  },
};
