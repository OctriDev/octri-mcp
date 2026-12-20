import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, it } from "node:test";

import { Validator } from "@cfworker/json-schema";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";

import { createServer } from "./core.js";
import { toolViewSpec, viewTheme, VIEW_META_KEY, VIEW_MIME_TYPE } from "./views.js";

import type { CreateServerOptions, OperationTool, PracticeData, ToolManifest } from "./core.js";

// Result views (MCP Apps): which view a tool gets, that every tool and resource
// passes the extension's own schema (@modelcontextprotocol/ext-apps), that each
// page's policy allows nothing but its own script and style, and that a client
// without the extension is served exactly what it was before.

const require = createRequire(import.meta.url);
const extensionSchema: { $defs: Record<string, Record<string, unknown>> } = JSON.parse(
  readFileSync(require.resolve("@modelcontextprotocol/ext-apps/schema.json"), "utf8"),
);

function validates(definition: string, value: unknown): string[] {
  const schema = extensionSchema.$defs[definition];
  assert.ok(schema !== undefined, `the extension schema has no ${definition}`);
  const verdict = new Validator(schema as never, "2020-12", false).validate(value);
  return verdict.errors.map((e) => `${e.instanceLocation} ${e.error}`);
}

const ENVELOPE = (body: Record<string, unknown>) => ({
  type: "object" as const,
  properties: {
    status: { type: "integer", description: "The HTTP status the API answered with." },
    body: { ...body, description: "The answer's body, parsed from JSON." },
    text: { type: "string", description: "Set when no request was sent." },
  },
});

const user = {
  type: "object",
  properties: {
    created_at: { type: "string" },
    email: { type: "string" },
    id: { type: "string" },
    name: { type: "string" },
    profile: { type: "object", properties: { bio: { type: "string" } } },
    tags: { type: "array", items: { type: "string" } },
  },
};

function op(name: string, method: string, path: string, body: Record<string, unknown> | undefined, extra: Partial<OperationTool> = {}): OperationTool {
  const pathParams = [...path.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1] ?? "", wireName: m[1] ?? "" }));
  return {
    slug: `slug-${name}`,
    name,
    description: `${name}: a tool with a description long enough to read.`,
    deprecated: false,
    inputSchema: {
      type: "object",
      properties: Object.fromEntries(pathParams.map((p) => [p.name, { type: "string", description: "The id." }])),
      required: pathParams.map((p) => p.name),
    },
    http: { method, path, pathParams, queryParams: [], bodyParams: [], constants: [] },
    policy: method === "GET" ? "auto" : "confirm",
    ...(body !== undefined ? { outputSchema: ENVELOPE(body) } : {}),
    ...extra,
  };
}

const listUsers = op("list_users", "GET", "/users", { type: "object", properties: { data: { type: "array", items: user }, has_more: { type: "boolean" } } });
const searchUsers = op("search_users", "GET", "/users/search", { type: "array", items: user });
const getUser = op("get_user", "GET", "/users/{id}", user);
const createUser = op("create_user", "POST", "/users", user);
const deleteUser = op("delete_user", "DELETE", "/users/{id}", {});
const ping = op("ping", "GET", "/ping", {});

const longBio = "x".repeat(9_000);
const rows = [
  { id: "usr_1", email: "ada@example.com", name: "Ada", created_at: "2026-01-02", profile: { bio: longBio }, tags: ["a", "b"] },
  { id: "usr_2", email: "lin@example.com", name: "Lin", created_at: "2026-01-03", profile: { bio: "Short." }, tags: [] },
];
const practice: PracticeData = {
  "slug-list_users": { status: 200, example: { data: rows, has_more: false } },
  "slug-search_users": { status: 200, example: rows },
  "slug-get_user": { status: 200, example: rows[0] },
  "slug-create_user": { status: 201, example: rows[1] },
  "slug-delete_user": { status: 204 },
  "slug-ping": { status: 200, example: { ok: true } },
};

const manifest = (extra: Partial<ToolManifest> = {}): ToolManifest => ({
  tools: [listUsers, searchUsers, getUser, createUser, deleteUser, ping],
  baseUrl: "https://api.example.com",
  auth: "none",
  practice,
  views: { accent: "#0f766e", font: "Inter", radius: "rounded" },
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
  const client = new Client({ name: "views-test", version: "1.0.0" }, { capabilities: {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  return client;
}

type Meta = { ui?: { resourceUri?: string }; "ui/resourceUri"?: string };
const uriOf = (tool: { _meta?: Record<string, unknown> | undefined }) => (tool._meta as Meta | undefined)?.ui?.resourceUri;

// ── Which view ────────────────────────────────────────────────────────────────

describe("toolViewSpec", () => {
  it("shows a list as a table, rows found where the API keeps them, the fields a person scans first leading", () => {
    const spec = toolViewSpec(listUsers, false);
    assert.equal(spec?.kind, "table");
    assert.deepEqual(spec?.rows, ["data"]);
    assert.deepEqual(spec?.columns?.map((c) => c.key), ["id", "name", "email", "created_at"]);
    assert.equal(spec?.columns?.[3]?.label, "Created at");
    assert.deepEqual(toolViewSpec(searchUsers, false)?.rows, [], "a bare array is the rows");
  });

  it("finds the list the path names among several", () => {
    const projects = op("projects_list", "GET", "/v2/projects", {
      type: "object",
      properties: { links: { type: "array", items: user }, projects: { type: "array", items: user }, meta: { type: "object" } },
    });
    assert.deepEqual(toolViewSpec(projects, false)?.rows, ["projects"]);
    const sip = op("list_sip_credential_list", "GET", "/Accounts/{AccountSid}/SIP/CredentialLists.json", {
      type: "object",
      properties: { credential_lists: { type: "array", items: user }, other: { type: "array", items: user } },
    });
    assert.deepEqual(toolViewSpec(sip, false)?.rows, ["credential_lists"]);
  });

  it("shows one object as a record card, headed by its name", () => {
    const spec = toolViewSpec(getUser, false);
    assert.equal(spec?.kind, "record");
    assert.equal(spec?.titleField, "name");
  });

  it("an object with one nested list is still a record when its path names one thing", () => {
    const team = op("get_team", "GET", "/teams/{id}", { type: "object", properties: { name: { type: "string" }, members: { type: "array", items: user } } });
    assert.equal(toolViewSpec(team, false)?.kind, "record");
  });

  it("shows a write as an approval card that knows whether the person is asked", () => {
    assert.deepEqual(
      { kind: toolViewSpec(createUser, true)?.kind, asks: toolViewSpec(createUser, true)?.asks },
      { kind: "write", asks: true },
    );
    assert.equal(toolViewSpec(deleteUser, false)?.kind, "write");
  });

  it("leaves an undocumented answer to the page, which picks from the data", () => {
    assert.equal(toolViewSpec(ping, false)?.kind, "auto");
    assert.equal(toolViewSpec(op("bare", "GET", "/bare", undefined), false)?.kind, "auto");
  });

  it("follows the owner's choices from MCP Studio", () => {
    assert.equal(toolViewSpec({ ...listUsers, view: { kind: "none" } }, false), undefined);
    const picked = toolViewSpec({ ...listUsers, view: { columns: ["email", "id"] } }, false);
    assert.deepEqual(picked?.columns, [{ key: "email", label: "Email" }, { key: "id", label: "Id" }]);
    const record = toolViewSpec({ ...listUsers, view: { kind: "record", title: "has_more" } }, false);
    assert.deepEqual({ kind: record?.kind, title: record?.titleField }, { kind: "record", title: "has_more" });
  });
});

describe("viewTheme", () => {
  it("takes the docs branding, and never lets a malformed value into the page", () => {
    assert.deepEqual(viewTheme({ accent: "#0f766e", font: "Inter", radius: "sharp" }), { accent: "#0f766e", font: "Inter", radius: 2 });
    assert.deepEqual(viewTheme({ accent: "red;} body{display:none", font: "x\"><script>", radius: "sharp" }), { accent: "#6366f1", radius: 2 });
    assert.deepEqual(viewTheme(undefined), { accent: "#6366f1", radius: 8 });
  });
});

// ── The extension's contract ──────────────────────────────────────────────────

describe("result views over MCP", () => {
  it("points every listed operation at a page, in the extension's tool metadata", async () => {
    const client = await connect({ toolMode: "all" });
    const { tools } = await client.listTools();
    for (const tool of tools.filter((t) => t.name !== "practice_control")) {
      const uri = uriOf(tool);
      assert.ok(uri?.startsWith("ui://octri/view/"), `${tool.name} has no view`);
      assert.equal((tool._meta as Meta)["ui/resourceUri"], uri, "the flat key earlier hosts read");
      assert.deepEqual(validates("McpUiToolMeta", tool._meta?.["ui"]), [], `${tool.name}'s _meta.ui`);
    }
    assert.equal(uriOf(tools.find((t) => t.name === "practice_control") ?? {}), undefined, "only operations have views");
  });

  it("in search mode points call_tool and call_read_tool at the shared page", async () => {
    const client = await connect({ toolMode: "search" });
    const { tools } = await client.listTools();
    const shared = uriOf(tools.find((t) => t.name === "call_tool") ?? {});
    assert.match(shared ?? "", /^ui:\/\/octri\/view\/_call\/[0-9a-f]{8}$/);
    assert.equal(uriOf(tools.find((t) => t.name === "call_read_tool") ?? {}), shared);
    assert.equal(uriOf(tools.find((t) => t.name === "search_tools") ?? {}), undefined);
  });

  it("serves every page as the extension requires, and passes its schema", async () => {
    const client = await connect({ toolMode: "all" });
    const { tools } = await client.listTools();
    const { resources } = await client.listResources();
    const listed = resources.filter((r) => r.uri.startsWith("ui://"));
    assert.equal(listed.length, 1, "the shared page is listed for review");
    const uris = [...tools.map(uriOf).filter((u): u is string => u !== undefined), ...listed.map((r) => r.uri)];
    assert.equal(uris.length, 7);
    for (const entry of listed) {
      assert.equal(entry.mimeType, VIEW_MIME_TYPE);
      assert.deepEqual(validates("McpUiResourceMeta", entry._meta?.["ui"]), [], `${entry.uri} listing`);
    }
    for (const uri of uris) {
      const { contents } = await client.readResource({ uri });
      assert.equal(contents.length, 1);
      const content = contents[0];
      assert.ok(content !== undefined && "text" in content);
      assert.equal(content.uri, uri);
      assert.equal(content.mimeType, "text/html;profile=mcp-app");
      assert.match(content.text, /^<!DOCTYPE html>\n<html lang="en">\n<head>[^]*<\/head>\n<body>[^]*<\/body>\n<\/html>$/);
      assert.deepEqual(validates("McpUiResourceMeta", content._meta?.["ui"]), [], `${uri} contents`);
    }
  });

  it("gives each page a policy that allows its own script and style by hash, and nothing remote", async () => {
    const client = await connect({ toolMode: "all" });
    const { tools } = await client.listTools();
    for (const uri of tools.map(uriOf).filter((u): u is string => u !== undefined)) {
      const { contents } = await client.readResource({ uri });
      const content = contents[0];
      assert.ok(content !== undefined && "text" in content);
      const html = content.text;
      // What the host is asked to allow: no domain of any kind.
      const csp = (content._meta?.["ui"] as { csp?: Record<string, unknown[]> }).csp ?? {};
      for (const [key, list] of Object.entries(csp)) assert.deepEqual(list, [], `${uri} declares ${key}`);
      // What the page allows itself.
      const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)?.[1];
      assert.ok(policy !== undefined, `${uri} has no policy`);
      assert.doesNotMatch(policy, /unsafe-eval|unsafe-inline|unsafe-hashes|wasm-unsafe-eval|\*|https?:|wss?:|'self'|blob:/);
      const directives = new Map(policy.split(";").map((d) => d.trim().split(/\s+/)).map(([name, ...values]) => [name ?? "", values]));
      assert.deepEqual(directives.get("default-src"), ["'none'"]);
      for (const name of ["connect-src", "frame-src", "object-src", "base-uri", "form-action", "font-src", "worker-src"]) {
        assert.deepEqual(directives.get(name), ["'none'"], `${uri} ${name}`);
      }
      const sha = (text: string) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;
      const scripts = [...html.matchAll(/<script>([^]*?)<\/script>/g)].map((m) => sha(m[1] ?? ""));
      const styles = [...html.matchAll(/<style>([^]*?)<\/style>/g)].map((m) => sha(m[1] ?? ""));
      assert.deepEqual(directives.get("script-src"), scripts, "exactly the page's own script");
      assert.deepEqual(directives.get("style-src"), styles, "exactly the page's own style");
      assert.equal(scripts.length, 1);
      assert.doesNotMatch(html, /<script[^>]*\bsrc=|<link\b|@import|url\(|<iframe|<object|<embed|https?:\/\//i, `${uri} reaches out`);
      assert.doesNotMatch(html, /\beval\(|new Function|innerHTML|outerHTML|insertAdjacentHTML|document\.write/, `${uri} builds code or markup from text`);
    }
  });

  it("refuses an address that names no view, and turns everything off with the owner's switch", async () => {
    const client = await connect({ toolMode: "all" });
    await assert.rejects(client.readResource({ uri: "ui://octri/view/nope/00000000" }), /Unknown resource/);
    const off = await connect({ toolMode: "all", manifest: manifest({ views: false }) });
    const { tools } = await off.listTools();
    assert.deepEqual(tools.map(uriOf).filter((u) => u !== undefined), []);
    assert.deepEqual((await off.listResources()).resources.filter((r) => r.uri.startsWith("ui://")), []);
    await assert.rejects(off.readResource({ uri: "ui://octri/view/_call/00000000" }), /Unknown resource/);
    const result = await off.callTool({ name: "get_user", arguments: { id: "usr_1" } });
    assert.equal(result._meta?.[VIEW_META_KEY], undefined);
  });

  it("leaves the text and the structured content exactly as a client without the extension gets them", async () => {
    const on = await connect({ toolMode: "all" });
    const off = await connect({ toolMode: "all", manifest: manifest({ views: false }) });
    const calls: [string, Record<string, unknown>][] = [
      ["list_users", {}],
      ["search_users", {}],
      ["get_user", { id: "usr_1" }],
      ["create_user", {}],
      ["delete_user", { id: "usr_2" }],
    ];
    for (const [name, args] of calls) {
      const withView = await on.callTool({ name, arguments: args });
      const without = await off.callTool({ name, arguments: args });
      // The fence's boundary is new on every call; everything else must match.
      const unfenced = (content: unknown) => JSON.stringify(content).replace(/boundary=\\"[0-9a-f]{16}\\"/g, 'boundary=\\"b\\"');
      assert.equal(unfenced(withView.content), unfenced(without.content), `${name} text`);
      assert.deepEqual(withView.structuredContent, without.structuredContent, `${name} structured content`);
      assert.equal(withView.isError, without.isError);
      const spec = withView._meta?.[VIEW_META_KEY] as { tool?: string } | undefined;
      assert.equal(spec?.tool, name, `${name} carries its view for the shared page`);
    }
  });

  it("carries the operation's view on a call_tool result", async () => {
    const client = await connect({ toolMode: "search" });
    const result = await client.callTool({ name: "call_tool", arguments: { name: "list_users", arguments: {} } });
    const spec = result._meta?.[VIEW_META_KEY] as { kind?: string; rows?: string[] } | undefined;
    assert.deepEqual({ kind: spec?.kind, rows: spec?.rows }, { kind: "table", rows: ["data"] });
  });
});
