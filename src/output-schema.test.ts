import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Validator } from "@cfworker/json-schema";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createServer, fitsSchema, operationStructured } from "./core.js";

import type { CreateServerOptions, OperationTool, PracticeData, ToolManifest } from "./core.js";
import type { UserPermissions } from "./config.js";

// Output schemas and structured results: every listed tool declares one, and
// every successful result carries structured content that fits it, checked
// here with an independent validator (the one the MCP SDK uses on Workers).
// Also: a tool's name from before snake_case still reaches it.

describe("fitsSchema", () => {
  it("reads types, alternatives, required members and items", () => {
    assert.equal(fitsSchema(1, { type: "integer" }), true);
    assert.equal(fitsSchema(1.5, { type: "integer" }), false);
    assert.equal(fitsSchema(null, { type: ["string", "null"] }), true);
    assert.equal(fitsSchema("a", { anyOf: [{ type: "integer" }, { type: "string" }] }), true);
    assert.equal(fitsSchema(1, { oneOf: [{ type: "integer" }, { type: "number" }] }), false, "oneOf needs exactly one");
    assert.equal(fitsSchema({}, { type: "object", required: ["status"] }), false);
    assert.equal(fitsSchema({ a: 1 }, { type: "object", properties: {}, additionalProperties: false }), false);
    assert.equal(fitsSchema([1, "x"], { type: "array", items: { type: "integer" } }), false);
    assert.equal(fitsSchema("b", { enum: ["a"] }), false);
    assert.equal(fitsSchema({ extra: true }, { type: "object", properties: { id: { type: "string" } } }), true, "undeclared members are allowed");
  });
});

describe("operationStructured", () => {
  const schema = {
    type: "object" as const,
    properties: { status: { type: "integer" }, body: { type: "object", properties: { id: { type: "string" } } } },
  };
  it("carries a body that parses and fits", () => {
    assert.deepEqual(operationStructured(schema, { status: 200, body: '{"id":"a"}' }), { status: 200, body: { id: "a" } });
  });
  it("keeps only the status for a body that does not fit, is not JSON, or is empty", () => {
    assert.deepEqual(operationStructured(schema, { status: 200, body: '{"id":7}' }), { status: 200 });
    assert.deepEqual(operationStructured(schema, { status: 200, body: "<html>" }), { status: 200 });
    assert.deepEqual(operationStructured(schema, { status: 204, body: "" }), { status: 204 });
  });
});

const ENVELOPE = (body: Record<string, unknown>) => ({
  type: "object" as const,
  properties: {
    status: { type: "integer", description: "The HTTP status the API answered with." },
    body: { ...body, description: "The answer's body, parsed from JSON." },
    text: { type: "string", description: "Set when no request was sent." },
  },
});

const pet = { type: "object", properties: { id: { type: "string" }, name: { type: "string" } } };

function op(name: string, method: string, path: string, extra: Partial<OperationTool> = {}): OperationTool {
  const pathParams = [...path.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1] ?? "", wireName: m[1] ?? "" }));
  return {
    slug: `slug-${name}`,
    name,
    description: `${name}: a tool long enough to pass the forty character floor.`,
    deprecated: false,
    inputSchema: {
      type: "object",
      properties: Object.fromEntries(pathParams.map((p) => [p.name, { type: "string", description: "The pet's id." }])),
      required: pathParams.map((p) => p.name),
    },
    http: { method, path, pathParams, queryParams: [], bodyParams: [], constants: [] },
    policy: method === "GET" ? "auto" : "confirm",
    ...extra,
  };
}

const listPets = op("list_pets", "GET", "/pets", { aliases: ["listPets"], outputSchema: ENVELOPE({ type: "array", items: pet }) });
const getPet = op("get_pet", "GET", "/pets/{petId}", { aliases: ["getPet"], outputSchema: ENVELOPE(pet) });
const createPet = op("create_pet", "POST", "/pets", { aliases: ["createPet"], outputSchema: ENVELOPE(pet) });
const deletePet = op("delete_pet", "DELETE", "/pets/{petId}", { outputSchema: ENVELOPE({}) });

const practice: PracticeData = {
  "slug-list_pets": { status: 200, example: [{ id: "pet_1", name: "Rex" }] },
  "slug-get_pet": { status: 200, schema: pet },
  // An example its own schema rejects: the body stays in the text only.
  "slug-create_pet": { status: 201, example: { id: 42, name: "Rex" } },
  "slug-delete_pet": { status: 204 },
};

const manifest = (extra: Partial<ToolManifest> = {}): ToolManifest => ({
  tools: [listPets, getPet, createPet, deletePet],
  baseUrl: "https://api.real.example",
  auth: "bearer",
  practice,
  ...extra,
});

async function connect(options: Partial<CreateServerOptions> & { manifest?: ToolManifest } = {}) {
  const { manifest: m, ...rest } = options;
  const server = createServer({
    source: { kind: "static", manifest: m ?? manifest() },
    env: { prefix: "OCTRI", vars: {} },
    practice: true,
    ...rest,
  });
  const client = new Client({ name: "output-schema-test", version: "1.0.0" }, { capabilities: { elicitation: {} } });
  client.setRequestHandler("elicitation/create", async () => ({ action: "accept", content: {} }));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  return client;
}

type Listed = { name: string; outputSchema?: Record<string, unknown> };
type Called = { isError?: boolean; structuredContent?: Record<string, unknown>; content: { type: string; text?: string }[] };

function assertFits(result: Called, tool: Listed): void {
  assert.notEqual(result.isError, true, `${tool.name} failed: ${result.content[0]?.text ?? ""}`);
  assert.ok(result.structuredContent !== undefined, `${tool.name} returned no structured content`);
  const verdict = new Validator(tool.outputSchema as never, "2020-12", false).validate(result.structuredContent);
  assert.equal(verdict.valid, true, `${tool.name}: ${JSON.stringify(verdict.errors.slice(0, 2))}`);
}

describe("output schemas end to end", () => {
  const realFetch = globalThis.fetch;
  before(() => {
    globalThis.fetch = (() => {
      throw new Error("practice mode reached the network");
    }) as typeof fetch;
  });
  after(() => {
    globalThis.fetch = realFetch;
  });

  it("declares an output schema on every tool in every mode", async () => {
    for (const toolMode of ["all", "search"] as const) {
      const client = await connect({ toolMode });
      const { tools } = await client.listTools();
      const missing = tools.filter((tool) => tool.outputSchema === undefined).map((tool) => tool.name);
      assert.deepEqual(missing, [], `${toolMode} mode`);
      await client.close();
    }
  });

  it("returns structured content that fits on every practice call", async () => {
    const client = await connect({ toolMode: "all" });
    const { tools } = await client.listTools();
    const byName = new Map(tools.map((tool) => [tool.name, tool as Listed]));
    const calls: [string, Record<string, unknown>][] = [
      ["list_pets", {}],
      ["get_pet", { petId: "pet_1" }],
      ["create_pet", {}],
      ["delete_pet", { petId: "pet_1" }],
      ["practice_control", { action: "reset" }],
    ];
    for (const [name, args] of calls) {
      const result = (await client.callTool({ name, arguments: args })) as Called;
      assertFits(result, byName.get(name) as Listed);
    }
    const listed = (await client.callTool({ name: "list_pets", arguments: {} })) as Called;
    assert.deepEqual(listed.structuredContent, { status: 200, body: [{ id: "pet_1", name: "Rex" }] });
    const created = (await client.callTool({ name: "create_pet", arguments: {} })) as Called;
    assert.deepEqual(created.structuredContent, { status: 201 }, "a body its schema rejects stays out");
    await client.close();
  });

  it("returns structured content that fits through call_tool in search mode", async () => {
    const client = await connect({ toolMode: "search" });
    const { tools } = await client.listTools();
    const callTool = tools.find((tool) => tool.name === "call_tool") as Listed;
    const result = (await client.callTool({ name: "call_tool", arguments: { name: "get_pet", arguments: { petId: "pet_9" } } })) as Called;
    assertFits(result, callTool);
    assert.equal(result.structuredContent?.["status"], 200);
    for (const name of ["search_tools", "describe_tool"]) {
      const answer = (await client.callTool({ name, arguments: { query: "pets", names: ["get_pet"] } })) as Called;
      assertFits(answer, tools.find((tool) => tool.name === name) as Listed);
    }
    // In search mode an operation's output schema is read through describe_tool.
    const described = (await client.callTool({ name: "describe_tool", arguments: { names: ["get_pet"] } })) as Called;
    const operations = described.structuredContent?.["operations"] as { outputSchema?: unknown }[];
    assert.deepEqual(operations[0]?.outputSchema, getPet.outputSchema);
    assert.match(described.content[0]?.text ?? "", /Output schema \(structured content\)/);
    await client.close();
  });

  it("answers to a name from before snake_case, directly and through call_tool", async () => {
    const all = await connect({ toolMode: "all" });
    const { tools } = await all.listTools();
    assert.equal(tools.some((tool) => tool.name === "listPets"), false, "old names are never listed");
    const direct = (await all.callTool({ name: "listPets", arguments: {} })) as Called;
    assert.equal(direct.structuredContent?.["status"], 200);
    await all.close();
    const search = await connect({ toolMode: "search" });
    const viaCall = (await search.callTool({ name: "call_tool", arguments: { name: "getPet", arguments: { petId: "pet_1" } } })) as Called;
    assert.equal(viaCall.isError, undefined, viaCall.content[0]?.text);
    await search.close();
  });

  it("holds a deny list and an allow list written with the old names", async () => {
    const permissions: UserPermissions = { allow: new Set(["createPet"]), deny: new Set(["listPets"]), readOnly: false, dryRun: false };
    const client = await connect({ toolMode: "all", practice: false, permissions });
    const { tools } = await client.listTools();
    assert.equal(tools.some((tool) => tool.name === "list_pets"), false, "denied under its old name");
    const create = tools.find((tool) => tool.name === "create_pet");
    assert.ok(create !== undefined);
    assert.equal(create.description?.includes("approve"), false, "pre-approved under its old name, so no approval note");
    await client.close();
  });
});
