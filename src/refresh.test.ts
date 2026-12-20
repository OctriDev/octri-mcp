import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { createServer } from "./core.js";

import type { OperationTool, ToolManifest } from "./core.js";

// A static source the host keeps current (Octri's hosted server after a
// publish or a rollback): an open session is told to list again when a call
// finds a different manifest than its last listing, and lists the new one,
// with no reconnect. Over the SDK's in-memory transport, no upstream needed.

function tool(name: string): OperationTool {
  return {
    slug: `get-${name}`,
    name,
    description: `${name} description.`,
    deprecated: false,
    inputSchema: { type: "object", properties: {} },
    http: { method: "GET", path: `/${name}`, pathParams: [], queryParams: [], bodyParams: [], constants: [] },
    policy: "auto",
  };
}

const manifest = (names: string[], extra: Partial<ToolManifest> = {}): ToolManifest => ({
  baseUrl: "http://127.0.0.1:9",
  auth: "none",
  tools: names.map(tool),
  ...extra,
});

async function connect(first: ToolManifest) {
  let current = first;
  let refreshes = 0;
  const server = createServer({
    source: {
      kind: "static",
      manifest: first,
      refresh: async () => {
        refreshes += 1;
        return current;
      },
    },
    env: { prefix: "ACME", vars: {} },
    status: false,
    fetch: async () => new Response('{"ok":true}', { status: 200, headers: { "content-type": "application/json" } }),
  });
  const client = new Client({ name: "refresh-test", version: "1" });
  const told: number[] = [];
  client.setNotificationHandler("notifications/tools/list_changed", () => {
    told.push(Date.now());
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return {
    client,
    told,
    set: (next: ToolManifest) => {
      current = next;
    },
    refreshes: () => refreshes,
  };
}

const names = async (client: Client) => (await client.listTools()).tools.map((t) => t.name).filter((n) => /^op_/.test(n)).sort();
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("a static source the host keeps current", () => {
  it("tells an open session once when a call finds a new manifest, and lists it", async () => {
    const { client, told, set } = await connect(manifest(["op_a", "op_b"]));
    assert.deepEqual(await names(client), ["op_a", "op_b"]);

    set(manifest(["op_a", "op_c"]));
    await client.callTool({ name: "op_a", arguments: {} });
    await settle();
    assert.equal(told.length, 1);
    assert.deepEqual(await names(client), ["op_a", "op_c"]);

    // Listed again: nothing new, nothing told.
    await client.callTool({ name: "op_a", arguments: {} });
    await settle();
    assert.equal(told.length, 1);
    await client.close();
  });

  it("says nothing while the host hands back the same manifest", async () => {
    const { client, told, refreshes } = await connect(manifest(["op_a"]));
    await names(client);
    for (let i = 0; i < 3; i++) await client.callTool({ name: "op_a", arguments: {} });
    await settle();
    assert.equal(told.length, 0);
    // Asked on every request: how often it really checks is the host's choice.
    assert.ok(refreshes() >= 4);
    await client.close();
  });

  it("tells it with change notices off, and for a change no release counts (the listing mode)", async () => {
    const { client, told, set } = await connect(manifest(["op_a", "op_b"], { toolMode: "all" }));
    await names(client);
    set(manifest(["op_a", "op_b"], { toolMode: "search" }));
    await client.callTool({ name: "op_a", arguments: {} });
    await settle();
    assert.equal(told.length, 1);
    const listed = (await client.listTools()).tools.map((t) => t.name);
    assert.ok(listed.includes("search_tools"));
    await client.close();
  });

  it("sends one notice, not two, when the release moved with the manifest", async () => {
    const changes = (release: number) => ({ release, history: [{ release, at: new Date().toISOString(), tools: [] }] });
    const { client, told, set } = await connect(manifest(["op_a"], { changes: changes(1) }));
    await names(client);
    set(manifest(["op_a", "op_b"], { changes: changes(2) }));
    await client.callTool({ name: "op_a", arguments: {} });
    await settle();
    assert.equal(told.length, 1);
    await client.close();
  });
});
