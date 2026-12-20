// Checks a live MCP server's result views (MCP Apps) end to end, the way the
// tests check them in-process: for one list and one get operation it reads the
// page the tool points at, validates the resource against the extension's
// schema, calls the tool, renders the result through the extension's own
// AppBridge and the reference sandbox proxy (src/view-host.test.support.ts) in
// the host's light and dark themes, with and without the host's style
// variables, runs axe, records policy violations and any request the page
// makes, compares every field it shows with the text content, and saves a
// screenshot of each render.
//
//   pnpm build
//   node scripts/view-check.mjs --out <dir> <name>=<mcp url>[#tool,tool] [...]
//
// A `#tool,tool` suffix checks those operations only, instead of trying the
// API's reads in turn until it has a list and a get.
//
// Prints one JSON line per sample and writes <dir>/report.json. Exits 1 when
// any check fails. Point it at practice servers (/practice/mcp) to run on fake
// data without credentials.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { Validator } from "@cfworker/json-schema";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const root = fileURLToPath(new URL("..", import.meta.url));
const { REFERENCE_HOST_STYLES, settled, startViewHost } = await import(`${root}dist/view-host.test.support.js`);
const require = createRequire(import.meta.url);
const extension = JSON.parse(readFileSync(require.resolve("@modelcontextprotocol/ext-apps/schema.json"), "utf8")).$defs;

const args = process.argv.slice(2);
const outAt = args.indexOf("--out");
const out = outAt >= 0 ? args[outAt + 1] : "view-check";
const samples = args.filter((a, i) => a.includes("=") && i !== outAt + 1).map((a) => a.split(/=(.*)/s).slice(0, 2));
mkdirSync(out, { recursive: true });

const schemaErrors = (def, value) =>
  new Validator(extension[def], "2020-12", false).validate(value).errors.map((e) => `${e.instanceLocation} ${e.error}`);
const VIEW_KEY = "dev.octri/view";
const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** A value for each required argument, from the schema. */
function sampleArgs(schema) {
  const out = {};
  for (const name of schema?.required ?? []) {
    const p = schema.properties?.[name] ?? {};
    out[name] = p.enum?.[0] ?? (p.type === "integer" || p.type === "number" ? 1 : p.type === "boolean" ? true : p.type === "object" ? sampleArgs(p) : p.type === "array" ? [] : "example");
  }
  return out;
}

/** Field parity: every value on the view is the text's, and every value in the text is on the view. */
async function parity(view, result) {
  const text = (result.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
  const fenced = /<untrusted source="api-response" boundary="([0-9a-f]{16})">\n([^]*?)\n<\/untrusted boundary="\1">/.exec(text);
  if (fenced === null) return { checked: 0, problems: ["no JSON body in the text"] };
  const body = JSON.parse(fenced[2]);
  const status = /→ (\d{3})/.exec(text)?.[1];
  for (let i = 0; i < 20; i++) {
    const more = view.locator('[data-focus="more"]');
    if ((await more.count()) === 0) break;
    await more.click();
  }
  for (;;) {
    const closed = view.locator('td.toggle button[aria-expanded="false"]');
    if ((await closed.count()) === 0) break;
    await closed.first().click();
  }
  await view.evaluate('document.querySelectorAll("details").forEach(function (d) { d.open = true; })');
  const shown = JSON.parse(await view.evaluate('JSON.stringify(Array.prototype.map.call(document.querySelectorAll("[data-path]"), function (n) { return [JSON.parse(n.getAttribute("data-path")), n.textContent]; }))'));
  const problems = [];
  const seen = new Set();
  const shownStatus = await view.evaluate('(function (n) { return n ? n.textContent : null; })(document.querySelector("[data-status]"))');
  if (shownStatus !== null && shownStatus !== status) problems.push(`status ${shownStatus} vs ${status}`);
  for (const [path, words] of shown) {
    const value = path.reduce((at, k) => (at !== null && typeof at === "object" ? at[k] : undefined), body);
    const expected = typeof value === "string" ? value : value === null ? "null" : typeof value === "object" ? JSON.stringify(value) : String(value);
    if (value === undefined || words !== expected) problems.push(`${JSON.stringify(path)} shows ${JSON.stringify(words).slice(0, 80)}`);
    seen.add(JSON.stringify(path));
  }
  const leaves = [];
  const walk = (v, p) => (Array.isArray(v) ? v.forEach((x, i) => walk(x, [...p, i])) : isRecord(v) ? Object.entries(v).forEach(([k, x]) => walk(x, [...p, k])) : leaves.push(JSON.stringify(p)));
  walk(body, []);
  // A value deeper than the view unfolds is shown as JSON at its ancestor.
  const covered = (leaf) => { const p = JSON.parse(leaf); for (let n = p.length; n >= 0; n--) if (seen.has(JSON.stringify(p.slice(0, n)))) return true; return false; };
  for (const leaf of leaves) if (!covered(leaf)) problems.push(`${leaf} is in the text but not on the view`);
  return { checked: shown.length, leaves: leaves.length, problems: problems.slice(0, 10) };
}

const host = await startViewHost();
const report = [];
let failed = false;
for (const [name, url] of samples) {
  const [address, pinned] = url.split("#");
  const only = pinned === undefined ? undefined : pinned.split(",");
  const entry = { sample: name, url: address, views: [] };
  const client = new Client({ name: "octri-view-check", version: "1.0.0" }, { capabilities: { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } } });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(address)));
    const { tools } = await client.listTools();
    const callTool = tools.find((t) => t.name === "call_read_tool") ?? tools.find((t) => t.name === "call_tool");
    entry.mode = callTool !== undefined && tools.every((t) => t._meta?.ui?.resourceUri === undefined || t.name.startsWith("call_")) ? "search" : "all";
    // The operations: in all mode the listing; in search mode, search_tools pages through them.
    let operations;
    if (entry.mode === "all") operations = tools.filter((t) => t._meta?.ui?.resourceUri !== undefined).map((t) => ({ name: t.name, inputSchema: t.inputSchema, listed: t }));
    else {
      operations = [];
      for (const query of ["list", "get", "retrieve", "search", "all"]) {
        const found = await client.callTool({ name: "search_tools", arguments: { query, limit: 50 } });
        for (const m of found.structuredContent?.matches ?? []) if (!operations.some((o) => o.name === m.name)) operations.push({ name: m.name, method: m.method });
      }
    }
    if (only !== undefined) {
      operations = only.map((n) => operations.find((o) => o.name === n) ?? { name: n, method: "GET" });
    }
    const wanted = ["table", "record"];
    for (const op of operations) {
      if (wanted.length === 0) break;
      if (op.method !== undefined && op.method !== "GET") continue;
      let inputSchema = op.inputSchema;
      if (inputSchema === undefined) {
        const described = await client.callTool({ name: "describe_tool", arguments: { names: [op.name] } });
        inputSchema = described.structuredContent?.operations?.[0]?.inputSchema;
      }
      const input = sampleArgs(inputSchema);
      const result = entry.mode === "all"
        ? await client.callTool({ name: op.name, arguments: input })
        : await client.callTool({ name: callTool.name, arguments: { name: op.name, arguments: input } });
      const spec = result._meta?.[VIEW_KEY];
      const body = result.structuredContent?.body;
      if (result.isError || spec === undefined || body === undefined) continue;
      // An undocumented answer (`auto`) is shown as the page picks from the data: the same rule here.
      const rowsOf = (v) => Array.isArray(v) && v.length > 0 && v.every(isRecord);
      const shown = spec.kind !== "auto" ? spec.kind : rowsOf(body) || (isRecord(body) && Object.values(body).some(rowsOf)) ? "table" : isRecord(body) ? "record" : "text";
      if (!wanted.includes(shown)) continue;
      wanted.splice(wanted.indexOf(shown), 1);
      const listed = entry.mode === "all" ? op.listed : callTool;
      const uri = listed._meta.ui.resourceUri;
      const read = await client.readResource({ uri });
      const content = read.contents[0];
      const check = {
        kind: shown,
        specKind: spec.kind,
        tool: op.name,
        via: entry.mode === "all" ? op.name : callTool.name,
        uri,
        toolMetaErrors: schemaErrors("McpUiToolMeta", listed._meta.ui),
        resourceMetaErrors: schemaErrors("McpUiResourceMeta", content._meta?.ui),
        contentOk: content.uri === uri && content.mimeType === "text/html;profile=mcp-app" && /^<!DOCTYPE html>/.test(content.text),
        policy: /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(content.text)?.[1] ?? null,
        renders: [],
      };
      check.policyOk = check.policy !== null && !/unsafe-|\*|https?:|wss?:|'self'|blob:/.test(check.policy) && Object.values(content._meta?.ui?.csp ?? {}).every((l) => l.length === 0);
      const input2 = entry.mode === "all" ? input : { name: op.name, arguments: input };
      for (const theme of ["light", "dark"]) {
        for (const styled of [false, true]) {
          const label = `${name}-${shown}-${theme}${styled ? "-host" : ""}`;
          const r = await host.render({ html: content.text, csp: content._meta?.ui?.csp, input: input2, result: { ...result }, theme, ...(styled ? { hostStyles: REFERENCE_HOST_STYLES } : {}) });
          try {
            await r.page.screenshot({ path: `${out}/${label}.png`, fullPage: true });
            const axe = await host.axe(r.view);
            const one = { label, axe: axe.map((v) => `${v.id}: ${v.nodes.length}`), violations: r.violations, requests: r.requests };
            if (!styled) {
              one.parity = await parity(r.view, result);
              await settled(r.page);
              const axeOpen = await host.axe(r.view);
              one.axeExpanded = axeOpen.map((v) => `${v.id}: ${v.nodes.length}`);
              await r.page.screenshot({ path: `${out}/${label}-open.png`, fullPage: true });
            }
            check.renders.push(one);
          } finally {
            await r.close();
          }
        }
      }
      check.ok =
        check.toolMetaErrors.length === 0 && check.resourceMetaErrors.length === 0 && check.contentOk && check.policyOk &&
        check.renders.every((x) => x.axe.length === 0 && (x.axeExpanded ?? []).length === 0 && x.violations.length === 0 && x.requests.length === 0 && (x.parity === undefined || x.parity.problems.length === 0));
      entry.views.push(check);
    }
    entry.missing = wanted;
    entry.ok = wanted.length === 0 && entry.views.every((v) => v.ok);
  } catch (err) {
    entry.ok = false;
    entry.error = String(err);
  } finally {
    await client.close().catch(() => undefined);
  }
  if (!entry.ok) failed = true;
  report.push(entry);
  console.log(JSON.stringify({ sample: name, ok: entry.ok, mode: entry.mode, views: entry.views.map((v) => `${v.kind}:${v.tool}:${v.ok}`), missing: entry.missing, error: entry.error }));
}
await host.close();
writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 2));
process.exit(failed ? 1 : 0);
