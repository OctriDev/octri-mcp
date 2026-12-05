import assert from "node:assert/strict";
import { once } from "node:events";
import http, { type Server } from "node:http";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { OperationTool } from "./index.js";

// The stdio entry point serves both protocol eras: a 2025 client that sends
// initialize, and a 2026-07-28 client that probes with server/discover and
// sends each request on its own. These run the real entry point with the
// official client.

async function listen(server: Server): Promise<number> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address !== null && typeof address !== "string");
  return address.port;
}

function tool(name: string, method: string, policy: "auto" | "confirm"): OperationTool {
  return {
    name,
    slug: name,
    description: name,
    deprecated: false,
    policy,
    inputSchema: { type: "object", properties: {}, required: [] },
    http: { method, path: `/${name}`, pathParams: [], queryParams: [], bodyParams: [], constants: [] },
  };
}

describe("stdio in both protocol eras", () => {
  const hits: string[] = [];
  const upstream = http.createServer((req, res) => {
    hits.push(`${req.method ?? ""} ${req.url ?? ""}`);
    res.setHeader("content-type", "application/json");
    res.end("{}");
  });
  const metadata = http.createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ tools, baseUrl: upstreamUrl, auth: "none" }));
  });
  const tools = [tool("listPets", "GET", "auto"), tool("deletePet", "DELETE", "confirm")];
  let upstreamUrl = "";
  let apiUrl = "";

  before(async () => {
    upstreamUrl = `http://127.0.0.1:${await listen(upstream)}`;
    apiUrl = `http://127.0.0.1:${await listen(metadata)}`;
  });

  after(() => {
    upstream.close();
    metadata.close();
  });

  async function connect(negotiation: "legacy" | "auto", approval: "accept" | "decline") {
    const client = new Client(
      { name: "stdio-eras", version: "1" },
      { capabilities: { elicitation: {} }, versionNegotiation: { mode: negotiation } },
    );
    const prompts: string[] = [];
    client.setRequestHandler("elicitation/create", async (request) => {
      prompts.push(request.params.message);
      return { action: approval, content: {} };
    });
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined && !/^(OCTRI_|MCP_|PORT$)/.test(entry[0]),
      ),
    );
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL("./index.js", import.meta.url))],
      env: { ...env, OCTRI_PROJECT_ID: "fixture", OCTRI_API_URL: apiUrl, OCTRI_TELEMETRY: "0" },
      stderr: "pipe",
    });
    await client.connect(transport);
    return { client, prompts };
  }

  for (const negotiation of ["legacy", "auto"] as const) {
    const era = negotiation === "auto" ? "2026-07-28" : "2025";
    it(`asks before an ask-first tool and acts on the answer, for a ${era} client`, async () => {
      const declining = await connect(negotiation, "decline");
      if (negotiation === "auto") assert.equal(declining.client.getNegotiatedProtocolVersion(), "2026-07-28");
      else assert.notEqual(declining.client.getNegotiatedProtocolVersion(), "2026-07-28");
      const before = hits.length;
      const declined = await declining.client.callTool({ name: "deletePet", arguments: {} });
      assert.equal(declined.isError, true);
      assert.equal(hits.length, before);
      await declining.client.close();

      const approving = await connect(negotiation, "accept");
      const sent = await approving.client.callTool({ name: "deletePet", arguments: {} });
      assert.notEqual(sent.isError, true, JSON.stringify(sent.content));
      assert.equal(approving.prompts.length, 1);
      assert.deepEqual(hits.slice(before), ["DELETE /deletePet"]);
      await approving.client.close();
    });
  }
});
