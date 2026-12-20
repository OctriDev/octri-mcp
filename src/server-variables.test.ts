import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildOperationRequest, resolveBaseUrl, type McpToolsResponse, type OperationTool } from "./operations.js";
import { practiceManifest } from "./practice.js";
import {
  checkServerVariable,
  fillBaseUrlTemplate,
  serverVariableEnv,
  serverVariableHeader,
  type BaseUrlTemplate,
  type ServerVariable,
} from "./server-variables.js";

// Zendesk's template once the API pinned `domain`: each caller picks a subdomain.
const subdomain: ServerVariable = {
  name: "subdomain",
  default: "example",
  header: "x-octri-server-subdomain",
  env: "SERVER_SUBDOMAIN",
};
const region: ServerVariable = {
  name: "region",
  default: "us",
  enum: ["us", "eu"],
  header: "x-octri-server-region",
  env: "SERVER_REGION",
};
const ZENDESK: BaseUrlTemplate = { url: "https://{subdomain}.zendesk.com", variables: [subdomain] };

const listTickets: OperationTool = {
  slug: "list-tickets",
  name: "list_tickets",
  description: "List tickets",
  inputSchema: { type: "object", properties: {} },
  deprecated: false,
  http: { method: "GET", path: "/api/v2/tickets", pathParams: [], queryParams: [], bodyParams: [], constants: [] },
};
const manifest: McpToolsResponse = {
  tools: [listTickets],
  baseUrl: "https://example.zendesk.com",
  auth: "bearer",
  baseUrlTemplate: ZENDESK,
};
const env = (vars: NodeJS.ProcessEnv) => ({ prefix: "OCTRI", vars });

describe("server variable names", () => {
  it("reads as a kebab header and a snake variable", () => {
    assert.equal(serverVariableHeader("subdomain"), "x-octri-server-subdomain");
    assert.equal(serverVariableHeader("Site_Name"), "x-octri-server-site-name");
    assert.equal(serverVariableEnv("subdomain"), "SERVER_SUBDOMAIN");
    assert.equal(serverVariableEnv("site-name"), "SERVER_SITE_NAME");
  });
});

describe("checkServerVariable", () => {
  it("takes one DNS label, in lower case", () => {
    assert.deepEqual(checkServerVariable(subdomain, "acme"), { ok: true, value: "acme" });
    assert.deepEqual(checkServerVariable(subdomain, " Acme-Support "), { ok: true, value: "acme-support" });
    assert.deepEqual(checkServerVariable(subdomain, "a".repeat(63)), { ok: true, value: "a".repeat(63) });
  });

  it("refuses anything that could add a host, port, path or credentials", () => {
    for (const value of [
      "acme.evil.com",
      "evil.com/",
      "acme/../x",
      "user@evil",
      "acme:8080",
      "acme?x=1",
      "acme#x",
      "-acme",
      "acme-",
      "",
      "a".repeat(64),
      "ac me",
      "acmé",
    ]) {
      const checked = checkServerVariable(subdomain, value);
      assert.equal(checked.ok, false, value);
      // The error names the header, never the refused value.
      if (!checked.ok && value.trim() !== "") assert.ok(!checked.error.includes(value.trim()), value);
    }
  });

  it("takes only a listed value when the spec lists them", () => {
    assert.deepEqual(checkServerVariable(region, "eu"), { ok: true, value: "eu" });
    const refused = checkServerVariable(region, "ap");
    assert.equal(refused.ok, false);
    if (!refused.ok) assert.match(refused.error, /must be one of: us, eu/);
  });
});

describe("fillBaseUrlTemplate", () => {
  it("fills the caller's value, else the default", () => {
    assert.deepEqual(fillBaseUrlTemplate(ZENDESK, { subdomain: "acme" }), { ok: true, url: "https://acme.zendesk.com" });
    assert.deepEqual(fillBaseUrlTemplate(ZENDESK, {}), { ok: true, url: "https://example.zendesk.com" });
  });

  it("refuses a value that fails its check rather than filling it", () => {
    assert.equal(fillBaseUrlTemplate(ZENDESK, { subdomain: "evil.com/x" }).ok, false);
  });
});

describe("resolveBaseUrl", () => {
  it("fills the template from OCTRI_SERVER_* variables", () => {
    assert.deepEqual(resolveBaseUrl(manifest, env({ OCTRI_SERVER_SUBDOMAIN: "acme" })), { ok: true, url: "https://acme.zendesk.com" });
    assert.deepEqual(resolveBaseUrl(manifest, env({})), { ok: true, url: "https://example.zendesk.com" });
  });

  it("lets the end user's own base URL win over the template", () => {
    const resolved = resolveBaseUrl(manifest, env({ OCTRI_API_BASE_URL: "https://sandbox.example.test/", OCTRI_SERVER_SUBDOMAIN: "acme" }));
    assert.deepEqual(resolved, { ok: true, url: "https://sandbox.example.test" });
  });

  it("names a branded build's own variable when a value is refused, never the Octri header", () => {
    const resolved = resolveBaseUrl(manifest, { prefix: "ACME", vars: { ACME_SERVER_SUBDOMAIN: "evil.com" } });
    assert.equal(resolved.ok, false);
    if (!resolved.ok) {
      assert.match(resolved.error, /^ACME_SERVER_SUBDOMAIN must be/);
      assert.doesNotMatch(resolved.error, /octri/i);
    }
  });

  it("reads a branded build's own prefix", () => {
    assert.deepEqual(resolveBaseUrl(manifest, { prefix: "ACME", vars: { ACME_SERVER_SUBDOMAIN: "help" } }), {
      ok: true,
      url: "https://help.zendesk.com",
    });
  });
});

describe("a call with server variables", () => {
  it("goes to the caller's tenant", () => {
    const built = buildOperationRequest(listTickets, manifest, {}, env({ OCTRI_SERVER_SUBDOMAIN: "acme", OCTRI_API_TOKEN: "t" }));
    assert.equal(built.ok, true);
    if (built.ok) assert.equal(built.request.url.href, "https://acme.zendesk.com/api/v2/tickets");
  });

  it("is refused, and sends nothing, when a value fails its check", () => {
    const built = buildOperationRequest(listTickets, manifest, {}, env({ OCTRI_SERVER_SUBDOMAIN: "evil.com#" }));
    assert.equal(built.ok, false);
    if (!built.ok) assert.match(built.text, /OCTRI_SERVER_SUBDOMAIN must be letters, digits and hyphens/);
  });

  it("goes to the practice host in practice mode, whatever the caller set", () => {
    const practiced = practiceManifest(manifest);
    assert.equal(practiced.baseUrlTemplate, undefined);
    const resolved = resolveBaseUrl(practiced, env({ OCTRI_SERVER_SUBDOMAIN: "acme" }));
    assert.ok(resolved.ok && !resolved.url.includes("zendesk"));
  });
});

describe("an API key's header", () => {
  const keyed: McpToolsResponse = { tools: [listTickets], baseUrl: "https://acme.zendesk.com/api/v2", auth: "apiKey" };
  const headerOf = (meta: McpToolsResponse, vars: Record<string, string>, name: string) => {
    const built = buildOperationRequest(listTickets, meta, {}, env(vars));
    assert.equal(built.ok, true);
    return built.ok ? built.request.headers.get(name) : null;
  };

  it("is the one the spec names, when the caller names none", () => {
    // Production, 2026-12-18: a key sent in X-API-Key to an API that reads X-Token was refused upstream.
    const meta = { ...keyed, authHeader: "X-Token" };
    assert.equal(headerOf(meta, { OCTRI_API_KEY: "k1" }, "X-Token"), "k1");
    assert.equal(headerOf(meta, { OCTRI_API_KEY: "k1" }, "X-API-Key"), null);
  });

  it("is the caller's own when they name one, and X-API-Key when nobody does", () => {
    assert.equal(headerOf({ ...keyed, authHeader: "X-Token" }, { OCTRI_API_KEY: "k2", OCTRI_API_KEY_HEADER: "Api-Key" }, "Api-Key"), "k2");
    assert.equal(headerOf(keyed, { OCTRI_API_KEY: "k3" }, "X-API-Key"), "k3");
  });
});
