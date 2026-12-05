import assert from "node:assert/strict";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

// The MCP Bundle unzips to server/index.js with no package.json above it, so
// the version comes from scripts/bundle.mjs. The 1.x bundles reported 0.0.0.

describe("the bundled server", () => {
  const metadata = http.createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ tools: [], baseUrl: "http://127.0.0.1:9", auth: "none" }));
  });
  let apiUrl = "";
  // Laid out as scripts/pack-mcpb.mjs stages it, outside this package, so no
  // package.json of ours sits above the server.
  const extension = mkdtempSync(join(tmpdir(), "octri-mcpb-"));

  before(async () => {
    metadata.listen(0, "127.0.0.1");
    await once(metadata, "listening");
    const address = metadata.address();
    assert.ok(address !== null && typeof address !== "string");
    apiUrl = `http://127.0.0.1:${address.port}`;
    mkdirSync(join(extension, "server"));
    copyFileSync(fileURLToPath(new URL("../bundle/server.js", import.meta.url)), join(extension, "server", "index.js"));
    writeFileSync(join(extension, "server", "package.json"), JSON.stringify({ private: true, type: "module" }));
  });

  after(() => {
    metadata.close();
    rmSync(extension, { recursive: true, force: true });
  });

  it("reports the package version in the handshake", async () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined && !/^(OCTRI_|MCP_|PORT$)/.test(entry[0]),
      ),
    );
    const client = new Client({ name: "bundle-version", version: "1" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [join(extension, "server", "index.js")],
        cwd: extension,
        env: { ...env, OCTRI_PROJECT_ID: "fixture", OCTRI_API_URL: apiUrl, OCTRI_TELEMETRY: "0" },
        stderr: "pipe",
      }),
    );
    try {
      assert.equal(client.getServerVersion()?.version, pkg.version);
    } finally {
      await client.close();
    }
  });
});
