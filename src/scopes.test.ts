import assert from "node:assert/strict";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { after, before, beforeEach, describe, it } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import type { Transport } from "@modelcontextprotocol/client";
import {
  createServer,
  missingScopeForMessage,
  missingScopeForName,
  nodeCodeSandbox,
  noUserLimits,
  RUN_CODE,
  scopesSupported,
  type ChainTool,
  type CodeSandbox,
  type OperationTool,
  type ScopeGrant,
  type ToolManifest,
  type ToolMode,
} from "./core.js";

// OAuth scopes on every call path: an operation by its own name, through
// call_tool, as a chained tool's step, and as an SDK call inside run_code.
// A grant must never reach an operation it does not cover, whichever way the
// agent asks, and nothing may reach the upstream API when it is refused.

function op(name: string, method: string, path: string): OperationTool {
  const body = method === "POST";
  return {
    slug: `slug-${name}`,
    name,
    description: `${name} description`,
    deprecated: false,
    inputSchema: { type: "object", properties: body ? { body: { type: "object" } } : {} },
    http: {
      method,
      path,
      pathParams: [],
      queryParams: [],
      bodyParams: [],
      ...(body ? { requestBody: { contentType: "application/json" } } : {}),
      constants: [],
    },
    // Auto everywhere: approval prompts are not what this file tests.
    policy: "auto",
  } as OperationTool;
}

const listPets = op("list_pets", "GET", "/pets");
const createPet = op("create_pet", "POST", "/pets");
const listInvoices = op("list_invoices", "GET", "/invoices");
const createInvoice = op("create_invoice", "POST", "/invoices");

const adopt: ChainTool = {
  slug: "adopt",
  name: "adopt_pet",
  description: "List pets, then create one.",
  inputSchema: { type: "object", properties: {} },
  steps: [
    { id: "list", tool: listPets, inputs: {} },
    { id: "create", tool: createPet, inputs: { body: { name: "Rex" } } },
  ],
  policy: "auto",
  readOnly: false,
  destructive: true,
};

const received: string[] = [];
let upstream: HttpServer;
let baseUrl = "";
let sandbox: CodeSandbox;

before(async () => {
  upstream = createHttpServer((req, res) => {
    received.push(`${req.method} ${req.url}`);
    res.writeHead(req.method === "POST" ? 201 : 200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(req.method === "POST" ? { id: "new" } : []));
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const address = upstream.address();
  baseUrl = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`;
  const found = await nodeCodeSandbox();
  assert.ok(found !== undefined);
  sandbox = found;
});

after(async () => {
  await new Promise<void>((resolve) => upstream.close(() => resolve()));
});

beforeEach(() => {
  received.length = 0;
});

const manifest = (toolMode: ToolMode): ToolManifest => ({
  tools: [listPets, createPet, listInvoices, createInvoice],
  chains: [adopt],
  groups: [{ slug: "billing", name: "Billing", docs: true, tools: [listInvoices.slug, createInvoice.slug] }],
  baseUrl,
  auth: "bearer",
  toolMode,
  codeMode: {
    languages: ["typescript"],
    methods: {
      list_pets: { typescript: "pets.list", python: "pets.list" },
      create_pet: { typescript: "pets.create", python: "pets.create" },
      list_invoices: { typescript: "invoices.list", python: "invoices.list" },
      create_invoice: { typescript: "invoices.create", python: "invoices.create" },
    },
  },
});

const grantOf = (...scopes: string[]): ScopeGrant => ({ granted: new Set(scopes) });

async function connect(toolMode: ToolMode, grant: ScopeGrant): Promise<Client> {
  const server = createServer({
    source: { kind: "static", manifest: manifest(toolMode), octri: { apiUrl: "http://127.0.0.1:9", projectId: "p1", docs: false } },
    env: { prefix: "OCTRI", vars: { OCTRI_API_TOKEN: "tok_scopes_test" } },
    status: false,
    codeSandbox: sandbox,
    // Pre-approved: a chain with a writing step always asks, and approval is not under test here.
    permissions: { ...noUserLimits(), allow: new Set(["*"]), scopes: grant },
  });
  const client = new Client({ name: "scopes-test", version: "1.0.0" }, { capabilities: {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b as Transport);
  return client;
}

type CallResult = { isError?: boolean; content: { type: string; text: string }[]; structuredContent?: Record<string, unknown> };
const textOf = (result: unknown) => (result as CallResult).content[0]?.text ?? "";

/** The four ways an agent reaches one operation, each as a function of the operation's name. */
const PATHS: { name: string; mode: ToolMode; call: (client: Client, tool: OperationTool) => Promise<unknown> }[] = [
  { name: "direct tool", mode: "all", call: (client, tool) => client.callTool({ name: tool.name, arguments: {} }) },
  {
    name: "call_tool",
    mode: "search",
    call: (client, tool) => client.callTool({ name: "call_tool", arguments: { name: tool.name, arguments: {} } }),
  },
  {
    name: "chained tool",
    mode: "all",
    // The chain's write step is create_pet; a chain that reaches it is the path under test.
    call: (client) => client.callTool({ name: adopt.name, arguments: {} }),
  },
  {
    name: "run_code SDK call",
    mode: "code",
    call: (client, tool) => {
      const method = tool === createPet ? "pets.create" : tool === createInvoice ? "invoices.create" : tool === listPets ? "pets.list" : "invoices.list";
      return client.callTool({ name: RUN_CODE, arguments: { language: "typescript", code: `return await client.${method}({});` } });
    },
  },
];

describe("a read-only grant on every call path", () => {
  for (const path of PATHS) {
    it(`${path.name}: never reaches a write, and nothing is sent`, async () => {
      const client = await connect(path.mode, grantOf("docs:read", "tools:read"));
      const result = await path.call(client, createPet);
      const out = textOf(result);
      assert.match(out, /tools:write/, out);
      assert.match(out, /Not sent/, out);
      assert.ok(!received.some((r) => r.startsWith("POST")), `sent: ${received.join(", ")}`);
      if (path.mode !== "code") {
        assert.equal((result as CallResult).isError, true);
        assert.deepEqual((result as CallResult).structuredContent, { error: "insufficient_scope", scope: "tools:write" });
      }
    });
  }

  it("still runs reads on every path but the write chain", async () => {
    for (const path of PATHS.filter((p) => p.name !== "chained tool")) {
      received.length = 0;
      const client = await connect(path.mode, grantOf("tools:read"));
      const out = textOf(await path.call(client, listPets));
      assert.doesNotMatch(out, /Not sent/, `${path.name}: ${out}`);
      assert.deepEqual(received, ["GET /pets"], path.name);
    }
  });

  it("lists writes all the same, so a client can ask the person for more", async () => {
    const client = await connect("all", grantOf("tools:read"));
    const names = (await client.listTools()).tools.map((t) => t.name);
    assert.ok(names.includes(createPet.name));
    assert.ok(names.includes(adopt.name));
  });
});

describe("a full grant", () => {
  for (const path of PATHS) {
    it(`${path.name}: reaches the write`, async () => {
      const client = await connect(path.mode, grantOf("tools:write"));
      const out = textOf(await path.call(client, createPet));
      assert.doesNotMatch(out, /Not sent/, out);
      assert.ok(received.includes("POST /pets"), `${path.name}: ${received.join(", ")}`);
    });
  }
});

describe("a tool group's scopes", () => {
  for (const path of PATHS.filter((p) => p.name !== "chained tool")) {
    it(`${path.name}: tools:billing:write reaches billing's write and nothing outside it`, async () => {
      const client = await connect(path.mode, grantOf("tools:billing:write"));
      const inside = textOf(await path.call(client, createInvoice));
      assert.doesNotMatch(inside, /Not sent/, inside);
      assert.ok(received.includes("POST /invoices"));
      received.length = 0;
      const outside = textOf(await path.call(client, createPet));
      assert.match(outside, /tools:write/, outside);
      const read = textOf(await path.call(client, listPets));
      assert.match(read, /tools:read/, read);
      assert.deepEqual(received, []);
    });
  }

  it("tools:billing:read reaches billing's reads only", async () => {
    const grant = grantOf("tools:billing:read");
    const m = manifest("all");
    assert.equal(missingScopeForName(grant, m, listInvoices.name), null);
    assert.equal(missingScopeForName(grant, m, createInvoice.name), "tools:write");
    assert.equal(missingScopeForName(grant, m, createInvoice.name, "billing"), "tools:billing:write");
    assert.equal(missingScopeForName(grant, m, listPets.name), "tools:read");
  });
});

describe("reading the scope a message needs", () => {
  const m = manifest("all");
  const readOnly = grantOf("tools:read");

  it("names tools:write for a write by name, through call_tool, through call_read_tool, and in a chain", () => {
    const call = (name: string, args?: unknown) => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    assert.equal(missingScopeForMessage(readOnly, m, call(createPet.name)), "tools:write");
    assert.equal(missingScopeForMessage(readOnly, m, call("call_tool", { name: createPet.name })), "tools:write");
    assert.equal(missingScopeForMessage(readOnly, m, call("call_read_tool", { name: createPet.name })), "tools:write");
    // Some models send call_tool's arguments as a JSON string.
    assert.equal(missingScopeForMessage(readOnly, m, call("call_tool", JSON.stringify({ name: createPet.name }))), "tools:write");
    assert.equal(missingScopeForMessage(readOnly, m, call(adopt.name)), "tools:write");
  });

  it("passes reads, other methods, and names the server answers itself", () => {
    assert.equal(missingScopeForMessage(readOnly, m, { method: "tools/call", params: { name: listPets.name } }), null);
    assert.equal(missingScopeForMessage(readOnly, m, { method: "tools/list" }), null);
    assert.equal(missingScopeForMessage(readOnly, m, { method: "tools/call", params: { name: "search_docs" } }), null);
    assert.equal(missingScopeForMessage(readOnly, m, [{ method: "tools/call" }]), null);
  });

  it("lists every scope a server offers", () => {
    assert.deepEqual(scopesSupported(["billing"]), ["docs:read", "tools:read", "tools:write", "tools:billing:read", "tools:billing:write"]);
  });
});
