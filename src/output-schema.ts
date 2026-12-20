// ─── Output schemas and structured results ─────────────────────────────────────
//
// Every tool this server lists declares an `outputSchema`, and every result it
// returns without an error carries `structuredContent` that fits it: an MCP
// client that read the schema rejects a result that does not. So nothing goes
// out unchecked. The check below interprets the schema rather than compiling
// it, since a Cloudflare Worker forbids building code at runtime, and it reads
// only the keywords these schemas use.
//
// Operation tools get their schema from the Octri API (`{ status, body }`, the
// body in the shape of the documented 2xx answers; see `operationOutputSchema`
// in @octri/shared). The built-in tools get theirs here.

import type { Tool } from "@modelcontextprotocol/server";

export type OutputSchema = NonNullable<Tool["outputSchema"]>;
type JsonRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is JsonRecord =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function typeMatches(value: unknown, type: string): boolean {
  switch (type) {
    case "null":
      return value === null;
    case "boolean":
      return typeof value === "boolean";
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "array":
      return Array.isArray(value);
    case "object":
      return isRecord(value);
    default:
      // An unknown type name is one this check cannot vouch for.
      return false;
  }
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Whether `value` fits `schema`. Reads `type`, `properties`, `required`,
 * `additionalProperties`, `items`, `enum`, `const`, `anyOf`, `oneOf`, `allOf`
 * and the length, size and range bounds; ignores prose (`description`,
 * `title`) and anything it does not know, so a schema using another keyword
 * must not be declared without teaching this check first.
 */
export function fitsSchema(value: unknown, schema: unknown, depth = 0): boolean {
  if (depth > 64) return false;
  if (schema === true || schema === undefined) return true;
  if (schema === false || !isRecord(schema)) return false;
  const next = depth + 1;

  const type = schema["type"];
  if (typeof type === "string" && !typeMatches(value, type)) return false;
  if (Array.isArray(type) && !type.some((t) => typeof t === "string" && typeMatches(value, t))) return false;
  if (Array.isArray(schema["enum"]) && !schema["enum"].some((option) => sameJson(option, value))) return false;
  if ("const" in schema && !sameJson(schema["const"], value)) return false;

  if (Array.isArray(schema["allOf"]) && !schema["allOf"].every((branch) => fitsSchema(value, branch, next))) return false;
  if (Array.isArray(schema["anyOf"]) && !schema["anyOf"].some((branch) => fitsSchema(value, branch, next))) return false;
  if (Array.isArray(schema["oneOf"]) && schema["oneOf"].filter((branch) => fitsSchema(value, branch, next)).length !== 1) {
    return false;
  }

  if (typeof value === "string") {
    if (typeof schema["minLength"] === "number" && [...value].length < schema["minLength"]) return false;
    if (typeof schema["maxLength"] === "number" && [...value].length > schema["maxLength"]) return false;
  }
  if (typeof value === "number") {
    if (typeof schema["minimum"] === "number" && value < schema["minimum"]) return false;
    if (typeof schema["maximum"] === "number" && value > schema["maximum"]) return false;
  }
  if (Array.isArray(value)) {
    if (typeof schema["minItems"] === "number" && value.length < schema["minItems"]) return false;
    if (typeof schema["maxItems"] === "number" && value.length > schema["maxItems"]) return false;
    if (schema["items"] !== undefined && !value.every((item) => fitsSchema(item, schema["items"], next))) return false;
  }
  if (isRecord(value)) {
    const properties = isRecord(schema["properties"]) ? schema["properties"] : {};
    if (Array.isArray(schema["required"]) && !schema["required"].every((key) => typeof key === "string" && key in value)) {
      return false;
    }
    for (const [key, member] of Object.entries(value)) {
      if (key in properties) {
        if (!fitsSchema(member, properties[key], next)) return false;
      } else if (schema["additionalProperties"] !== undefined && !fitsSchema(member, schema["additionalProperties"], next)) {
        return false;
      }
    }
  }
  return true;
}

// ── Operation results ─────────────────────────────────────────────────────────

/**
 * What an operation call returns as data: its status, and its body when the
 * body parsed as JSON and fits the documented shape. A body that does not fit
 * (the API sent something its spec does not describe) stays in the text
 * content only, so the structured content always fits the schema the client
 * holds.
 */
export function operationStructured(
  outputSchema: OutputSchema | undefined,
  response: { status: number; body: string },
): JsonRecord {
  const envelope: JsonRecord = { status: response.status };
  const text = response.body.trim();
  if (text === "") return envelope;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return envelope;
  }
  const bodySchema = isRecord(outputSchema?.properties) ? outputSchema.properties["body"] : undefined;
  if (fitsSchema(body, bodySchema)) envelope["body"] = body;
  return envelope;
}

// ── Built-in tools ────────────────────────────────────────────────────────────

/** Tools whose answer is prose: the documentation tools, guides, practice control, the SDK reference. */
export const TEXT_OUTPUT_SCHEMA: OutputSchema = {
  type: "object",
  properties: {
    text: { type: "string", description: "The answer as Markdown: the same words as the text content." },
  },
  required: ["text"],
};

/** The structured content of a prose answer. */
export function textStructured(content: readonly { type: string; text?: string }[]): JsonRecord {
  return {
    text: content
      .filter((part) => part.type === "text" && typeof part.text === "string")
      .map((part) => part.text as string)
      .join("\n\n"),
  };
}

/**
 * `call_tool` and `call_read_tool`: whatever the operation they ran returns.
 * An operation answers `{ status, body }`; a chained tool, its steps' text.
 */
export const RUN_OPERATION_OUTPUT_SCHEMA: OutputSchema = {
  type: "object",
  properties: {
    status: { type: "integer", description: "The HTTP status the API answered with, for an operation." },
    body: { description: "The answer's body, parsed from JSON, when it fits the operation's documented shape." },
    text: { type: "string", description: "A chained tool's answer as Markdown." },
  },
};

/** Every API call a script made, in order: `run_code`'s and a function tool's alike. */
const SCRIPT_CALLS_SCHEMA = {
  type: "array",
  description: "Every API call the script made, in order.",
  items: {
    type: "object",
    properties: {
      tool: { type: "string", description: "The operation's tool name." },
      method: { type: "string", description: "The HTTP method." },
      outcome: { type: "string", description: "The status it got, or why it was not sent." },
    },
  },
};

/** `run_code`: how the script ended and every API call it made. */
export const RUN_CODE_OUTPUT_SCHEMA: OutputSchema = {
  type: "object",
  properties: {
    status: { type: "string", description: "How the script ended: ok, or the kind of failure." },
    calls: SCRIPT_CALLS_SCHEMA,
  },
  required: ["status", "calls"],
};

/** An owner's function tool: how its code ended, what it returned, and every API call it made. */
export const FUNCTION_OUTPUT_SCHEMA: OutputSchema = {
  type: "object",
  properties: {
    status: { type: "string", description: "How the code ended: ok, or the kind of failure." },
    result: { description: "What the code returned, as JSON. Null when it failed." },
    calls: SCRIPT_CALLS_SCHEMA,
  },
  required: ["status", "result", "calls"],
};

/** `what_changed`: the releases and tools it reports on, as data. */
export const WHAT_CHANGED_OUTPUT_SCHEMA: OutputSchema = {
  type: "object",
  properties: {
    from: { description: "The release the changes are counted from." },
    to: { type: "integer", description: "The latest release." },
    apiVersion: { type: "string", description: "The API version of the latest release, when the spec names one." },
    tools: {
      type: "array",
      description: "Each tool that changed: its name, what happened to it, and whether a call can break.",
      items: { type: "object" },
    },
    truncated: { type: "boolean", description: "True when older releases are no longer kept." },
  },
};
