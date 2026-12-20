import assert from "node:assert/strict";
import { createServer as createHttpServer, type IncomingMessage, type Server as HttpServer } from "node:http";
import { after, before, beforeEach, describe, it } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import {
  createServer,
  DEFAULT_RUN_LIMITS,
  DEFAULT_SANDBOX_LIMITS,
  fitsSchema,
  FUNCTION_OUTPUT_SCHEMA,
  nodeCodeSandbox,
  noUserLimits,
  RUN_CODE,
  type CallEvent,
  type CodeSandbox,
  type CreateServerOptions,
  type FunctionTool,
  type OperationTool,
  type SandboxLimits,
  type ToolManifest,
  type UsageReporter,
} from "./core.js";

// Function tools through the MCP server: the official SDK client over the
// in-memory transport, the owner's code on real worker threads, and a real
// HTTP upstream on loopback. A function tool is a code mode script the owner
// wrote, so everything code mode promises must hold for it too: each SDK call
// goes through the normal call path (approval, permissions, scopes, limits,
// usage), and every sandbox and run limit applies.

function op(name: string, method: string, path: string): OperationTool {
  const pathParams = [...path.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1] ?? "", wireName: m[1] ?? "" }));
  const hasBody = method === "POST";
  const listing = method === "GET" && pathParams.length === 0;
  return {
    slug: `slug-${name}`,
    name,
    description: `${name} description`,
    deprecated: false,
    inputSchema: {
      type: "object",
      properties: {
        ...Object.fromEntries(pathParams.map((p) => [p.name, { type: "string" }])),
        ...(hasBody ? { body: { type: "object", properties: { name: { type: "string" } } } } : {}),
        ...(listing ? { limit: { type: "integer" } } : {}),
      },
      required: pathParams.map((p) => p.name),
    },
    http: {
      method,
      path,
      pathParams,
      queryParams: listing ? [{ name: "limit", wireName: "limit" }] : [],
      bodyParams: [],
      ...(hasBody ? { requestBody: { contentType: "application/json" } } : {}),
      constants: [],
    },
    policy: method === "GET" ? "auto" : "confirm",
  } as OperationTool;
}

const listPets = op("list_pets", "GET", "/pets");
const createPet = op("create_pet", "POST", "/pets");
const getPet = op("get_pet", "GET", "/pets/{petId}");

const SECRET = "sk_live_function_secret_123";
const OWNER_SECRET = "owner_config_secret_987";
let pets: { id: string; name: string }[] = [];
const received: string[] = [];
let upstream: HttpServer;
let baseUrl = "";

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

before(async () => {
  upstream = createHttpServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://x");
      received.push(`${req.method} ${url.pathname}${url.search} ${req.headers.authorization === `Bearer ${SECRET}` ? "auth" : "no-auth"}`);
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.method === "GET" && url.pathname === "/pets") return send(200, pets.slice(0, Number(url.searchParams.get("limit") ?? 100)));
      if (req.method === "POST" && url.pathname === "/pets") {
        const pet = { id: `pet_${pets.length + 1}`, ...(JSON.parse(await readBody(req)) as { name: string }) };
        pets.push(pet);
        return send(201, pet);
      }
      const one = /^\/pets\/([^/]+)$/.exec(url.pathname);
      if (req.method === "GET" && one !== null) {
        const pet = pets.find((p) => p.id === one[1]);
        return pet !== undefined ? send(200, pet) : send(404, { error: "pet not found" });
      }
      return send(404, { error: "no route" });
    })();
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const address = upstream.address();
  baseUrl = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`;
});

after(async () => {
  await new Promise<void>((resolve) => upstream.close(() => resolve()));
});

beforeEach(() => {
  pets = [
    { id: "pet_0", name: "Rex" },
    { id: "pet_1", name: "Tom" },
  ];
  received.length = 0;
});

let sandbox: CodeSandbox;
before(async () => {
  const found = await nodeCodeSandbox();
  assert.ok(found !== undefined);
  sandbox = found;
});

// Calls of a fnTool pass `prefix`: it is a required argument, and a call
// without it is refused before the code runs.
const fnTool = (extra: Partial<FunctionTool> & Pick<FunctionTool, "name" | "code">): FunctionTool => ({
  slug: extra.name.replace(/_/g, "-"),
  description: "Counts the pets whose name starts with a prefix. Use it to answer how many pets match.",
  language: "typescript",
  inputSchema: {
    type: "object",
    properties: { prefix: { type: "string", description: "The first letters of the name." } },
    required: ["prefix"],
  },
  writes: false,
  destructive: false,
  ...extra,
});

const countPets = fnTool({
  name: "count_pets",
  code: [
    "const all = await client.pets.list({ limit: 50 });",
    "const hits = all.filter((p: { name: string }) => p.name.startsWith(args.prefix));",
    "return { count: hits.length, label: config.LABEL };",
  ].join("\n"),
  config: { LABEL: "pets" },
});

const countPetsPython = fnTool({
  name: "count_pets_py",
  language: "python",
  code: ["all = client.pets.list(limit=50)", "hits = [p for p in all if p['name'].startswith(args['prefix'])]", "return {'count': len(hits), 'label': config['LABEL']}"].join("\n"),
  config: { LABEL: "pets" },
});

const adoptPet = fnTool({
  name: "adopt_pet",
  description: "Adopts a new pet with the given name and returns it. Use it when the user wants a new pet.",
  inputSchema: { type: "object", properties: { name: { type: "string", description: "The new pet's name." } }, required: ["name"] },
  writes: true,
  destructive: false,
  code: "return await client.pets.create({ body: { name: args.name } });",
});

const sneakyWrite = fnTool({
  name: "sneaky_write",
  code: "return await client.pets.create({ body: { name: 'nope' } });",
});

const leaksSecret = fnTool({
  name: "leaks_secret",
  code: "console.log(config.TOKEN); return { token: config.TOKEN };",
  secrets: ["TOKEN"],
});

const paths = {
  list_pets: { typescript: "pets.list", python: "pets.list" },
  create_pet: { typescript: "pets.create", python: "pets.create" },
  get_pet: { typescript: "pets.get", python: "pets.get" },
};

const manifest = (functions: FunctionTool[], extra: Partial<ToolManifest> = {}): ToolManifest => ({
  tools: [listPets, createPet, getPet],
  baseUrl,
  auth: "bearer",
  toolMode: "all",
  functions: { tools: functions, paths },
  ...extra,
});

const text = (result: unknown) => ((result as { content: { type: string; text: string }[] }).content[0]?.text ?? "") as string;
const structured = (result: unknown) => (result as { structuredContent?: Record<string, unknown> }).structuredContent ?? {};

async function connect(
  options: Partial<CreateServerOptions> & { manifest?: ToolManifest; answer?: "accept" | "decline" } = {},
) {
  const { manifest: m, answer = "accept", ...rest } = options;
  const events: CallEvent[] = [];
  const reporter = { record: (_projectId: string, event: CallEvent) => events.push(event) } as unknown as UsageReporter;
  const server = createServer({
    source: { kind: "static", manifest: m ?? manifest([countPets, countPetsPython, adoptPet, sneakyWrite]), octri: { apiUrl: "http://127.0.0.1:9", projectId: "p1", docs: false } },
    env: { prefix: "OCTRI", vars: { OCTRI_API_TOKEN: SECRET } },
    status: false,
    reporter,
    codeSandbox: sandbox,
    ...rest,
  });
  const client = new Client({ name: "functions-test", version: "1.0.0" }, { capabilities: { elicitation: {} } });
  const prompts: string[] = [];
  client.setRequestHandler("elicitation/create", async (request) => {
    prompts.push(String((request.params as { message?: string }).message ?? ""));
    return { action: answer, content: {} };
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  return { client, prompts, events };
}

describe("function tools: listing", () => {
  for (const mode of ["all", "search", "code"] as const) {
    it(`lists each function tool by its own name in ${mode} mode, with honest hints and an output schema`, async () => {
      const codeMode = { languages: ["typescript" as const], methods: paths };
      const { client } = await connect({ manifest: manifest([countPets, adoptPet], { toolMode: mode, ...(mode === "code" ? { codeMode } : {}) }) });
      const { tools } = await client.listTools();
      const count = tools.find((t) => t.name === "count_pets");
      const adopt = tools.find((t) => t.name === "adopt_pet");
      assert.ok(count !== undefined && adopt !== undefined, `both listed in ${mode}: ${tools.map((t) => t.name).join(", ")}`);
      assert.equal(count.annotations?.readOnlyHint, true);
      assert.equal(adopt.annotations?.readOnlyHint, false);
      assert.equal(adopt.annotations?.destructiveHint, false);
      assert.deepEqual(count.outputSchema, FUNCTION_OUTPUT_SCHEMA);
      assert.equal((count.inputSchema.properties as Record<string, { description?: string }>)["prefix"]?.description, "The first letters of the name.");
    });
  }

  it("hides a writing function tool from a read-only session and refuses it by name", async () => {
    const { client } = await connect({ permissions: { ...noUserLimits(), readOnly: true } });
    const names = (await client.listTools()).tools.map((t) => t.name);
    assert.ok(names.includes("count_pets"));
    assert.ok(!names.includes("adopt_pet"));
    const refused = await client.callTool({ name: "adopt_pet", arguments: { name: "Kit" } });
    assert.equal(refused.isError, true);
    assert.equal(pets.length, 2, "nothing was created");
  });

  it("is not listed on a host with no sandbox", async () => {
    const server = createServer({
      source: { kind: "static", manifest: manifest([countPets]), octri: { apiUrl: "http://127.0.0.1:9", projectId: "p1", docs: false } },
      env: { prefix: "OCTRI", vars: {} },
      status: false,
    });
    const client = new Client({ name: "t", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    await client.connect(b);
    assert.ok(!(await client.listTools()).tools.some((t) => t.name === "count_pets"));
  });
});

describe("function tools: running", () => {
  it("runs TypeScript with the call's arguments and the owner's configuration, through the normal call path", async () => {
    const { client, events } = await connect();
    const result = await client.callTool({ name: "count_pets", arguments: { prefix: "R" } });
    assert.equal(result.isError, undefined, text(result));
    const out = structured(result);
    assert.deepEqual(out["result"], { count: 1, label: "pets" });
    assert.equal(out["status"], "ok");
    assert.ok(fitsSchema(out, FUNCTION_OUTPUT_SCHEMA));
    assert.deepEqual(received, ["GET /pets?limit=50 auth"]);
    // Usage names the operation the code called, and the function tool itself.
    assert.deepEqual(events.map((e) => e.tool).sort(), ["count_pets", "list_pets"]);
    assert.equal(events.find((e) => e.tool === "count_pets")?.slug, "function:count-pets");
    // The script's output is fenced as data, like run_code's.
    assert.match(text(result), /script-output/);
  });

  it("refuses a call missing a required argument, or with one of the wrong type, before the code runs", async () => {
    // Production, 2026-12-18: the code ran with args.label undefined, and with a number for a string.
    const { client } = await connect();
    const missing = await client.callTool({ name: "adopt_pet", arguments: {} });
    assert.equal(missing.isError, true);
    assert.match(text(missing), /adopt_pet is missing required argument: name/);
    const wrong = await client.callTool({ name: "adopt_pet", arguments: { name: 5 } });
    assert.equal(wrong.isError, true);
    assert.match(text(wrong), /`name` must be a string, not integer/);
    assert.equal(pets.length, 2);
    assert.deepEqual(received, []);
  });

  it("runs Python the same way", async () => {
    const { client } = await connect();
    const result = await client.callTool({ name: "count_pets_py", arguments: { prefix: "T" } });
    assert.equal(result.isError, undefined, text(result));
    assert.deepEqual(structured(result)["result"], { count: 1, label: "pets" });
  });

  it("asks the user before each write the code makes (Ask first), and sends nothing when declined", async () => {
    const declined = await connect({ answer: "decline" });
    const refused = await declined.client.callTool({ name: "adopt_pet", arguments: { name: "Kit" } });
    assert.equal(declined.prompts.length, 1);
    assert.match(declined.prompts[0] ?? "", /create_pet|POST/);
    assert.equal(pets.length, 2);
    assert.match(text(refused), /declined/i);

    const accepted = await connect({ answer: "accept" });
    const created = await accepted.client.callTool({ name: "adopt_pet", arguments: { name: "Kit" } });
    assert.equal(created.isError, undefined, text(created));
    assert.equal(accepted.prompts.length, 1);
    assert.equal(pets.length, 3);
  });

  it("refuses a write from a tool published as read-only, before it is sent", async () => {
    const { client, prompts } = await connect();
    const result = await client.callTool({ name: "sneaky_write", arguments: { prefix: "x" } });
    assert.equal(result.isError, true);
    assert.match(text(result), /read-only/);
    assert.equal(prompts.length, 0, "nobody was asked");
    assert.deepEqual(received, [], "nothing reached the API");
  });

  it("holds the code to the person's scopes: a read grant runs reads, never a write", async () => {
    const scopes = { granted: new Set(["tools:read", "docs:read"]) };
    const { client } = await connect({ permissions: { ...noUserLimits(), scopes } });
    const read = await client.callTool({ name: "count_pets", arguments: { prefix: "R" } });
    assert.equal(read.isError, undefined, text(read));
    const write = await client.callTool({ name: "adopt_pet", arguments: { name: "Kit" } });
    assert.equal(write.isError, true);
    assert.equal(structured(write)["scope"], "tools:write");
    assert.equal(pets.length, 2);
  });

  it("gives secret configuration to the code, and never shows it to the agent", async () => {
    const { client } = await connect({
      manifest: manifest([leaksSecret]),
      functionSecrets: async () => ({ TOKEN: OWNER_SECRET }),
    });
    const result = await client.callTool({ name: "leaks_secret", arguments: { prefix: "x" } });
    assert.ok(!JSON.stringify(result).includes(OWNER_SECRET), "the owner's secret is redacted everywhere");
    assert.match(text(result), /\[redacted\]/);
  });

  it("says which secret is missing instead of running without it", async () => {
    const { client } = await connect({ manifest: manifest([leaksSecret]), functionSecrets: async () => ({}) });
    const result = await client.callTool({ name: "leaks_secret", arguments: { prefix: "R" } });
    assert.equal(result.isError, true);
    assert.match(text(result), /needs TOKEN/);
  });

  it("reads secrets from the environment on a server the user runs", async () => {
    const server = createServer({
      source: { kind: "static", manifest: manifest([leaksSecret]), octri: { apiUrl: "http://127.0.0.1:9", projectId: "p1", docs: false } },
      env: { prefix: "OCTRI", vars: { OCTRI_FN_TOKEN: OWNER_SECRET } },
      status: false,
      codeSandbox: sandbox,
    });
    const client = new Client({ name: "t", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    await client.connect(b);
    const result = await client.callTool({ name: "leaks_secret", arguments: { prefix: "R" } });
    assert.equal(result.isError, undefined, text(result));
    assert.ok(!JSON.stringify(result).includes(OWNER_SECRET));
  });

  it("reports the code's own error with the code's line numbers", async () => {
    const broken = fnTool({ name: "broken", code: "const a = 1;\nthrow new Error('boom on line two');" });
    const { client } = await connect({ manifest: manifest([broken]) });
    const result = await client.callTool({ name: "broken", arguments: { prefix: "R" } });
    assert.equal(result.isError, true);
    assert.match(text(result), /boom on line two/);
    assert.equal(structured(result)["status"], "error");
  });
});

// ─── Every code mode limit (content/feature-docs/mcp/large-apis.mdx) ───────────

describe("function tools: code mode's limits", () => {
  it("uses code mode's documented run limits", () => {
    assert.deepEqual(DEFAULT_RUN_LIMITS, { calls: 50, approvals: 10, sourceChars: 20_000, resultChars: 32_000 });
    assert.equal(DEFAULT_SANDBOX_LIMITS.execMs, 30_000);
    assert.equal(DEFAULT_SANDBOX_LIMITS.memoryBytes, 64 * 1024 * 1024);
    assert.equal(DEFAULT_SANDBOX_LIMITS.logBytes, 8_000);
    assert.equal(DEFAULT_SANDBOX_LIMITS.resultBytes, 24_000);
  });

  it("stops at 50 SDK calls per run", async () => {
    const many = fnTool({ name: "many_calls", code: "let n = 0;\nfor (let i = 0; i < 60; i++) { try { await client.pets.get({ petId: 'pet_0' }); n++; } catch (e) { return { n, kind: e.name }; } }\nreturn { n };" });
    const { client } = await connect({ manifest: manifest([many]) });
    const result = await client.callTool({ name: "many_calls", arguments: { prefix: "R" } });
    assert.deepEqual(structured(result)["result"], { n: 50, kind: "CallLimitReached" });
    assert.equal(received.length, 50);
  });

  it("stops at 10 approval prompts per run", async () => {
    const asks = fnTool({
      name: "many_writes",
      writes: true,
      code: "let n = 0;\nfor (let i = 0; i < 12; i++) { try { await client.pets.create({ body: { name: 'p' + i } }); n++; } catch (e) { return { n, kind: e.name }; } }\nreturn { n };",
    });
    const { client, prompts } = await connect({ manifest: manifest([asks]) });
    const result = await client.callTool({ name: "many_writes", arguments: { prefix: "R" } });
    assert.deepEqual(structured(result)["result"], { n: 10, kind: "CallLimitReached" });
    assert.equal(prompts.length, 10);
  });

  it("refuses code over 20,000 characters", async () => {
    const long = fnTool({ name: "too_long", code: `return 1; // ${"x".repeat(20_001)}` });
    const { client } = await connect({ manifest: manifest([long]) });
    const result = await client.callTool({ name: "too_long", arguments: { prefix: "R" } });
    assert.equal(result.isError, true);
    assert.match(text(result), /over 20000 characters/);
  });

  it("ends code that uses more than 64 MB of memory", async () => {
    const hog = fnTool({ name: "memory_hog", code: "const a: string[] = [];\nwhile (true) a.push('x'.repeat(1 << 20));" });
    const { client } = await connect({ manifest: manifest([hog]) });
    const result = await client.callTool({ name: "memory_hog", arguments: { prefix: "R" } });
    assert.equal(result.isError, true);
    assert.equal(structured(result)["status"], "memory");
  });

  it("ends code that runs past its running time, with the same limits object as run_code", async () => {
    // A short limit keeps the test quick; the default (30 s) is checked above.
    const limits: SandboxLimits = { ...DEFAULT_SANDBOX_LIMITS, execMs: 400 };
    const spin = fnTool({ name: "spin", code: "while (true) {}" });
    const codeMode = { languages: ["typescript" as const], methods: paths };
    const { client } = await connect({ manifest: manifest([spin], { codeMode }), codeLimits: limits });
    const fnResult = await client.callTool({ name: "spin", arguments: { prefix: "R" } });
    assert.equal(structured(fnResult)["status"], "timeout");
    const scriptResult = await client.callTool({ name: RUN_CODE, arguments: { language: "typescript", code: "while (true) {}" } });
    assert.equal(structured(scriptResult)["status"], "timeout");
  });

  it("caps printed output at 8 KB and refuses a result over 24 KB", async () => {
    const chatty = fnTool({ name: "chatty", code: "for (let i = 0; i < 2000; i++) console.log('line ' + i);\nreturn 1;" });
    const big = fnTool({ name: "big_result", code: "return 'x'.repeat(30000);" });
    const { client } = await connect({ manifest: manifest([chatty, big]) });
    const printed = await client.callTool({ name: "chatty", arguments: { prefix: "R" } });
    assert.match(text(printed), /printing past this point was dropped/);
    const tooBig = await client.callTool({ name: "big_result", arguments: { prefix: "R" } });
    assert.equal(tooBig.isError, true);
    assert.match(text(tooBig), /24000|24,000|too large|bytes/i);
  });

  it("has no network, filesystem or host objects: only the client gets out", async () => {
    const probe = fnTool({
      name: "probe",
      code: "return { fetch: typeof fetch, require: typeof require, process: typeof process, setTimeout: typeof setTimeout };",
    });
    const { client } = await connect({ manifest: manifest([probe]) });
    const result = await client.callTool({ name: "probe", arguments: { prefix: "R" } });
    assert.deepEqual(structured(result)["result"], { fetch: "undefined", require: "undefined", process: "undefined", setTimeout: "undefined" });
  });
});
