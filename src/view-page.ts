// ─── The result view's page ───────────────────────────────────────────────────
//
// One HTML page renders every operation result in a chat app that supports MCP
// Apps (the `io.modelcontextprotocol/ui` extension): a table for a list, a
// record card for one object, and an approval card for a write. The page is
// self-contained: its style and script are inline, it loads nothing, and its
// own Content-Security-Policy allows only those two blocks, by hash, so no
// other script, style, frame, font or connection can run in it, whatever the
// host's policy.
//
// It talks to the host the way the extension says: JSON-RPC over postMessage,
// `ui/initialize`, then the host's `tool-input` and `tool-result`
// notifications. It reads the result's `structuredContent` (the same data the
// text content carries) and builds the DOM with `textContent` only, so nothing
// an API returns is ever parsed as markup.
//
// The script is plain ES2017 in a string: it runs in the host's iframe, not in
// this package, and it must not grow a build step of its own.

/** The view kinds a page can render. `auto` picks one from the data. */
import { UNTRUSTED_FIELD_MAX } from "./untrusted.js";

export type ViewKind = "table" | "record" | "write" | "auto";

/** One column of a table, or one lead field of a record. */
export interface ViewColumn {
  key: string;
  label: string;
}

/**
 * How one tool's result is shown: derived from its response schema (see
 * views.ts) and the owner's choices in MCP Studio. Travels baked into a tool's
 * own page, and with every result under `dev.octri/view`, so the shared page
 * that `call_tool` uses knows it too.
 */
export interface ViewSpec {
  v: 1;
  kind: ViewKind;
  /** The tool's name, which the card shows as its heading. */
  tool: string;
  method: string;
  path: string;
  /** Table: the keys from the body to the list of rows. Empty: the body is the list. */
  rows?: string[];
  /** Table columns, or the fields a record shows first. */
  columns?: ViewColumn[];
  /** A record's headline field. */
  titleField?: string;
  /** Write: whether the person is asked to approve the call first. */
  asks?: boolean;
}

/** The project's docs branding, as the page uses it. Every value is checked before it gets here. */
export interface ViewTheme {
  /** The accent: a hex colour. Decoration only (a bar, the focus ring), so it never carries text. */
  accent: string;
  /** A font family name the reader may have installed. Nothing is downloaded. */
  font?: string;
  /** Corner radius in pixels. */
  radius: number;
}

export const VIEW_PROTOCOL_VERSION = "2026-01-26";

const CSS = `
:root {
  color-scheme: light dark;
  --octri-accent: #6366f1;
  --octri-radius: 8px;
  --octri-font: system-ui;
  --color-background-primary: light-dark(#ffffff, #1b1b1d);
  --color-background-secondary: light-dark(#f4f4f5, #26262a);
  --color-text-primary: light-dark(#18181b, #f4f4f5);
  --color-text-secondary: light-dark(#52525b, #b4b4bb);
  --color-text-danger: light-dark(#b91c1c, #fca5a5);
  --color-text-success: light-dark(#166534, #86efac);
  --color-border-primary: light-dark(#d4d4d8, #3f3f46);
  --color-border-secondary: light-dark(#e4e4e7, #313136);
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --font-text-sm-size: 13px;
  --font-text-md-size: 14px;
}
:root[data-theme="light"] { color-scheme: light; }
:root[data-theme="dark"] { color-scheme: dark; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: transparent; }
body {
  font-family: var(--octri-font), var(--font-sans, system-ui), system-ui, -apple-system, "Segoe UI", sans-serif;
  font-size: var(--font-text-md-size);
  line-height: 1.45;
  color: var(--color-text-primary);
}
main { padding: 12px; }
.card {
  background: var(--color-background-primary);
  border: 1px solid var(--color-border-primary);
  border-top: 3px solid var(--octri-accent);
  border-radius: var(--octri-radius);
  padding: 12px 14px;
}
h1 { font-size: 15px; margin: 0; font-weight: 600; overflow-wrap: anywhere; }
h2 { font-size: var(--font-text-md-size); margin: 14px 0 6px; font-weight: 600; }
.head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 10px; margin-bottom: 8px; }
.meta, .muted { color: var(--color-text-secondary); font-size: var(--font-text-sm-size); }
.method {
  font-family: var(--font-mono); font-size: 12px; font-weight: 600;
  border: 1px solid var(--color-border-primary); border-radius: 4px; padding: 0 5px;
}
code, .mono { font-family: var(--font-mono); font-size: 12.5px; overflow-wrap: anywhere; }
.scroll { overflow-x: auto; border: 1px solid var(--color-border-secondary); border-radius: calc(var(--octri-radius) - 2px); }
table { border-collapse: collapse; width: 100%; font-size: var(--font-text-sm-size); }
th, td { text-align: left; padding: 6px 10px; border-bottom: 1px solid var(--color-border-secondary); vertical-align: top; }
thead th { background: var(--color-background-secondary); font-weight: 600; white-space: nowrap; }
tbody tr:last-child > * { border-bottom: 0; }
td.cell { max-width: 28ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
td.detail { white-space: normal; border-left: 3px solid var(--octri-accent); }
button {
  font: inherit; color: inherit; background: transparent; cursor: pointer;
  border: 1px solid var(--color-border-primary); border-radius: calc(var(--octri-radius) - 2px); padding: 4px 10px;
}
th button { border: 0; padding: 0; font-weight: 600; display: inline-flex; gap: 4px; align-items: center; }
td.toggle { width: 1%; padding: 4px 6px; }
td.toggle button { padding: 0 7px; line-height: 1.6; }
:focus-visible { outline: 2px solid var(--color-ring-primary, var(--color-text-primary)); outline-offset: 2px; box-shadow: 0 0 0 4px var(--octri-accent); }
.scroll:focus-visible { outline-offset: -2px; }
dl { display: grid; grid-template-columns: minmax(8ch, max-content) 1fr; gap: 4px 14px; margin: 0; }
dt { color: var(--color-text-secondary); font-size: var(--font-text-sm-size); overflow-wrap: anywhere; }
dd { margin: 0; overflow-wrap: anywhere; min-width: 0; }
dd ul { margin: 0; padding-left: 18px; }
details { margin: 2px 0; }
summary { cursor: pointer; color: var(--color-text-secondary); font-size: var(--font-text-sm-size); }
details > dl, details > div { margin: 6px 0 4px 4px; padding-left: 10px; border-left: 2px solid var(--color-border-secondary); }
.null { color: var(--color-text-secondary); font-style: italic; }
.footer { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-top: 10px; }
.status-ok { color: var(--color-text-success); font-weight: 600; }
.status-bad { color: var(--color-text-danger); font-weight: 600; }
.message { white-space: pre-wrap; overflow-wrap: anywhere; margin: 6px 0 0; }
.lead { font-size: 15px; font-weight: 600; margin: 0 0 8px; overflow-wrap: anywhere; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
`;

/**
 * The page's script. `CONFIG` is set in front of it: `{ spec, theme, fieldMax }`,
 * where `spec` is null on the shared page, which reads each result's own.
 */
const SCRIPT = `
"use strict";
var PAGE = 50;
var root = document.documentElement;
var app = document.getElementById("app");
var state = { spec: CONFIG.spec, input: null, result: null, cancelled: null, shown: PAGE, sort: null, open: {} };
var nextId = 1;
var pending = {};

function post(message) { window.parent.postMessage(message, "*"); }
function request(method, params) {
  var id = nextId++;
  post({ jsonrpc: "2.0", id: id, method: method, params: params });
  return new Promise(function (resolve, reject) { pending[id] = { resolve: resolve, reject: reject }; });
}
function notify(method, params) { post({ jsonrpc: "2.0", method: method, params: params || {} }); }

function isObject(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }
function isScalar(v) { return v === null || typeof v !== "object"; }
function el(tag, cls, text) {
  var node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}
function label(key) {
  var words = String(key).replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_\\-.]+/g, " ").trim();
  return words === "" ? String(key) : words.charAt(0).toUpperCase() + words.slice(1);
}
// The text content cuts each long string the API sent (untrusted.ts); the view
// cuts it the same way, so it never shows more than the text carries.
function cut(text) {
  if (text.length <= CONFIG.fieldMax) return text;
  return text.slice(0, CONFIG.fieldMax) + "\u2026 [" + (text.length - CONFIG.fieldMax).toLocaleString("en-US") + " more characters cut from this field]";
}
function capped(value) {
  if (typeof value === "string") return cut(value);
  if (Array.isArray(value)) return value.map(capped);
  if (isObject(value)) {
    var out = {};
    Object.keys(value).forEach(function (k) { out[k] = capped(value[k]); });
    return out;
  }
  return value;
}
function show(value) {
  if (value === null) return "null";
  if (typeof value === "string") return cut(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(capped(value));
}
function getPath(value, keys) {
  var at = value;
  for (var i = 0; i < keys.length; i++) {
    if (!isObject(at) && !Array.isArray(at)) return undefined;
    at = at[keys[i]];
  }
  return at;
}
/** A value cell: its text is the value, and data-path says where it came from. */
function valueNode(tag, value, path, cls) {
  var node = el(tag, cls, show(value));
  if (value === null) node.classList.add("null");
  node.setAttribute("data-path", JSON.stringify(path));
  return node;
}

function applyContext(ctx) {
  if (!ctx) return;
  if (ctx.theme === "light" || ctx.theme === "dark") root.setAttribute("data-theme", ctx.theme);
  var vars = ctx.styles && ctx.styles.variables;
  if (vars) {
    Object.keys(vars).forEach(function (name) {
      if (name.indexOf("--") === 0 && typeof vars[name] === "string") root.style.setProperty(name, vars[name]);
    });
  }
}
function applyBrand(theme) {
  root.style.setProperty("--octri-accent", theme.accent);
  root.style.setProperty("--octri-radius", theme.radius + "px");
  if (theme.font) root.style.setProperty("--octri-font", JSON.stringify(theme.font));
}

// ── Picking the view ──────────────────────────────────────────────────────────

function rowsOf(value) { return Array.isArray(value) && value.length > 0 && value.every(isObject); }
function inferRows(body) {
  if (rowsOf(body) || (Array.isArray(body) && body.length === 0)) return [];
  if (!isObject(body)) return null;
  var keys = Object.keys(body);
  for (var i = 0; i < keys.length; i++) if (rowsOf(body[keys[i]])) return [keys[i]];
  return null;
}
function inferColumns(rows) {
  var seen = [];
  rows.slice(0, 20).forEach(function (row) {
    Object.keys(row).forEach(function (key) { if (seen.indexOf(key) < 0 && isScalar(row[key])) seen.push(key); });
  });
  return seen.slice(0, 6).map(function (key) { return { key: key, label: label(key) }; });
}

// ── Building blocks ───────────────────────────────────────────────────────────

function header(title, method, path, meta) {
  var head = el("div", "head");
  head.appendChild(el("h1", "", title));
  if (method) head.appendChild(el("span", "method", method));
  if (path) head.appendChild(el("code", "", path));
  if (meta) head.appendChild(el("span", "meta", meta));
  return head;
}

/** Every field of an object, nested ones folded, each value tagged with its path. */
function fields(obj, path, lead, depth) {
  var list = el("dl");
  var keys = Object.keys(obj);
  var first = (lead || []).map(function (c) { return c.key; }).filter(function (k) { return keys.indexOf(k) >= 0; });
  first.concat(keys.filter(function (k) { return first.indexOf(k) < 0; })).forEach(function (key) {
    var value = obj[key];
    var here = path.concat([key]);
    list.appendChild(el("dt", "", label(key)));
    var dd = el("dd");
    if (isScalar(value)) dd = valueNode("dd", value, here);
    else if (Array.isArray(value) && value.length === 0) dd.appendChild(el("span", "muted", "None"));
    else if (Array.isArray(value) && value.every(isScalar)) {
      var ul = el("ul");
      value.forEach(function (item, i) { ul.appendChild(valueNode("li", item, here.concat([i]))); });
      dd.appendChild(ul);
    } else if (depth >= 4) dd = valueNode("dd", value, here, "mono");
    else {
      var fold = el("details");
      var count = Array.isArray(value) ? value.length + (value.length === 1 ? " item" : " items") : Object.keys(value).length + (Object.keys(value).length === 1 ? " field" : " fields");
      fold.appendChild(el("summary", "", count));
      if (Array.isArray(value)) {
        value.forEach(function (item, i) {
          var box = el("div");
          box.appendChild(el("h2", "", label(key) + " " + (i + 1)));
          if (isObject(item)) box.appendChild(fields(item, here.concat([i]), null, depth + 1));
          else box.appendChild(valueNode("p", item, here.concat([i]), "mono"));
          fold.appendChild(box);
        });
      } else fold.appendChild(fields(value, here, null, depth + 1));
      dd.appendChild(fold);
    }
    list.appendChild(dd);
  });
  return list;
}

function compare(a, b) {
  if (a === b) return 0;
  if (a === undefined || a === null) return 1;
  if (b === undefined || b === null) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return show(a).localeCompare(show(b), undefined, { numeric: true, sensitivity: "base" });
}

// ── Views ─────────────────────────────────────────────────────────────────────

function table(card, body, spec, rowsPath) {
  var rows = getPath(body, rowsPath) || [];
  var columns = spec.columns && spec.columns.length > 0 ? spec.columns : inferColumns(rows);
  var order = rows.map(function (_, i) { return i; });
  if (state.sort) {
    var key = state.sort.key, dir = state.sort.dir === "ascending" ? 1 : -1;
    order.sort(function (x, y) { return dir * compare(rows[x][key], rows[y][key]) || x - y; });
  }
  if (rows.length === 0) {
    card.appendChild(el("p", "muted", "The list is empty."));
  } else {
    var scroll = el("div", "scroll");
    scroll.setAttribute("role", "region");
    scroll.setAttribute("aria-label", spec.tool + " results");
    scroll.tabIndex = 0;
    var t = el("table");
    t.appendChild(el("caption", "sr", spec.tool + ": " + rows.length + (rows.length === 1 ? " row" : " rows")));
    var thead = el("thead"), tr = el("tr");
    var corner = el("th");
    corner.setAttribute("scope", "col");
    corner.appendChild(el("span", "sr", "Fields"));
    tr.appendChild(corner);
    columns.forEach(function (column) {
      var th = el("th");
      th.setAttribute("scope", "col");
      var sorted = state.sort && state.sort.key === column.key ? state.sort.dir : null;
      if (sorted) th.setAttribute("aria-sort", sorted);
      var button = el("button", "", column.label);
      button.type = "button";
      button.appendChild(el("span", "", sorted === "ascending" ? "\\u25B2" : sorted === "descending" ? "\\u25BC" : "\\u2195")).setAttribute("aria-hidden", "true");
      button.addEventListener("click", function () {
        var dir = state.sort && state.sort.key === column.key && state.sort.dir === "ascending" ? "descending" : "ascending";
        state.sort = { key: column.key, dir: dir };
        render({ focus: "sort:" + column.key });
      });
      button.setAttribute("data-focus", "sort:" + column.key);
      th.appendChild(button);
      tr.appendChild(th);
    });
    thead.appendChild(tr);
    t.appendChild(thead);
    var tbody = el("tbody");
    order.slice(0, state.shown).forEach(function (index, position) {
      var row = rows[index];
      var line = el("tr");
      var toggle = el("td", "toggle");
      var open = state.open[index] === true;
      var more = el("button", "", open ? "\\u2212" : "+");
      more.type = "button";
      more.setAttribute("aria-expanded", open ? "true" : "false");
      more.setAttribute("aria-label", "All fields of row " + (position + 1));
      more.setAttribute("data-focus", "row:" + index);
      more.setAttribute("data-position", "pos:" + position);
      more.addEventListener("click", function () { state.open[index] = !open; render({ focus: "row:" + index }); });
      toggle.appendChild(more);
      line.appendChild(toggle);
      columns.forEach(function (column) {
        var value = row[column.key];
        if (value === undefined) line.appendChild(el("td", "cell muted", ""));
        else line.appendChild(valueNode("td", value, rowsPath.concat([index, column.key]), "cell"));
      });
      tbody.appendChild(line);
      if (open) {
        var detailRow = el("tr");
        var cell = el("td", "detail");
        cell.colSpan = columns.length + 1;
        cell.appendChild(fields(row, rowsPath.concat([index]), columns, 1));
        detailRow.appendChild(cell);
        tbody.appendChild(detailRow);
      }
    });
    t.appendChild(tbody);
    scroll.appendChild(t);
    card.appendChild(scroll);
  }
  var footer = el("div", "footer");
  var shown = Math.min(state.shown, rows.length);
  footer.appendChild(el("span", "meta", rows.length === 0 ? "" : "Showing " + shown + " of " + rows.length + (rows.length === 1 ? " row" : " rows")));
  if (rows.length > state.shown) {
    var next = el("button", "", "Show " + Math.min(PAGE, rows.length - state.shown) + " more");
    next.type = "button";
    next.setAttribute("data-focus", "more");
    // The button goes once every row shows, so focus moves to the first new row.
    next.addEventListener("click", function () { var first = state.shown; state.shown += PAGE; render({ focus: "pos:" + first }); });
    footer.appendChild(next);
  }
  card.appendChild(footer);
  // What the list says about itself beside its rows: a cursor, a total.
  if (rowsPath.length > 0 && isObject(body)) {
    var rest = {};
    Object.keys(body).forEach(function (k) { if (k !== rowsPath[0]) rest[k] = body[k]; });
    if (Object.keys(rest).length > 0) {
      card.appendChild(el("h2", "", "About this list"));
      card.appendChild(fields(rest, [], null, 1));
    }
  }
}

function record(card, body, spec) {
  if (spec.titleField && isObject(body) && isScalar(body[spec.titleField]) && body[spec.titleField] !== null) {
    card.appendChild(valueNode("p", body[spec.titleField], [spec.titleField], "lead"));
  }
  card.appendChild(isObject(body) ? fields(body, [], spec.columns, 0) : valueNode("p", body, [], "mono"));
}

function messageOf(result) {
  var text = (result.content || []).filter(function (c) { return c && c.type === "text"; }).map(function (c) { return c.text; }).join("\\n");
  // The fence marks API text as data for the model; a person reads the words inside it.
  return text.replace(/^<\\/?untrusted\\b[^>]*>$/gm, "").trim();
}

function statusLine(card, result, okWords) {
  var data = result.structuredContent || {};
  var line = el("p", "");
  if (result.isError) {
    line.appendChild(el("span", "status-bad", "Failed."));
    card.appendChild(line);
    card.appendChild(el("p", "message", messageOf(result)));
    return false;
  }
  if (typeof data.status !== "number") {
    if (typeof data.text === "string") card.appendChild(el("p", "message", data.text));
    else card.appendChild(el("p", "message", messageOf(result)));
    return false;
  }
  var ok = data.status >= 200 && data.status < 300;
  line.appendChild(el("span", ok ? "status-ok" : "status-bad", ok ? okWords : "Not done."));
  line.appendChild(document.createTextNode(" HTTP "));
  // The HTTP status is the call's, not a field of the body: its own attribute, never a data-path.
  var code = el("span", "", String(data.status));
  code.setAttribute("data-status", "");
  line.appendChild(code);
  card.appendChild(line);
  return true;
}

function render(options) {
  var spec = state.spec || (state.result && state.result._meta && state.result._meta["dev.octri/view"]) || null;
  var input = state.input || {};
  // The shared page runs call_tool, whose input names the operation and carries its arguments.
  var shared = CONFIG.spec === null;
  var args = shared ? (isObject(input.arguments) ? input.arguments : null) : input;
  var target = spec || { kind: "auto", tool: shared && typeof input.name === "string" ? input.name : "Result", method: "", path: "" };
  app.textContent = "";
  app.setAttribute("data-state", state.result ? "result" : state.cancelled !== null ? "cancelled" : "waiting");
  var card = el("section", "card");
  card.setAttribute("aria-label", target.tool);
  app.appendChild(card);
  var result = state.result;
  var data = result && result.structuredContent ? result.structuredContent : {};
  var hasBody = result && !result.isError && "body" in data;
  card.appendChild(header(target.tool, target.method, target.path, hasBody && target.kind !== "write" ? "HTTP " + data.status : ""));

  if (state.cancelled !== null && !result) {
    card.appendChild(el("p", "message", "The call was cancelled." + (state.cancelled ? " " + state.cancelled : "")));
  } else if (!result) {
    if (target.kind === "write") {
      card.appendChild(el("p", "", target.asks ? "Waiting for your approval. Nothing is sent until you approve it in the chat." : "Sending this request."));
    } else card.appendChild(el("p", "muted", "Waiting for the answer."));
    if (args && Object.keys(args).length > 0) {
      card.appendChild(el("h2", "", target.kind === "write" ? "What will be sent" : "Arguments"));
      var request = fields(args, ["arguments"], null, 1);
      // Everything that will be sent is in view, not folded away.
      Array.prototype.forEach.call(request.querySelectorAll("details"), function (fold) { fold.open = true; });
      card.appendChild(request);
    }
  } else if (target.kind === "write") {
    if (statusLine(card, result, "Done.") && hasBody) {
      card.appendChild(el("h2", "", "What the API returned"));
      record(card, data.body, target);
    } else if (!result.isError && "status" in data && !hasBody) card.appendChild(el("p", "muted", "The API returned no data."));
  } else if (!hasBody) {
    statusLine(card, result, "Done.");
  } else {
    var path = target.kind === "table" && Array.isArray(target.rows) && Array.isArray(getPath(data.body, target.rows)) ? target.rows : target.kind === "record" ? null : inferRows(data.body);
    if (path !== null && path !== undefined) table(card, data.body, target, path);
    else record(card, data.body, target);
  }
  if (options && options.focus) {
    var again = app.querySelector('[data-focus="' + options.focus + '"], [data-position="' + options.focus + '"]');
    if (again) again.focus();
  }
}

// ── The host ──────────────────────────────────────────────────────────────────

window.addEventListener("message", function (event) {
  if (event.source !== window.parent) return;
  var message = event.data;
  if (!message || message.jsonrpc !== "2.0") return;
  if (message.id !== undefined && message.method === undefined) {
    var waiting = pending[message.id];
    if (!waiting) return;
    delete pending[message.id];
    if (message.error) waiting.reject(message.error);
    else waiting.resolve(message.result);
    return;
  }
  var params = message.params || {};
  switch (message.method) {
    case "ui/notifications/tool-input": state.input = params.arguments || {}; render(); break;
    case "ui/notifications/tool-result": state.result = params; render(); break;
    case "ui/notifications/tool-cancelled": state.cancelled = typeof params.reason === "string" ? params.reason : ""; render(); break;
    case "ui/notifications/host-context-changed": applyContext(params); break;
    case "ui/resource-teardown":
    case "ping":
      post({ jsonrpc: "2.0", id: message.id, result: {} });
      break;
    default:
      if (message.id !== undefined) post({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
  }
});

var lastHeight = 0;
function reportSize() {
  var height = Math.ceil(document.documentElement.getBoundingClientRect().height);
  if (height === lastHeight) return;
  lastHeight = height;
  notify("ui/notifications/size-changed", { height: height });
}

applyBrand(CONFIG.theme);
render();
request("ui/initialize", {
  appInfo: { name: "Octri result view", version: "1.0.0" },
  appCapabilities: { availableDisplayModes: ["inline"] },
  protocolVersion: "${VIEW_PROTOCOL_VERSION}"
}).then(function (answer) {
  applyContext(answer && answer.hostContext);
  notify("ui/notifications/initialized", {});
  if (typeof ResizeObserver === "function") new ResizeObserver(reportSize).observe(document.body);
  reportSize();
}, function () {
  // A host that refuses the handshake shows nothing of ours; the chat keeps the text.
});
`;

/** Text that is safe inside a <script> block: no tag can end it early. */
function scriptSafeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

async function sha256Base64(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  let binary = "";
  for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** The policy the page carries: its own style and script, by hash, and nothing else at all. */
export function viewPolicy(scriptHash: string, styleHash: string): string {
  return [
    "default-src 'none'",
    `script-src 'sha256-${scriptHash}'`,
    `style-src 'sha256-${styleHash}'`,
    "img-src data:",
    "font-src 'none'",
    "connect-src 'none'",
    "media-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/**
 * The whole page for one view: a tool's own (its spec baked in) or the shared
 * one (`spec` null, read from each result).
 */
export async function renderViewPage(spec: ViewSpec | null, theme: ViewTheme, title: string): Promise<string> {
  const script = `var CONFIG = ${scriptSafeJson({ spec, theme, fieldMax: UNTRUSTED_FIELD_MAX })};\n${SCRIPT}`;
  const [scriptHash, styleHash] = await Promise.all([sha256Base64(script), sha256Base64(CSS)]);
  return [
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${viewPolicy(scriptHash, styleHash)}">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(title)}</title>`,
    `<style>${CSS}</style>`,
    "</head>",
    "<body>",
    '<main id="app"></main>',
    `<script>${script}</script>`,
    "</body>",
    "</html>",
  ].join("\n");
}
