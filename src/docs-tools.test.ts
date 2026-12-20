import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";

import { ApiError } from "./api-client.js";
import { createServer } from "./core.js";
import {
  DOCS_TOOL_EXAMPLES,
  docsArgumentProblem,
  formatChangelog,
  formatEndpoint,
  formatNav,
  formatSdkMethodIndex,
  formatSearchResults,
  htmlToText,
  type NavResponse,
  runDocsTool,
  SEARCH_QUERY_MAX_CHARS,
  TOOLS,
} from "./docs-tools.js";

const guide = (slug: string, groupSlug: string) => ({ slug, title: slug, type: "guide", groupSlug });
const endpoint = (n: number) => ({ slug: `get-things-${n}`, title: `Thing ${n}`, type: "endpoint", method: "GET", path: `/things/${n}` });

describe("list_endpoints", () => {
  // A tabbed site's top-level `sections` is only its first tab, which held the
  // guides: every showcase listed 0 of its endpoints.
  it("lists the endpoints of every tab, not only the first", () => {
    const nav: NavResponse = {
      sections: [{ title: "Get started", items: [guide("quickstart", "get-started")] }],
      tabs: [
        { label: "Overview", sections: [{ title: "Get started", items: [guide("quickstart", "get-started")] }] },
        { label: "API Reference", sections: [{ title: "Domains", items: [endpoint(1), endpoint(2)] }] },
      ],
    };
    const text = formatNav(nav, undefined);
    assert.match(text, /## API Reference/);
    assert.match(text, /`GET \/things\/1` \(slug: `get-things-1`\)/);
    assert.match(text, /\(guide, slug: `quickstart`, groupSlug: `get-started`\)/);
  });

  it("gives a link its URL, not a slug no tool can read", () => {
    const nav: NavResponse = {
      sections: [{ title: "Resources", items: [{ slug: "https://example.com/docs", title: "Vendor docs", type: "link" }] }],
    };
    assert.equal(formatNav(nav, undefined), "### Resources\n  - **Vendor docs**: https://example.com/docs");
  });

  it("lists a large API's sections with counts, and one section in full", () => {
    const items = Array.from({ length: 200 }, (_, i) => endpoint(i));
    const nav: NavResponse = {
      sections: [],
      tabs: [{ label: "API Reference", sections: [{ title: "Things", items }, { title: "Other", items: [endpoint(999)] }] }],
    };
    const compact = formatNav(nav, undefined);
    assert.match(compact, /^201 endpoints, too many to list at once/);
    assert.match(compact, /### Things\n {2}- 200 endpoints/);
    assert.doesNotMatch(compact, /get-things-5`/);
    const one = formatNav(nav, "things");
    assert.equal((one.match(/`GET /g) ?? []).length, 200);
  });
});

describe("get_endpoint", () => {
  it("prints the documentation the page route nests under content", () => {
    const text = formatEndpoint({
      project: { name: "Resend" },
      spec: { version: "1.5.1" },
      page: {
        slug: "get-domains",
        title: "List domains",
        method: "GET",
        path: "/domains",
        content: {
          description: "Lists domains in the account.",
          parameters: [{ name: "limit", in: "query", required: false, description: "Between 1 and 100." }],
          responses: { "200": { description: "A list of domains." } },
          codeExamples: [{ language: "curl", code: "curl https://api.resend.com/domains" }],
        },
      },
    });
    assert.match(text, /Lists domains in the account\./);
    assert.match(text, /- \*\*limit\*\* \(query\): Between 1 and 100\./);
    assert.match(text, /- \*\*200\*\*: A list of domains\./);
    assert.match(text, /```curl\ncurl https:\/\/api\.resend\.com\/domains\n```/);
  });
});

describe("get_sdk_methods without a slug", () => {
  it("lists one line per endpoint and no code", () => {
    const text = formatSdkMethodIndex({
      languages: ["typescript"],
      endpoints: [
        { slug: "get-domains", title: "List domains", method: "GET", path: "/domains", methodName: "domainsList", snippets: { typescript: "client.domains.list()" } },
      ],
    });
    assert.match(text, /^- \*\*List domains\*\* `GET \/domains` \(slug: `get-domains`\)/);
    assert.doesNotMatch(text, /client\.domains/);
    assert.doesNotMatch(text, /domainsList/);
  });
});

const meta = { project: { name: "Acme API" }, spec: { version: "2024-08-01" } };

describe("formatEndpoint", () => {
  it("reads the documentation the public pages route nests under content", () => {
    const text = formatEndpoint({
      ...meta,
      page: {
        slug: "post-customers",
        title: "Create a customer",
        method: "POST",
        path: "/customers",
        content: {
          description: "Creates a customer you can bill.",
          parameters: [{ name: "Idempotency-Key", in: "header", required: false, description: "Makes a retry safe." }],
          requestBody: {
            contentType: "application/json",
            fields: [
              { name: "name", type: "string", description: "", required: true },
              { name: "email", type: "string", description: "Where invoices go.", required: true },
            ],
          },
          responses: { "201": { description: "The customer that was created." } },
          codeExamples: [{ language: "curl", code: "curl -X POST https://api.acme.com/v1/customers" }],
        },
      },
    });
    assert.match(text, /^Creates a customer you can bill\.$/m);
    assert.match(text, /^- \*\*Idempotency-Key\*\* \(header\): Makes a retry safe\.$/m);
    assert.match(text, /^## Request body \(application\/json\)$/m);
    // An empty description adds no dangling colon.
    assert.match(text, /^- \*\*name\*\* \(string\) \*\(required\)\*$/m);
    assert.match(text, /^- \*\*email\*\* \(string\) \*\(required\)\*: Where invoices go\.$/m);
    assert.match(text, /^- \*\*201\*\*: The customer that was created\.$/m);
    assert.match(text, /curl -X POST https:\/\/api\.acme\.com\/v1\/customers/);
  });

  it("still reads the same fields at the top of the page", () => {
    const text = formatEndpoint({
      ...meta,
      page: {
        slug: "get-customers",
        title: "List customers",
        description: "Every customer, newest first.",
        responses: { "200": { description: "A page of customers." } },
      },
    });
    assert.match(text, /^Every customer, newest first\.$/m);
    assert.match(text, /^- \*\*200\*\*: A page of customers\.$/m);
  });

  it("leaves out a description that only repeats the title, and marks a deprecated endpoint", () => {
    const text = formatEndpoint({
      ...meta,
      page: {
        slug: "get-legacy",
        title: "Legacy report",
        content: { description: "Legacy report", deprecated: true, deprecationNote: "Use the usage report." },
      },
    });
    assert.equal(text.match(/Legacy report/g)?.length, 1);
    assert.match(text, /^\*\*Deprecated\.\*\* Use the usage report\.$/m);
  });
});

describe("formatChangelog", () => {
  const entry = {
    id: "c1",
    fromVersion: "1.0.0",
    toVersion: "1.1.0",
    hasBreakingChanges: true,
    generatedAt: "2026-10-07T17:39:36.113Z",
  };

  it("lists what changed from the entry's diff when it has no markdown", () => {
    const diffRaw = JSON.stringify({
      endpoints: [
        { method: "POST", path: "/customers", status: "added", changes: [] },
        {
          method: "GET",
          path: "/invoices",
          status: "changed",
          changes: [
            { description: "Query parameter `status` was removed", breaking: "breaking" },
            { description: "Response field `total` was added", breaking: "non_breaking" },
          ],
        },
        { method: "GET", path: "/events", status: "unchanged", changes: [] },
      ],
    });
    const text = formatChangelog([{ ...entry, markdown: null, summary: null, diffRaw }], false);
    assert.match(text, /^- \*\*POST \/customers\*\* added$/m);
    assert.match(text, /^- \*\*GET \/invoices\*\* changed$/m);
    assert.match(text, /^ {2}- Query parameter `status` was removed \(breaking\)$/m);
    assert.match(text, /^ {2}- Response field `total` was added$/m);
    assert.doesNotMatch(text, /\/events/);
  });

  // A free entry has no markdown, so its deprecations and broken SDK methods
  // come from the structured fields the detail route sends on every plan.
  it("lists deprecations and SDK impact for an entry with no markdown", () => {
    const text = formatChangelog([{
      ...entry,
      markdown: null,
      diffRaw: "{}",
      sdkImpact: { packageVersion: "2.4.0", methods: [{ kind: "removed", method: "DELETE", path: "/pets/{id}", name: "deletePet" }] },
      deprecations: [
        { kind: "deprecated", slug: "get-pets", method: "GET", path: "/pets", note: "Use /v2/pets." },
        { kind: "noteRemoved", slug: "get-old" },
      ],
    }], false);
    assert.match(text, /^Shipped in SDK v2\.4\.0\.$/m);
    assert.match(text, /^- `deletePet\(\)` is gone: the endpoint was removed\.$/m);
    assert.match(text, /^- `GET \/pets` is now deprecated\. Use \/v2\/pets\.$/m);
    assert.match(text, /^- `get-old` deprecation notice removed\.$/m);
  });

  it("does not repeat release notes a paid entry's markdown already has", () => {
    const text = formatChangelog([{
      ...entry,
      markdown: "### Deprecations\n\n- `GET /pets` is now deprecated.",
      deprecations: [{ kind: "deprecated", slug: "get-pets", method: "GET", path: "/pets" }],
    }], false);
    assert.equal(text.match(/### Deprecations/g)?.length, 1);
  });

  it("prefers the entry's markdown, and keeps the heading when the diff can't be read", () => {
    assert.match(formatChangelog([{ ...entry, markdown: "Written notes.", diffRaw: "{}" }], false), /Written notes\./);
    const bare = formatChangelog([{ ...entry, diffRaw: "not json" }], false);
    assert.match(bare, /^## 1\.0\.0 → 1\.1\.0 \(\*\*Breaking changes\*\*\)$/m);
  });
});

describe("reading a guide found by search_docs or list_endpoints", () => {
  it("prints a guide's groupSlug, which get_guide needs to find it", () => {
    const text = formatSearchResults([
      { slug: "tool-groups", title: "Tool groups", type: "guide", groupSlug: "mcp" },
      { slug: "get-users", title: "List users", type: "endpoint", method: "GET", path: "/users" },
    ]);
    assert.match(text, /^1\. \*\*Tool groups\*\* \(guide\)\n {3}Slug: `tool-groups`, groupSlug: `mcp`$/m);
    assert.match(text, /^2\. \*\*List users\*\* `GET \/users`\n {3}Slug: `get-users`$/m);
  });

  it("prints each hit's score, link and the text around the match (spec T9)", () => {
    const text = formatSearchResults([
      {
        slug: "verify-domain", title: "Verify a domain", type: "endpoint", method: "POST", path: "/domains/{id}/verify",
        score: 1, url: "https://docs.example.com/verify-domain", excerpt: "Starts verification\n of the domain.",
      },
      { slug: "domains", title: "Domains", type: "guide", groupSlug: "setup", score: 0.4321 },
    ]);
    assert.match(
      text,
      /^1\. \*\*Verify a domain\*\* `POST \/domains\/\{id\}\/verify` · score 1\.00\n {3}Slug: `verify-domain`\n {3}https:\/\/docs\.example\.com\/verify-domain\n {3}> Starts verification of the domain\.$/m,
    );
    assert.match(text, /^2\. \*\*Domains\*\* \(guide\) · score 0\.43\n {3}Slug: `domains`, groupSlug: `setup`$/m);
  });

  it("lists a guide's groupSlug beside its slug, and an endpoint as before", () => {
    const text = formatNav(
      {
        sections: [
          {
            title: "Guides",
            items: [
              { slug: "quickstart", title: "Quickstart", type: "guide", groupSlug: "start" },
              { slug: "get-users", title: "List users", method: "GET", path: "/users" },
            ],
          },
        ],
      },
      undefined,
    );
    assert.match(text, /^ {2}- \*\*Quickstart\*\* \(guide, slug: `quickstart`, groupSlug: `start`\)$/m);
    assert.match(text, /^ {2}- \*\*List users\*\* `GET \/users` \(slug: `get-users`\)$/m);
  });

  it("keeps a guide's headings and bullets when it turns the page into text", () => {
    const text = htmlToText("<h2 id=\"setup\">Setup</h2><p>Install it.</p><ul><li>One</li><li>Two</li></ul><h3>Next</h3>");
    assert.equal(text, "## Setup\nInstall it.\n\n- One\n- Two\n\n### Next");
  });
});

describe("reading the docs in another language", () => {
  const API = "https://api.test";
  const NOT_SERVED = { status: 404, body: { error: { code: "LOCALE_NOT_SERVED", message: "These docs are not published in that language." } } };
  const META = { status: 200, body: { title: "Acme", localization: { sourceLocale: "en", locales: ["fr", "pt-BR"], suspended: [] } } };
  const page = (localization?: object) => ({
    status: 200,
    body: {
      project: { name: "Acme" },
      spec: { version: "2.0.0" },
      page: { slug: "get-users", title: "Lister les utilisateurs", method: "GET", path: "/users", content: { description: "Renvoie les utilisateurs." } },
      ...(localization !== undefined ? { localization } : {}),
    },
  });

  type Answer = { status: number; body: unknown };
  let answers: [RegExp, Answer][] = [];
  let requested: string[] = [];
  const realFetch = globalThis.fetch;
  const stub: typeof fetch = async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    requested.push(url.slice(API.length));
    const answer = answers.find(([pattern]) => pattern.test(url))?.[1];
    if (answer === undefined) throw new Error(`unexpected request ${url}`);
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "Content-Type": "application/json" } });
  };
  beforeEach(() => {
    answers = [];
    requested = [];
    globalThis.fetch = stub;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("offers locale on the five tools that read the docs' text, and not on the SDK ones", () => {
    const withLocale = TOOLS.filter((t) => t.inputSchema.properties?.["locale"] !== undefined).map((t) => t.name);
    assert.deepEqual(withLocale.sort(), ["get_changelog", "get_endpoint", "get_guide", "list_endpoints", "search_docs"]);
  });

  it("asks the page route for the language and says when the page is still in the source language", async () => {
    answers = [[/\/pages\//, page({ locale: "fr", sourceLocale: "en", total: 12, translated: 1, fallback: true, missing: [] })]];
    const text = await runDocsTool("get_endpoint", { slug: "get-users", locale: "fr" }, API, "p1");
    assert.deepEqual(requested, ["/public/docs/p1/pages/get-users?locale=fr"]);
    assert.match(text, /^> Not translated into `fr` yet: this page is in the source language, `en`\.\n\n# Lister les utilisateurs/);
  });

  it("says how much of a partly translated page is still in the source language", async () => {
    answers = [[/\/pages\//, page({ locale: "fr", sourceLocale: "en", total: 12, translated: 9, fallback: false, missing: ["description"] })]];
    const text = await runDocsTool("get_endpoint", { slug: "get-users", locale: "fr" }, API, "p1");
    assert.match(text, /^> Partly translated into `fr` \(9 of 12 passages\): the rest is in `en`\./);
  });

  it("adds no line to a fully translated page, and sends no locale when none or an empty one is given", async () => {
    answers = [[/\/pages\//, page({ locale: "fr", sourceLocale: "en", total: 12, translated: 12, fallback: false, missing: [] })]];
    assert.match(await runDocsTool("get_endpoint", { slug: "get-users", locale: "fr" }, API, "p1"), /^# Lister/);
    answers = [[/\/pages\//, page()]];
    await runDocsTool("get_endpoint", { slug: "get-users", locale: "  " }, API, "p1");
    await runDocsTool("get_endpoint", { slug: "get-users" }, API, "p1");
    assert.deepEqual(requested.slice(1), ["/public/docs/p1/pages/get-users", "/public/docs/p1/pages/get-users"]);
  });

  it("names the languages the docs are published in at the end of list_endpoints", async () => {
    answers = [
      [/\/nav/, { status: 200, body: { sections: [{ title: "Utilisateurs", items: [{ slug: "get-users", title: "Lister", method: "GET", path: "/users" }] }] } }],
      [/\/meta$/, META],
    ];
    const text = await runDocsTool("list_endpoints", { locale: "fr" }, API, "p1");
    assert.ok(requested.includes("/public/docs/p1/nav?locale=fr"));
    assert.match(text, /### Utilisateurs/);
    assert.match(text, /\n\n\*\*Languages:\*\* `en` \(source\), `fr`, `pt-BR`\. Pass `locale` to read the docs in one of them\.$/);
  });

  it("adds no languages line for docs in one language, or when the languages can't be read", async () => {
    const nav: Answer = { status: 200, body: { sections: [{ title: "Users", items: [{ slug: "get-users", title: "List", method: "GET", path: "/users" }] }] } };
    answers = [[/\/nav/, nav], [/\/meta$/, { status: 200, body: { title: "Acme" } }]];
    assert.doesNotMatch(await runDocsTool("list_endpoints", {}, API, "p1"), /Languages/);
    answers = [[/\/nav/, nav], [/\/meta$/, { status: 500, body: {} }]];
    assert.doesNotMatch(await runDocsTool("list_endpoints", {}, API, "p1"), /Languages/);
  });

  it("turns a language the docs aren't published in into an error naming the ones they are", async () => {
    answers = [[/\/search\?/, NOT_SERVED], [/\/meta$/, META]];
    await assert.rejects(
      runDocsTool("search_docs", { query: "users", locale: "de" }, API, "p1"),
      { message: "These docs are not published in `de`. They are published in `en` (source), `fr`, `pt-BR`. Leave `locale` out to read the source language." },
    );
    assert.equal(requested[0], "/public/docs/p1/search?q=users&locale=de");
  });

  it("keeps the slug advice for a 404 that isn't about the language", async () => {
    answers = [[/\/pages\//, { status: 404, body: { error: { code: "NOT_FOUND", message: "Page not found." } } }]];
    await assert.rejects(runDocsTool("get_endpoint", { slug: "nope", locale: "fr" }, API, "p1"), /Check the slug and projectId/);
  });

  it("finds a guide's group in the source navigation and reads the guide in the language", async () => {
    answers = [
      [/\/nav$/, { status: 200, body: { sections: [{ title: "Start", items: [{ slug: "quickstart", title: "Quickstart", type: "guide", groupSlug: "start" }] }] } }],
      [/\/guides\//, { status: 200, body: { guide: { slug: "quickstart", title: "Démarrage rapide", compiledHtml: "<p>Installez-le.</p>", group: { slug: "start", title: "Commencer" } } } }],
    ];
    const text = await runDocsTool("get_guide", { slug: "quickstart", locale: "fr" }, API, "p1");
    assert.deepEqual(requested, ["/public/docs/p1/nav", "/public/docs/p1/guides/start/quickstart?locale=fr"]);
    assert.equal(text, "# Démarrage rapide\n*Section: Commencer*\n\nInstallez-le.");
  });

  it("reads changelog entries in the language and doesn't fall back to the headings for one the docs aren't in", async () => {
    const list: Answer = { status: 200, body: { changelogs: [{ id: "c1", fromVersion: "1.0.0", toVersion: "2.0.0", hasBreakingChanges: false, summary: { added: 1, removed: 0, modified: 0, breaking: 0 }, generatedAt: "2026-11-01T00:00:00.000Z" }] } };
    answers = [[/\/changelog\/p1$/, list], [/\/changelog\/p1\/c1/, { status: 200, body: { changes: [] } }]];
    await runDocsTool("get_changelog", { locale: "fr" }, API, "p1");
    assert.deepEqual(requested, ["/public/changelog/p1", "/public/changelog/p1/c1?locale=fr"]);

    answers = [[/\/changelog\/p1$/, list], [/\/changelog\/p1\/c1/, NOT_SERVED], [/\/meta$/, META]];
    await assert.rejects(runDocsTool("get_changelog", { locale: "de" }, API, "p1"), /not published in `de`/);
  });
});

describe("a docs tool called with arguments that don't fit its schema", () => {
  const API = "https://api.test";
  // Reads of the docs only: the server also asks for its outage status.
  let requested: string[] = [];
  const realFetch = globalThis.fetch;
  beforeEach(() => {
    requested = [];
    globalThis.fetch = async (input) => {
      const url = input instanceof Request ? input.url : String(input);
      if (/\/public\/(docs|changelog|sdk)\//.test(url)) requested.push(url);
      return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
    };
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  /** A server that serves the docs tools, called the way a client calls it. */
  async function connect(): Promise<Client> {
    const server = createServer({
      source: { kind: "static", manifest: { baseUrl: "https://upstream.test", auth: "bearer", tools: [] }, octri: { apiUrl: API, projectId: "p1" } },
      branding: { name: "docs-test", version: "1.0.0" },
      env: { prefix: "OCTRI", vars: {} },
    });
    const client = new Client({ name: "docs-tools-test", version: "1" }, { capabilities: {} });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    return client;
  }

  const text = (result: Awaited<ReturnType<Client["callTool"]>>): string =>
    (result.content as { text: string }[])[0]?.text ?? "";

  /** A value of some JSON type other than the schema's `type`. */
  const wrongTypeFor = (type: unknown): unknown => (type === "string" ? 42 : "42");

  it("searches with a lone surrogate or an overlong question instead of failing to build the URL", async () => {
    const client = await connect();
    const odd = await client.callTool({ name: "search_docs", arguments: { query: "send \ud800 email" } });
    assert.notEqual(odd.isError, true, text(odd));
    assert.ok(requested.at(-1)?.includes(`q=${encodeURIComponent("send \uFFFD email")}`), requested.at(-1));
    const slug = await client.callTool({ name: "get_endpoint", arguments: { slug: "a\udc00b" } });
    assert.ok(!text(slug).includes("URI malformed"), text(slug));
    const long = await client.callTool({ name: "search_docs", arguments: { query: "domain ".repeat(20_000) } });
    assert.notEqual(long.isError, true, text(long));
    const q = new URL(requested.at(-1) ?? "").searchParams.get("q") ?? "";
    assert.ok(q.length > 0 && q.length <= SEARCH_QUERY_MAX_CHARS, `q has ${q.length} characters`);
    await client.close();
  });

  it("has a valid example call for every docs tool, with every required argument", () => {
    for (const tool of TOOLS) {
      const example = DOCS_TOOL_EXAMPLES[tool.name];
      assert.ok(example !== undefined, `${tool.name} has no example call`);
      assert.equal(docsArgumentProblem(tool, { ...example }), undefined, `${tool.name}'s example does not fit its schema`);
      for (const name of tool.inputSchema.required ?? []) assert.ok(name in example, `${tool.name}'s example leaves out ${name}`);
    }
  });

  it("refuses every required argument missing, of the wrong type or empty, naming it with a valid call, and sends no request", async () => {
    const client = await connect();
    const docsTools = (await client.listTools()).tools.filter((t) => TOOLS.some((d) => d.name === t.name));
    assert.equal(docsTools.length, TOOLS.length);

    let cases = 0;
    for (const tool of docsTools) {
      const example = DOCS_TOOL_EXAMPLES[tool.name] ?? {};
      const exampleText = `A valid call: ${tool.name} ${JSON.stringify(example)}`;
      for (const name of tool.inputSchema.required ?? []) {
        const schema = tool.inputSchema.properties?.[name] as { type?: unknown } | undefined;
        const { [name]: _dropped, ...missing } = example;
        const variants: [string, Record<string, unknown>][] = [
          ["missing", missing],
          ["wrong type", { ...example, [name]: wrongTypeFor(schema?.type) }],
          ["empty", { ...example, [name]: schema?.type === "string" ? "" : null }],
        ];
        if (schema?.type === "string") variants.push(["blank", { ...example, [name]: "   " }]);
        for (const [label, args] of variants) {
          const result = await client.callTool({ name: tool.name, arguments: args });
          const reply = text(result);
          assert.equal(result.isError, true, `${tool.name} ${name} ${label}: not an error: ${reply}`);
          assert.ok(reply.includes(`\`${name}\``), `${tool.name} ${name} ${label}: argument not named: ${reply}`);
          assert.ok(reply.includes(exampleText), `${tool.name} ${name} ${label}: no valid call: ${reply}`);
          cases++;
        }
      }
    }
    // search_docs.query, get_endpoint.slug and get_guide.slug today, four ways each.
    assert.ok(cases >= 12, `only ${cases} cases ran`);
    assert.deepEqual(requested, []);
    await client.close();
  });

  it("refuses an optional argument of the wrong type, naming it with a valid call", async () => {
    const client = await connect();
    for (const tool of TOOLS) {
      const example = DOCS_TOOL_EXAMPLES[tool.name] ?? {};
      const required = new Set(tool.inputSchema.required ?? []);
      for (const [name, schema] of Object.entries(tool.inputSchema.properties ?? {})) {
        if (required.has(name)) continue;
        const result = await client.callTool({ name: tool.name, arguments: { ...example, [name]: wrongTypeFor((schema as { type?: unknown }).type) } });
        assert.equal(result.isError, true, `${tool.name} ${name}`);
        assert.ok(text(result).includes(`\`${name}\``), text(result));
        assert.ok(text(result).includes(`A valid call: ${tool.name} `), text(result));
      }
    }
    assert.deepEqual(requested, []);
    await client.close();
  });

  it("answers in words an agent can act on", async () => {
    const client = await connect();
    assert.equal(
      text(await client.callTool({ name: "search_docs", arguments: {} })),
      'Error: `query` is missing: search_docs needs it, as a string. A valid call: search_docs {"query":"create a webhook"}',
    );
    assert.equal(
      text(await client.callTool({ name: "get_endpoint", arguments: { slug: 7 } })),
      'Error: `slug` must be a string, not a number. search_docs and list_endpoints give each page\'s slug. A valid call: get_endpoint {"slug":"create-webhook"}',
    );
    assert.equal(
      text(await client.callTool({ name: "get_guide", arguments: { slug: " " } })),
      'Error: `slug` is empty: get_guide needs a non-empty value. search_docs and list_endpoints give each page\'s slug. A valid call: get_guide {"slug":"quickstart"}',
    );
    await client.close();
  });

  it("still sends a call that fits, and treats a null optional argument as not given", async () => {
    const client = await connect();
    const result = await client.callTool({ name: "search_docs", arguments: { query: "webhooks", limit: null, locale: null } });
    assert.notEqual(result.isError, true, text(result));
    assert.deepEqual(requested, [`${API}/public/docs/p1/search?q=webhooks`]);
    await client.close();
  });
});

describe("a failed docs read", () => {
  const API = "https://api.test";
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  const answerWith = (status: number, body: unknown, headers: Record<string, string> = {}) => {
    globalThis.fetch = async () =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
  };
  const failure = async (name: string, args: Record<string, unknown>): Promise<string> => {
    try {
      await runDocsTool(name, args, API, "p1");
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
    assert.fail(`${name} did not fail`);
  };

  it("names a fix for every error code the docs routes send", async () => {
    const cases: [number, string | undefined, RegExp][] = [
      [401, "DOCS_LOCKED", /These docs are protected, and this server can't unlock them\. Retrying will fail/],
      [409, "NO_CURRENT_SPEC", /no published API spec yet/],
      [400, "VALIDATION_ERROR", /Leave `projectId` out .* a search `query` of at least 2 characters/],
      [400, "BAD_REQUEST", /refused the arguments of this call/],
      [404, "LOCALE_NOT_SERVED", /not published in that language\. Leave `locale` out/],
      [404, "NOT_FOUND", /Check the slug and projectId: list_endpoints/],
      [429, "rate_limited", /Rate limited by the Octri API\. Wait 60 seconds/],
      [403, undefined, /refused to show this project's docs\. Leave `projectId` out/],
      [418, undefined, /refused this call \(status 418\)\. Retrying it unchanged will fail again/],
      [503, undefined, /failed while answering \(status 503\)\. The arguments are not the cause/],
    ];
    for (const [status, code, advice] of cases) {
      const message = new ApiError(status, code).message;
      assert.match(message, advice, `${status} ${code ?? ""}`);
      assert.doesNotMatch(message, /returned HTTP/);
    }
  });

  it("reads the code and Retry-After from the response", async () => {
    answerWith(429, { statusCode: 429, code: "rate_limited", message: "Too many requests." }, { "Retry-After": "7" });
    assert.equal(await failure("get_endpoint", { slug: "get-users" }), "Rate limited by the Octri API. Wait 7 seconds before the next call, then retry it unchanged.");
    answerWith(400, { error: { code: "VALIDATION_ERROR", message: "Query param 'q' must be at least 2 characters." } });
    assert.match(await failure("search_docs", { query: "x" }), /a search `query` of at least 2 characters/);
    answerWith(502, "<html>Bad gateway</html>");
    assert.match(await failure("list_sdks", {}), /failed while answering \(status 502\)/);
  });

  it("says the API could not be reached instead of passing on the network error", async () => {
    globalThis.fetch = async () => {
      throw new TypeError("fetch failed");
    };
    assert.match(await failure("list_endpoints", {}), /^Could not reach the Octri API\. The arguments are not the cause/);
  });
});

describe("the built server", () => {
  // Every file a user runs: the npm package's dist/ and the single-file
  // bundles (MCP Bundle, customer packages, Cloudflare Worker). Tests aside.
  const dist = new URL("./", import.meta.url);
  const bundle = new URL("../bundle/", import.meta.url);
  const shipped = (dir: URL): URL[] =>
    readdirSync(dir)
      .filter((f) => f.endsWith(".js") && !f.includes(".test."))
      .map((f) => new URL(f, dir));

  it("cannot answer with the generic \"returned HTTP\" text", () => {
    assert.ok(existsSync(new URL("core.js", bundle)), "bundle/ is missing: run the build first");
    const files = [...shipped(dist), ...shipped(bundle)];
    assert.ok(files.some((f) => f.pathname.endsWith("/bundle/worker-core.js")));
    for (const file of files) {
      assert.ok(!readFileSync(file, "utf8").includes("returned HTTP"), `${file.pathname} can still produce "returned HTTP"`);
    }
    // The scan reads the minified code that replaced it, not some other file.
    assert.ok(readFileSync(new URL("core.js", bundle), "utf8").includes("refused this call (status "));
  });
});
