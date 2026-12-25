import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { after, before, describe, it } from "node:test";

import { Client, InMemoryTransport } from "@modelcontextprotocol/client";

import { createServer } from "./core.js";
import { REFERENCE_HOST_STYLES, settled, startViewHost, type RenderedView, type ViewHost } from "./view-host.test.support.js";
import { renderViewPage } from "./view-page.js";
import { toolViewSpec, viewTheme } from "./views.js";

import type { OperationTool, ToolManifest } from "./core.js";
import type { Frame } from "playwright-core";

// Result views in a real browser, through the extension's own host bridge
// (view-host.test.support.ts): every view passes axe with no violation in the
// host's light and dark themes, with and without the host's style variables;
// it works with the keyboard alone; it loads nothing and breaks no policy; and
// what it shows is what the text content says, field for field.
//
// OCTRI_VIEW_SHOTS=<dir> keeps a screenshot of every render.

const SHOTS = process.env["OCTRI_VIEW_SHOTS"];
if (SHOTS !== undefined) mkdirSync(SHOTS, { recursive: true });

const ENVELOPE = (body: Record<string, unknown>) => ({
  type: "object" as const,
  properties: { status: { type: "integer" }, body: { ...body, description: "The answer's body." }, text: { type: "string" } },
});
const user = {
  type: "object",
  properties: {
    id: { type: "string" },
    name: { type: "string" },
    email: { type: "string" },
    created_at: { type: "string" },
    active: { type: "boolean" },
    score: { type: ["number", "null"] },
    profile: { type: "object", properties: { bio: { type: "string" }, links: { type: "array", items: { type: "object", properties: { url: { type: "string" } } } } } },
    tags: { type: "array", items: { type: "string" } },
  },
};
function op(name: string, method: string, path: string, body: Record<string, unknown>): OperationTool {
  const pathParams = [...path.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1] ?? "", wireName: m[1] ?? "" }));
  return {
    slug: `slug-${name}`,
    name,
    description: `${name}: a tool with a description long enough to read.`,
    deprecated: false,
    inputSchema: {
      type: "object",
      properties: {
        ...Object.fromEntries(pathParams.map((p) => [p.name, { type: "string", description: "The id." }])),
        ...(method === "POST" ? { body: { type: "object", properties: { name: { type: "string" }, email: { type: "string" } } } } : {}),
      },
      required: pathParams.map((p) => p.name),
    },
    http: { method, path, pathParams, queryParams: [], bodyParams: method === "POST" ? [{ name: "name", wireName: "name" }, { name: "email", wireName: "email" }] : [], constants: [] },
    policy: method === "GET" ? "auto" : "confirm",
    outputSchema: ENVELOPE(body),
  };
}
const listUsers = op("list_users", "GET", "/users", { type: "object", properties: { data: { type: "array", items: user }, has_more: { type: "boolean" }, next_cursor: { type: ["string", "null"] } } });
const getUser = op("get_user", "GET", "/users/{id}", user);
const createUser = op("create_user", "POST", "/users", user);

const rows = Array.from({ length: 60 }, (_, i) => ({
  id: `usr_${String(i).padStart(2, "0")}`,
  name: `Person ${60 - i}`,
  email: `person${i}@example.com`,
  created_at: `2026-0${(i % 9) + 1}-1${i % 10}`,
  active: i % 3 !== 0,
  score: i % 4 === 0 ? null : i * 1.5,
  profile: { bio: i === 0 ? "A".repeat(9_000) : `Bio <b>${i}</b> & more`, links: [{ url: `https://example.com/${i}` }] },
  tags: i % 2 === 0 ? ["admin", "beta"] : [],
}));
const manifest: ToolManifest = {
  tools: [listUsers, getUser, createUser],
  baseUrl: "https://api.example.com",
  auth: "none",
  views: { accent: "#e11d48", radius: "rounded" },
};

/** The API, answering the way it would: the whole list, one user, a created user. */
const api: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  if ((init?.method ?? "GET") === "POST") return json(201, rows[7]);
  if (url.pathname === "/users") return json(200, { data: rows, has_more: true, next_cursor: "cur_60" });
  return json(200, rows[0]);
};

async function connect(toolMode: "all" | "search") {
  const server = createServer({ source: { kind: "static", manifest }, env: { prefix: "OCTRI", vars: {} }, fetch: api, toolMode });
  const client = new Client({ name: "views-browser-test", version: "1.0.0" }, { capabilities: { elicitation: {} } });
  // The person approves the write.
  client.setRequestHandler("elicitation/create", async () => ({ action: "accept", content: {} }));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  return client;
}

interface Case {
  name: string;
  html: string;
  csp: Record<string, unknown> | undefined;
  input: Record<string, unknown>;
  result?: Record<string, unknown>;
}

type ToolResult = Awaited<ReturnType<Client["callTool"]>>;
const asRecord = (result: ToolResult): Record<string, unknown> => ({ ...result });

async function caseFor(client: Client, label: string, tool: string, args: Record<string, unknown>, via?: "call_tool"): Promise<Case> {
  const { tools } = await client.listTools();
  const listed = tools.find((t) => t.name === (via ?? tool));
  const uri = (listed?._meta?.["ui"] as { resourceUri?: string } | undefined)?.resourceUri;
  assert.ok(uri !== undefined, `${tool} has no view`);
  const { contents } = await client.readResource({ uri });
  const content = contents[0];
  assert.ok(content !== undefined && "text" in content);
  const input = via === undefined ? args : { name: tool, arguments: args };
  const result = await client.callTool({ name: via ?? tool, arguments: input });
  return {
    name: label,
    html: content.text,
    csp: (content._meta?.["ui"] as { csp?: Record<string, unknown> } | undefined)?.csp,
    input,
    result: asRecord(result),
  };
}

const VARIANTS = [
  { theme: "light", hostStyles: undefined },
  { theme: "dark", hostStyles: undefined },
  { theme: "light", hostStyles: REFERENCE_HOST_STYLES },
  { theme: "dark", hostStyles: REFERENCE_HOST_STYLES },
] as const;

let host: ViewHost;
let cases: Case[];

before(async () => {
  host = await startViewHost();
  const all = await connect("all");
  const search = await connect("search");
  const theme = viewTheme(manifest.views);
  const approvalSpec = toolViewSpec(createUser, true);
  assert.ok(approvalSpec !== undefined);
  cases = [
    await caseFor(all, "table", "list_users", {}),
    await caseFor(all, "record", "get_user", { id: "usr_00" }),
    await caseFor(all, "write-done", "create_user", { body: { name: "Ada", email: "ada@example.com" } }),
    await caseFor(search, "shared-table", "list_users", {}, "call_tool"),
    // Before the answer: the approval card, while the person decides.
    {
      name: "write-waiting",
      html: await renderViewPage(approvalSpec, theme, "create_user result"),
      csp: { connectDomains: [], resourceDomains: [] },
      input: { body: { name: "Ada", email: "ada@example.com" } },
    },
    // A refusal: the words of the text, nothing else.
    {
      name: "write-declined",
      html: await renderViewPage(approvalSpec, theme, "create_user result"),
      csp: { connectDomains: [], resourceDomains: [] },
      input: { body: { name: "Ada" } },
      result: { isError: true, content: [{ type: "text", text: "Not sent: the user declined to approve create_user." }] },
    },
  ];
});

after(async () => {
  await host.close();
});

async function shot(view: RenderedView, name: string): Promise<void> {
  if (SHOTS !== undefined) await view.page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

/** Every record shown, every record's fields open, every fold open: all the view can show. */
async function expandAll(view: Frame): Promise<void> {
  for (let i = 0; i < 10; i++) {
    const more = view.locator('[data-focus="more"]');
    if ((await more.count()) === 0) break;
    await more.click();
  }
  for (;;) {
    const closed = view.locator('.record > .more[aria-expanded="false"]');
    if ((await closed.count()) === 0) break;
    await closed.first().click();
  }
  await view.evaluate('document.querySelectorAll("details").forEach(function (d) { d.open = true; })');
}

describe("result views in a browser", () => {
  it("pass axe with no violation, in light and dark, with and without the host's styles", async () => {
    for (const c of cases) {
      for (const variant of VARIANTS) {
        const label = `${c.name}-${variant.theme}${variant.hostStyles !== undefined ? "-host" : ""}`;
        const view = await host.render({
          html: c.html,
          ...(c.csp !== undefined ? { csp: c.csp } : {}),
          input: c.input,
          ...(c.result !== undefined ? { result: c.result } : {}),
          theme: variant.theme,
          ...(variant.hostStyles !== undefined ? { hostStyles: variant.hostStyles } : {}),
        });
        try {
          const theme = await view.view.evaluate("document.documentElement.getAttribute('data-theme')");
          assert.equal(theme, variant.theme, `${label}: the host's theme applies`);
          assert.deepEqual(await host.axe(view.view), [], `${label}: axe, as rendered`);
          await shot(view, label);
          await expandAll(view.view);
          await settled(view.page);
          assert.deepEqual(await host.axe(view.view), [], `${label}: axe, everything open`);
          await shot(view, `${label}-open`);
          assert.deepEqual(view.violations, [], `${label}: policy violations`);
          assert.deepEqual(view.requests, [], `${label}: the view loaded something`);
        } finally {
          await view.close();
        }
      }
    }
  });

  it("works with the keyboard alone", async () => {
    const table = cases.find((c) => c.name === "table");
    assert.ok(table?.result !== undefined);
    const view = await host.render({ html: table.html, input: table.input, result: table.result, theme: "light" });
    try {
      const frame = view.view;
      const focused = async (): Promise<string> =>
        String(await frame.evaluate('(function (a) { return a ? (a.getAttribute("data-focus") || a.tagName.toLowerCase() + (a.getAttribute("role") ? "[" + a.getAttribute("role") + "]" : "")) : ""; })(document.hasFocus() ? document.activeElement : null)'));
      const visibleRing = async () => String(await frame.evaluate("getComputedStyle(document.activeElement).outlineStyle"));
      // Into the view from the host page, by Tab alone.
      const stops: string[] = [];
      for (let i = 0; i < 120 && !stops.includes("more"); i++) {
        await view.page.keyboard.press("Tab");
        const at = await focused();
        if (at !== "" && at !== "body") {
          stops.push(at);
          assert.notEqual(await visibleRing(), "none", `${at} shows no focus ring`);
        }
      }
      // The sort picker first, then each record's "All fields", then "Show more".
      assert.equal(stops[0], "sort");
      assert.equal(stops.filter((s) => s.startsWith("row:")).length, 50, "every shown record can be opened");
      assert.equal(stops.at(-1), "more");

      // Show the rest: focus lands on the first new record.
      await view.page.keyboard.press("Enter");
      assert.equal(await focused(), "row:50");
      assert.equal(await frame.locator(".record > .more").count(), 60);

      // Sort by name, both ways; focus stays on the picker. Records list
      // id, name, email, created_at, active, so a record's name is its second value.
      const nameOf = (index: number) => frame.locator(".record").nth(index).locator("dd").nth(1).textContent();
      await frame.selectOption('[data-focus="sort"]', "ascending:name");
      assert.equal(await focused(), "sort");
      assert.equal(await nameOf(1), "Person 2", "numbers in text sort as numbers");
      await frame.selectOption('[data-focus="sort"]', "descending:name");
      assert.equal(await focused(), "sort");
      assert.equal(await nameOf(0), "Person 60", "descending, numbers read as numbers");

      // Open the first record, then a fold inside it: its fields come before its button.
      await view.page.keyboard.press("Tab");
      const row = await focused();
      assert.match(row, /^row:\d+$/);
      await view.page.keyboard.press("Enter");
      assert.equal(await frame.getAttribute(`[data-focus="${row}"]`, "aria-expanded"), "true");
      assert.equal(await focused(), row, "focus stays on the button");
      await view.page.keyboard.press("Shift+Tab");
      assert.equal(await focused(), "summary");
      await view.page.keyboard.press("Enter");
      assert.equal(await frame.evaluate("document.activeElement.parentElement.open"), true);
      // The open fold holds a closed one (the profile's links), which Tab reaches before the button.
      await view.page.keyboard.press("Tab");
      assert.equal(await focused(), "summary");
      assert.equal(await frame.evaluate("document.activeElement.parentElement.open"), false);
      await view.page.keyboard.press("Tab");
      assert.equal(await focused(), row, "the button follows the record's fields");
      await view.page.keyboard.press("Enter");
      assert.equal(await frame.getAttribute(`[data-focus="${row}"]`, "aria-expanded"), "false");
    } finally {
      await view.close();
    }
  });

  it("shows exactly what the text content says, field for field", async () => {
    for (const c of cases.filter((x) => x.result !== undefined && x.name !== "write-declined")) {
      const result = c.result ?? {};
      const text = JSON.stringify(result["content"]);
      const content = (result["content"] as { type: string; text: string }[]).map((part) => part.text).join("\n");
      const fenced = /<untrusted source="api-response" boundary="([0-9a-f]{16})">\n([^]*?)\n<\/untrusted boundary="\1">/.exec(content);
      assert.ok(fenced !== null, `${c.name}: no body in the text`);
      const body: unknown = JSON.parse(fenced[2] ?? "");
      const status = Number(/→ (\d{3})/.exec(content)?.[1]);
      const view = await host.render({ html: c.html, input: c.input, result, theme: "light" });
      try {
        await expandAll(view.view);
        const shown: unknown = JSON.parse(String(await view.view.evaluate(
          'JSON.stringify(Array.prototype.map.call(document.querySelectorAll("[data-path]"), function (n) { return [JSON.parse(n.getAttribute("data-path")), n.textContent]; }))',
        )));
        assert.ok(Array.isArray(shown) && shown.length > 0, `${c.name}: nothing shown`);
        const shownStatus: unknown = await view.view.evaluate('(function (n) { return n ? n.textContent : null; })(document.querySelector("[data-status]"))');
        if (shownStatus !== null) assert.equal(shownStatus, String(status), `${c.name}: status`);
        const seen = new Set<string>();
        for (const entry of shown as [(string | number)[], string][]) {
          const [path, words] = entry;
          const value = path.reduce<unknown>((at, key) => (at !== null && typeof at === "object" ? (at as Record<string, unknown>)[key] : undefined), body);
          assert.notEqual(value, undefined, `${c.name}: ${JSON.stringify(path)} is not in the text`);
          const expected = typeof value === "string" ? value : value === null ? "null" : typeof value === "object" ? JSON.stringify(value) : String(value);
          assert.equal(words, expected, `${c.name}: ${JSON.stringify(path)}`);
          seen.add(JSON.stringify(path));
        }
        // And the other way: every value in the text is on the view.
        const leaves: string[] = [];
        const walk = (value: unknown, path: (string | number)[]) => {
          if (Array.isArray(value)) value.forEach((item, i) => walk(item, [...path, i]));
          else if (value !== null && typeof value === "object") for (const [k, v] of Object.entries(value)) walk(v, [...path, k]);
          else leaves.push(JSON.stringify(path));
        };
        walk(body, []);
        const missing = leaves.filter((leaf) => !seen.has(leaf));
        assert.deepEqual(missing, [], `${c.name}: in the text but not on the view`);
        assert.ok(text.length > 0);
      } finally {
        await view.close();
      }
    }
  });

  it("shows the approval card's request as the call's own arguments", async () => {
    const waiting = cases.find((c) => c.name === "write-waiting");
    assert.ok(waiting !== undefined);
    const view = await host.render({ html: waiting.html, input: waiting.input, theme: "dark" });
    try {
      const words = String(await view.view.evaluate("document.body.innerText"));
      assert.match(words, /Waiting for your approval\. Nothing is sent until you approve it in the chat\./);
      assert.match(words, /POST/);
      const shown = String(await view.view.evaluate('JSON.stringify(Array.prototype.map.call(document.querySelectorAll("[data-path]"), function (n) { return [n.getAttribute("data-path"), n.textContent]; }))'));
      assert.deepEqual(JSON.parse(shown), [['["arguments","body","name"]', "Ada"], ['["arguments","body","email"]', "ada@example.com"]]);
    } finally {
      await view.close();
    }
  });
});
