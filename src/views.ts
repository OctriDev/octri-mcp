// ─── Result views (MCP Apps) ──────────────────────────────────────────────────
//
// A chat app that supports MCP Apps renders a tool's result in a small page of
// ours instead of (or beside) the text: a table for a list, a record card for
// one object, an approval card for a write. Everything a view shows is also in
// the result's text and structured content, which stay exactly as they were,
// so an agent, or a client without the extension, loses nothing.
//
// What a tool's view shows is derived from its response schema (the `body` of
// its output schema) and the owner's choices in MCP Studio (`view` on the
// tool). How it looks follows the project's docs branding (`views` on the
// manifest). Both reach this server in the manifest; the page itself is in
// view-page.ts.
//
// Each operation tool listed by name points at a page of its own, with its view
// baked in: `ui://octri/view/<tool>/<hash>`. `call_tool` and `call_read_tool`
// run any operation, so they share one page that reads the view from each
// result's `_meta` (`dev.octri/view`), which every operation result carries.
// The hash covers the view and the branding, so a publish that changes either
// gives the page a new address and a host's cached copy is never shown stale.
//
// Mirrors `McpToolView` and `McpViewsManifest` in @octri/shared (this package does not depend on it).

import { isReadMethod } from "./permissions.js";
import { renderViewPage, type ViewColumn, type ViewSpec, type ViewTheme } from "./view-page.js";

import type { OperationTool } from "./operations.js";

export type { ViewColumn, ViewSpec, ViewTheme } from "./view-page.js";

/** The extension's identifier and its one content type. */
export const VIEW_EXTENSION_ID = "io.modelcontextprotocol/ui";
export const VIEW_MIME_TYPE = "text/html;profile=mcp-app";
/** Where an operation result carries its view, for the shared page. */
export const VIEW_META_KEY = "dev.octri/view";

const URI_PREFIX = "ui://octri/view/";
/** The shared page's segment where a tool name would be; a tool name never starts with `_`. */
const SHARED = "_call";

/** The owner's choices for one tool's view, from MCP Studio. */
export interface ToolViewOverride {
  /** `auto` (the default) picks from the response schema; `none` shows text only. */
  kind?: "auto" | "table" | "record" | "none";
  /** The fields a table shows, in order (a record shows them first). */
  columns?: string[];
  /** The field a record card shows as its headline. */
  title?: string;
}

/** The project's docs branding, as the manifest carries it. Absent: Octri's defaults. */
export interface ViewsManifest {
  /** The docs site's primary colour, `#rrggbb`. */
  accent?: string;
  /** The docs site's body font, by family name. */
  font?: string;
  radius?: "sharp" | "default" | "rounded";
}

const DEFAULT_THEME: ViewTheme = { accent: "#6366f1", radius: 8 };
const RADIUS = { sharp: 2, default: 8, rounded: 14 } as const;
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const FONT = /^[A-Za-z0-9][A-Za-z0-9 -]{0,63}$/;
/** Most columns a table shows unless the owner picks more. */
const MAX_COLUMNS = 6;
/** Most fields an owner may pick for a table. */
export const MAX_VIEW_COLUMNS = 12;

/** The branding a page is drawn with. Anything malformed falls back to the default, never into the page. */
export function viewTheme(views: ViewsManifest | false | undefined): ViewTheme {
  if (views === undefined || views === false) return DEFAULT_THEME;
  return {
    accent: views.accent !== undefined && HEX.test(views.accent) ? views.accent : DEFAULT_THEME.accent,
    ...(views.font !== undefined && FONT.test(views.font) ? { font: views.font } : {}),
    radius: views.radius !== undefined && views.radius in RADIUS ? RADIUS[views.radius] : DEFAULT_THEME.radius,
  };
}

// ── From the response schema ──────────────────────────────────────────────────

type Node = Record<string, unknown>;
const isNode = (value: unknown): value is Node => value !== null && typeof value === "object" && !Array.isArray(value);

function typesOf(node: Node): string[] {
  const type = node["type"];
  return typeof type === "string" ? [type] : Array.isArray(type) ? type.filter((t): t is string => typeof t === "string") : [];
}
const isArrayNode = (node: Node) => typesOf(node).includes("array") || isNode(node["items"]);
const isObjectNode = (node: Node) => typesOf(node).includes("object") || isNode(node["properties"]);

/** Of several documented answers, the first with a shape to show. */
function shapeOf(node: unknown): Node | undefined {
  if (!isNode(node)) return undefined;
  const branches = node["anyOf"];
  if (Array.isArray(branches)) {
    return branches.filter(isNode).find((branch) => isArrayNode(branch) || isObjectNode(branch));
  }
  return isArrayNode(node) || isObjectNode(node) ? node : undefined;
}

function propertiesOf(node: Node | undefined): [string, Node][] {
  const properties = node?.["properties"];
  return isNode(properties) ? Object.entries(properties).filter((entry): entry is [string, Node] => isNode(entry[1])) : [];
}

const isScalarNode = (node: Node) => {
  const types = typesOf(node);
  return types.length > 0 && types.every((t) => t === "string" || t === "number" || t === "integer" || t === "boolean" || t === "null");
};

/** The list in an object answer, by the names APIs give it. */
const LIST_KEYS = ["data", "items", "results", "records", "entries", "list", "values", "objects", "rows", "nodes", "hits", "elements"];
/** What a person looks for first in a row or a record. */
const LEAD_KEYS = [
  "id", "name", "title", "display_name", "full_name", "login", "username", "email", "subject", "label", "slug", "key",
  "status", "state", "type", "kind", "amount", "currency", "created_at", "createdAt", "created", "updated_at", "updatedAt",
];
const TITLE_KEYS = ["name", "title", "display_name", "displayName", "full_name", "fullName", "login", "username", "email", "subject", "label", "slug", "id"];

/** A field's heading: `created_at` and `createdAt` read "Created at". */
export function viewLabel(key: string): string {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_\-.]+/g, " ").trim();
  return words === "" ? key : words.charAt(0).toUpperCase() + words.slice(1);
}

function rank(key: string): number {
  const at = LEAD_KEYS.indexOf(key);
  return at < 0 ? LEAD_KEYS.length : at;
}

/** A row's scalar fields, the ones a person scans for first leading. */
function defaultColumns(item: Node | undefined): ViewColumn[] | undefined {
  const scalars = propertiesOf(item).filter(([, node]) => isScalarNode(node)).map(([key]) => key);
  if (scalars.length === 0) return undefined;
  return scalars
    .map((key, index) => ({ key, index }))
    .sort((a, b) => rank(a.key) - rank(b.key) || a.index - b.index)
    .slice(0, MAX_COLUMNS)
    .map(({ key }) => ({ key, label: viewLabel(key) }));
}

function titleFieldOf(node: Node | undefined): string | undefined {
  const scalars = new Set(propertiesOf(node).filter(([, child]) => isScalarNode(child)).map(([key]) => key));
  return TITLE_KEYS.find((key) => scalars.has(key));
}

/** A name compared across cases and separators: `CredentialLists` and `credential_lists` are one. */
const normalized = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Whether a path names one thing (`/users/{id}`) rather than a collection. */
const namesOne = (path: string) => /\{[^}]+\}\/?$/.test(path);

/** Where a list answer keeps its rows, and the schema of one row; undefined for anything else. */
function listShape(body: Node | undefined, path: string): { rows: string[]; item: Node | undefined } | undefined {
  if (body === undefined) return undefined;
  if (isArrayNode(body)) {
    const item = isNode(body["items"]) ? body["items"] : undefined;
    return item === undefined || isObjectNode(item) ? { rows: [], item } : undefined;
  }
  const lists = propertiesOf(body).filter(([, node]) => isArrayNode(node) && isNode(node["items"]) && isObjectNode(node["items"] as Node));
  const named = lists.find(([key]) => LIST_KEYS.includes(key));
  // `/v2/projects` answers `{ projects: [...], links: {...} }`: the list the path names.
  const last = normalized(path.split("/").filter((segment) => segment !== "" && !segment.startsWith("{")).at(-1)?.replace(/\.json$/i, "") ?? "");
  const byPath = namesOne(path) || last === "" ? undefined : lists.find(([key]) => normalized(key) === last);
  const found = named ?? byPath ?? (lists.length === 1 && !namesOne(path) ? lists[0] : undefined);
  return found === undefined ? undefined : { rows: [found[0]], item: found[1]["items"] as Node };
}

/**
 * How a tool's result is shown, or undefined when it is shown as text only:
 * the owner turned the view off, or the tool is not an operation's.
 */
export function toolViewSpec(tool: OperationTool, asks: boolean): ViewSpec | undefined {
  const choice = tool.view;
  if (choice?.kind === "none") return undefined;
  const body = shapeOf(isNode(tool.outputSchema?.properties) ? tool.outputSchema.properties["body"] : undefined);
  const base = { v: 1 as const, tool: tool.name, method: tool.http.method, path: tool.http.path };
  const picked = (keys: string[] | undefined): ViewColumn[] | undefined =>
    keys !== undefined && keys.length > 0 ? keys.slice(0, MAX_VIEW_COLUMNS).map((key) => ({ key, label: viewLabel(key) })) : undefined;
  const columns = picked(choice?.columns);
  const title = choice?.title;

  if (!isReadMethod(tool.http.method)) {
    const titleField = title ?? titleFieldOf(body);
    return { ...base, kind: "write", asks, ...(columns !== undefined ? { columns } : {}), ...(titleField !== undefined ? { titleField } : {}) };
  }
  const list = listShape(body, tool.http.path);
  const kind = choice?.kind === "table" || choice?.kind === "record" ? choice.kind : list !== undefined ? "table" : body !== undefined ? "record" : "auto";
  if (kind === "table") {
    const shown = columns ?? defaultColumns(list?.item);
    return { ...base, kind, ...(list !== undefined ? { rows: list.rows } : {}), ...(shown !== undefined ? { columns: shown } : {}) };
  }
  const titleField = title ?? titleFieldOf(body);
  return { ...base, kind, ...(columns !== undefined ? { columns } : {}), ...(titleField !== undefined ? { titleField } : {}) };
}

/**
 * The fields an owner can pick from in MCP Studio: a table's are one row's
 * plain values, a record's and an approval card's every field of the answer.
 */
export function viewFields(tool: OperationTool): string[] {
  const body = shapeOf(isNode(tool.outputSchema?.properties) ? tool.outputSchema.properties["body"] : undefined);
  const spec = toolViewSpec({ ...tool, view: { ...tool.view, kind: tool.view?.kind === "none" ? "auto" : tool.view?.kind ?? "auto" } }, false);
  if (spec?.kind === "table") {
    return propertiesOf(listShape(body, tool.http.path)?.item).filter(([, node]) => isScalarNode(node)).map(([key]) => key);
  }
  return propertiesOf(body).map(([key]) => key);
}

// ── Addresses ─────────────────────────────────────────────────────────────────

/** FNV-1a, 32 bits: a cache key for a page's address, not a security check. */
function fnv(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function viewUri(spec: ViewSpec | null, theme: ViewTheme): string {
  const segment = spec === null ? SHARED : encodeURIComponent(spec.tool);
  return `${URI_PREFIX}${segment}/${fnv(JSON.stringify({ spec, theme }))}`;
}

/** What a view address names: one tool's page, or the shared one. */
export function parseViewUri(uri: string): { tool: string | null } | undefined {
  if (!uri.startsWith(URI_PREFIX)) return undefined;
  const match = /^([^/]+)\/[0-9a-f]{8}$/.exec(uri.slice(URI_PREFIX.length));
  if (match === null) return undefined;
  const segment = match[1] ?? "";
  if (segment === SHARED) return { tool: null };
  try {
    return { tool: decodeURIComponent(segment) };
  } catch {
    return undefined;
  }
}

/** A tool's `_meta` pointing at its page: the extension's key, and the flat one earlier hosts read. */
export function viewToolMeta(uri: string): Record<string, unknown> {
  return { ui: { resourceUri: uri }, "ui/resourceUri": uri };
}

/**
 * What a page asks of the host: nothing from anywhere. No connection, no
 * resource, no frame. A border, since it is a card.
 */
export const VIEW_RESOURCE_META = { ui: { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: true } };

/** The shared page's `resources/list` entry, so a host can review it before any call. */
export function sharedViewResource(theme: ViewTheme) {
  return {
    uri: viewUri(null, theme),
    name: "result_view",
    title: "Result view",
    description: "Shows an operation's result as a table, a record card or an approval card in apps that support MCP Apps.",
    mimeType: VIEW_MIME_TYPE,
    _meta: VIEW_RESOURCE_META,
  };
}

/** The `resources/read` result for a view page. */
export async function readViewResource(uri: string, spec: ViewSpec | null, theme: ViewTheme) {
  const title = spec === null ? "Result view" : `${spec.tool} result`;
  return {
    contents: [{ uri, mimeType: VIEW_MIME_TYPE, text: await renderViewPage(spec, theme, title), _meta: VIEW_RESOURCE_META }],
  };
}
