import type { Tool } from "@modelcontextprotocol/server";
import { ApiError, apiFetch } from "./api-client.js";

// ─── Tool schemas ──────────────────────────────────────────────────────────────

/**
 * Every docs tool accepts a `projectId`, but the server already knows which
 * project it serves (`--project-id` / `OCTRI_PROJECT_ID`). Marking it required
 * pushed the model to invent one, and a wrong id silently reads another
 * project, so it is advertised as the optional override it actually is.
 */
const PROJECT_ID_DESCRIPTION =
  "Project to read. Optional: defaults to the project this server was started with. Only pass it to target a different project.";

/**
 * The docs' reading language, not a programming language: `get_sdk_methods`
 * already has `language` for that, so this one is named for what the public
 * routes take. Which languages a project serves changes per project and plan,
 * so the schema can't list them; list_endpoints prints them instead.
 */
const LOCALE_PROPERTY = {
  type: "string",
  description:
    "Language to read the docs in, as a language tag such as `fr` or `pt-BR`. Optional: defaults to the docs' source language. list_endpoints names the languages these docs are published in.",
} as const;

const DOCS_TOOLS: Tool[] = [
  {
    name: "search_docs",
    description:
      "Search this API's documentation for an endpoint or concept; ask in your own words. Returns the best matches first, each with its slug (to read with get_endpoint or get_guide), a score relative to the best match, a link and the text around the match. It reads the docs and never calls the API.",
    inputSchema: {
      type: "object" as const,
      properties: {
        query: {
          type: "string",
          description: "Natural language search query",
        },
        projectId: {
          type: "string",
          description: PROJECT_ID_DESCRIPTION,
        },
        limit: {
          type: "number",
          description: "Maximum number of results to return (default 5)",
        },
        locale: LOCALE_PROPERTY,
      },
      required: ["query"],
    },
  },
  {
    name: "get_endpoint",
    description:
      "Get one endpoint's full reference by its slug (from search_docs or list_endpoints): its parameters, request body, responses and code examples.",
    inputSchema: {
      type: "object" as const,
      properties: {
        projectId: {
          type: "string",
          description: PROJECT_ID_DESCRIPTION,
        },
        slug: {
          type: "string",
          description: "The endpoint slug",
        },
        locale: LOCALE_PROPERTY,
      },
      required: ["slug"],
    },
  },
  {
    name: "list_endpoints",
    description:
      "List the API's endpoints and guides, grouped by section. A large API lists its sections with endpoint counts instead: pass `section` to list one of them.",
    inputSchema: {
      type: "object" as const,
      properties: {
        projectId: {
          type: "string",
          description: PROJECT_ID_DESCRIPTION,
        },
        section: {
          type: "string",
          description: "Only the sections whose name contains this text",
        },
        locale: LOCALE_PROPERTY,
      },
      required: [],
    },
  },
  {
    name: "get_changelog",
    description:
      "Get this API's recent changes, newest first, with breaking changes marked. Check it before relying on behaviour that may have changed.",
    inputSchema: {
      type: "object" as const,
      properties: {
        projectId: {
          type: "string",
          description: PROJECT_ID_DESCRIPTION,
        },
        breakingOnly: {
          type: "boolean",
          description: "Only return entries with breaking changes (default false)",
        },
        locale: LOCALE_PROPERTY,
      },
      required: [],
    },
  },
  {
    name: "list_sdks",
    description: "List the available SDK client libraries for this API (languages, versions, and download links)",
    inputSchema: {
      type: "object" as const,
      properties: {
        projectId: {
          type: "string",
          description: PROJECT_ID_DESCRIPTION,
        },
      },
      required: [],
    },
  },
  {
    name: "get_guide",
    description: "Get the full content of a written guide (tutorial / conceptual doc) by its slug",
    inputSchema: {
      type: "object" as const,
      properties: {
        projectId: {
          type: "string",
          description: PROJECT_ID_DESCRIPTION,
        },
        slug: {
          type: "string",
          description: "The guide slug, from search_docs or list_endpoints",
        },
        groupSlug: {
          type: "string",
          description: "The guide's group (list_endpoints shows it). Optional: found from the site's navigation when omitted.",
        },
        locale: LOCALE_PROPERTY,
      },
      required: ["slug"],
    },
  },
  {
    name: "get_sdk_methods",
    description:
      "Show how to call this API through its generated SDKs. With `slug` (from list_endpoints or search_docs): ready-to-use code for that endpoint in every SDK language, or in one with `language` (e.g. typescript, python, go). Without `slug`: the index of SDK methods, one line per endpoint.",
    inputSchema: {
      type: "object" as const,
      properties: {
        projectId: {
          type: "string",
          description: PROJECT_ID_DESCRIPTION,
        },
        slug: {
          type: "string",
          description: "One endpoint by its slug. Omit for the index of methods.",
        },
        language: {
          type: "string",
          description: "Focus on one SDK language (e.g. typescript, python, go). Omit for all supported languages.",
        },
      },
      required: [],
    },
  },
];

/**
 * Behavioural hints, per the MCP tool-annotations contract. A client uses them
 * to decide what may run unattended: reading documentation is not the same risk
 * as issuing a DELETE against a live API, and a client given no hints has to
 * assume the worst about both.
 */
const DOCS_TOOL_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  // They read the Octri API over the network, not a closed local set.
  openWorldHint: true,
} as const;

/** What a client shows for each documentation tool, in place of its name. */
const DOCS_TOOL_TITLES: Record<string, string> = {
  search_docs: "Search the docs",
  get_endpoint: "Read an endpoint's reference",
  list_endpoints: "List endpoints and guides",
  get_changelog: "Read the changelog",
  list_sdks: "List the SDKs",
  get_guide: "Read a guide",
  get_sdk_methods: "Show SDK methods",
};

export const TOOLS: Tool[] = DOCS_TOOLS.map((tool) => {
  const title = DOCS_TOOL_TITLES[tool.name] ?? tool.name;
  return { ...tool, title, annotations: { title, ...DOCS_TOOL_ANNOTATIONS } };
});

// ─── Reading language ──────────────────────────────────────────────────────────

/** `locale=…` after `separator`, or nothing for the source language. */
function localeParam(locale: string | undefined, separator: "?" | "&"): string {
  return locale !== undefined ? `${separator}locale=${encodeURIComponent(locale)}` : "";
}

/** The languages the public `/meta` route says these docs are served in. */
export interface DocsLanguages {
  sourceLocale: string;
  /** Live target languages, in the owner's order. */
  locales: string[];
}

interface MetaResponse {
  localization?: DocsLanguages;
}

/**
 * The served languages, or null for docs in their source language only. Only
 * ever a hint beside another answer, so a failed read (already logged by
 * apiFetch) leaves the hint out rather than failing that answer.
 */
async function fetchLanguages(apiUrl: string, projectId: string): Promise<DocsLanguages | null> {
  try {
    const meta = await apiFetch<MetaResponse>(`${apiUrl}/public/docs/${encodeURIComponent(projectId)}/meta`);
    return meta.localization ?? null;
  } catch {
    return null;
  }
}

function languageList(languages: DocsLanguages): string {
  return [`\`${languages.sourceLocale}\` (source)`, ...languages.locales.map((l) => `\`${l}\``)].join(", ");
}

/** The line list_endpoints adds for docs published in more than one language. */
export function formatLanguages(languages: DocsLanguages | null): string {
  if (languages === null || languages.locales.length === 0) return "";
  return `**Languages:** ${languageList(languages)}. Pass \`locale\` to read the docs in one of them.`;
}

/**
 * Runs a read in `locale`. A language the docs aren't published in answers
 * 404 like a wrong slug would, so it is turned into an error that names the
 * languages they are published in.
 */
async function readIn<T>(apiUrl: string, projectId: string, locale: string | undefined, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (err) {
    if (locale === undefined || !(err instanceof ApiError) || err.code !== "LOCALE_NOT_SERVED") throw err;
    const languages = await fetchLanguages(apiUrl, projectId);
    const published = languages !== null ? ` They are published in ${languageList(languages)}.` : "";
    throw new Error(`These docs are not published in \`${locale}\`.${published} Leave \`locale\` out to read the source language.`);
  }
}

/** What the page routes send beside a page read in another language. */
export interface PageLocalization {
  locale: string;
  sourceLocale: string;
  /** Passages on the page, and how many of them are translated. */
  total: number;
  translated: number;
  /** Too little is translated: the page is served in the source language. */
  fallback: boolean;
}

/**
 * A line above a page that isn't fully in the language asked for. Without it
 * an agent asked to answer in French would quote English text as the French
 * docs.
 */
export function localizationNotice(localization: PageLocalization | undefined): string {
  if (localization === undefined) return "";
  const { locale, sourceLocale, total, translated } = localization;
  if (localization.fallback) {
    return `> Not translated into \`${locale}\` yet: this page is in the source language, \`${sourceLocale}\`.\n\n`;
  }
  if (translated < total) {
    return `> Partly translated into \`${locale}\` (${translated} of ${total} passages): the rest is in \`${sourceLocale}\`.\n\n`;
  }
  return "";
}

// ─── Tool: search_docs ─────────────────────────────────────────────────────────

interface SearchResult {
  slug: string;
  title: string;
  method?: string;
  path?: string;
  type?: string;
  /** A guide's section. `get_guide` can't find a guide in a section without it. */
  groupSlug?: string | null;
  /** The page's text around the words that matched. */
  excerpt?: string;
  /** Relative to the best hit: 1 for it, down towards 0. */
  score?: number;
  /** The page on the docs site. */
  url?: string;
}

/**
 * How to read a page the docs listed: the slug, and for a guide in a section
 * the `groupSlug` too, which `get_guide` needs to find it.
 */
function readBy(item: { slug: string; type?: string; groupSlug?: string | null }): string {
  const group = item.type === "guide" && typeof item.groupSlug === "string" && item.groupSlug !== ""
    ? `, groupSlug: \`${item.groupSlug}\``
    : "";
  return `slug: \`${item.slug}\`${group}`;
}

export function formatSearchResults(results: readonly SearchResult[]): string {
  if (results.length === 0) {
    return "No results found for that query.";
  }

  return results
    .map((r, i) => {
      const badge =
        r.method !== undefined && r.path !== undefined
          ? ` \`${r.method} ${r.path}\``
          : r.type === "guide" ? " (guide)" : "";
      const score = typeof r.score === "number" ? ` · score ${r.score.toFixed(2)}` : "";
      const lines = [`${i + 1}. **${r.title}**${badge}${score}`, `   ${readBy(r).replace(/^slug/, "Slug")}`];
      if (typeof r.url === "string" && r.url !== "") lines.push(`   ${r.url}`);
      if (typeof r.excerpt === "string" && r.excerpt !== "") lines.push(`   > ${r.excerpt.replace(/\s+/g, " ")}`);
      return lines.join("\n");
    })
    .join("\n\n");
}

/**
 * The longest question `search_docs` sends. Ranking reads a question's words,
 * and no question needs more; a longer one went into the URL whole and the API
 * refused it (431) with an error that blamed the agent's arguments.
 */
export const SEARCH_QUERY_MAX_CHARS = 1_000;

/**
 * `value` with every lone UTF-16 surrogate replaced by U+FFFD. An agent can
 * send one inside a JSON string (`"\ud800"`), and `encodeURIComponent`
 * throws "URI malformed" on it rather than building the docs read's URL.
 */
export function wellFormedText(value: string): string {
  return value.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD");
}

export async function searchDocs(
  apiUrl: string,
  projectId: string,
  query: string,
  limit: number,
  locale?: string,
): Promise<string> {
  const all = await readIn(apiUrl, projectId, locale, () =>
    apiFetch<SearchResult[]>(
      `${apiUrl}/public/docs/${encodeURIComponent(projectId)}/search?q=${encodeURIComponent(wellFormedText(query).slice(0, SEARCH_QUERY_MAX_CHARS).trim())}${localeParam(locale, "&")}`,
    ),
  );
  return formatSearchResults(all.slice(0, limit));
}

// ─── Tool: get_endpoint ────────────────────────────────────────────────────────

interface Parameter {
  name: string;
  in: string;
  required: boolean;
  description?: string;
}

interface ResponseEntry {
  description?: string;
}

interface CodeExample {
  language: string;
  code: string;
}

interface RequestBodyField {
  name: string;
  type: string;
  description?: string;
  required: boolean;
}

/** An endpoint's documentation, as the public pages route nests it under `content`. */
interface EndpointContent {
  description?: string;
  deprecated?: boolean;
  deprecationNote?: string;
  parameters?: Parameter[];
  requestBody?: { contentType?: string; fields?: RequestBodyField[] };
  responses?: Record<string, ResponseEntry>;
  codeExamples?: CodeExample[];
}

/**
 * A page from the public pages route. Its documentation is under `content`;
 * the same fields at the top level are the shape this tool was first written
 * against, still read so an older API keeps answering.
 */
interface DocPage extends EndpointContent {
  slug: string;
  title: string;
  method?: string;
  path?: string;
  /** Where the public page route keeps the generated documentation. */
  content?: EndpointContent | null;
}

interface PageResponse {
  page: DocPage;
  project: { name: string };
  spec: { version: string | null };
  /** Present when the page was read in another language. */
  localization?: PageLocalization;
}

/** " *(required)*: description", or the parts of it a field has. */
function fieldTail(required: boolean, description: string | undefined): string {
  const req = required ? " *(required)*" : "";
  const desc = description !== undefined && description.trim() !== "" ? `: ${description.trim()}` : "";
  return `${req}${desc}`;
}

export function formatEndpoint(data: PageResponse): string {
  const { page, project, spec } = data;
  const content: EndpointContent = page.content ?? page;
  const lines: string[] = [];

  lines.push(`# ${page.title}`);
  if (spec.version !== null) lines.push(`**Version:** ${spec.version}`);
  lines.push(`**Project:** ${project.name}`);
  if (page.method !== undefined && page.path !== undefined) {
    lines.push(`\`${page.method} ${page.path}\``);
  }
  lines.push("");

  if (content.deprecated === true) {
    const note = content.deprecationNote?.trim() ?? "";
    lines.push(`**Deprecated.**${note !== "" ? ` ${note}` : ""}`);
    lines.push("");
  }

  // A generated page's description is often its title again, which says nothing new.
  const description = content.description?.trim() ?? "";
  if (description !== "" && description !== page.title.trim()) {
    lines.push(description);
    lines.push("");
  }

  if (content.parameters !== undefined && content.parameters.length > 0) {
    lines.push("## Parameters");
    for (const p of content.parameters) {
      lines.push(`- **${p.name}** (${p.in})${fieldTail(p.required, p.description)}`);
    }
    lines.push("");
  }

  const bodyFields = content.requestBody?.fields ?? [];
  if (bodyFields.length > 0) {
    const type = content.requestBody?.contentType;
    lines.push(`## Request body${type !== undefined && type !== "" ? ` (${type})` : ""}`);
    for (const f of bodyFields) {
      lines.push(`- **${f.name}** (${f.type})${fieldTail(f.required, f.description)}`);
    }
    lines.push("");
  }

  if (content.responses !== undefined) {
    const entries = Object.entries(content.responses);
    if (entries.length > 0) {
      lines.push("## Responses");
      for (const [code, resp] of entries) {
        const desc = resp.description !== undefined ? `: ${resp.description}` : "";
        lines.push(`- **${code}**${desc}`);
      }
      lines.push("");
    }
  }

  if (content.codeExamples !== undefined && content.codeExamples.length > 0) {
    lines.push("## Code Examples");
    for (const ex of content.codeExamples) {
      lines.push(`\`\`\`${ex.language}`);
      lines.push(ex.code);
      lines.push("```");
      lines.push("");
    }
  }

  return lines.join("\n");
}

export async function getEndpoint(
  apiUrl: string,
  projectId: string,
  slug: string,
  locale?: string,
): Promise<string> {
  const data = await readIn(apiUrl, projectId, locale, () =>
    apiFetch<PageResponse>(
      `${apiUrl}/public/docs/${encodeURIComponent(projectId)}/pages/${encodeURIComponent(slug)}${localeParam(locale, "?")}`,
    ),
  );
  return localizationNotice(data.localization) + formatEndpoint(data);
}

// ─── Tool: list_endpoints ──────────────────────────────────────────────────────

interface NavItem {
  slug: string;
  title: string;
  /** "endpoint", "guide" or "link"; a link's slug is its URL. */
  type?: string;
  method?: string;
  path?: string;
  groupSlug?: string | null;
}

interface NavSection {
  title: string;
  items: NavItem[];
}

interface NavTab {
  label: string;
  sections?: NavSection[];
}

export interface NavResponse {
  sections: NavSection[];
  /** A tabbed site: `sections` is only the first tab, each tab carries its own. */
  tabs?: NavTab[];
}

/**
 * Above this many endpoints a full listing costs the model more context than it
 * is worth (GitHub's 1,242 run past 100 KB), so the sections are listed with
 * their counts and `section` opens one.
 */
const FULL_LISTING_MAX_ENDPOINTS = 150;

/** Every section of the site, each tab's under its label when the site has tabs. */
function navSections(data: NavResponse): { tab: string | null; section: NavSection }[] {
  const tabs = data.tabs ?? [];
  if (tabs.length === 0) return data.sections.map((section) => ({ tab: null, section }));
  return tabs.flatMap((t) => (t.sections ?? []).map((section) => ({ tab: t.label, section })));
}

function isEndpoint(item: NavItem): boolean {
  return item.method !== undefined && item.path !== undefined;
}

function formatNavItem(item: NavItem): string {
  if (isEndpoint(item)) return `  - **${item.title}** \`${item.method} ${item.path}\` (slug: \`${item.slug}\`)`;
  // A link leaves the docs site: no tool reads it, so it carries no slug.
  if (item.type === "link") return `  - **${item.title}**: ${item.slug}`;
  return `  - **${item.title}** (guide, ${readBy(item)})`;
}

export function formatNav(data: NavResponse, section: string | undefined): string {
  let sections = navSections(data).filter((s) => s.section.items.length > 0);
  const filtered = section !== undefined && section !== "";

  if (filtered) {
    const lower = section.toLowerCase();
    sections = sections.filter((s) => s.section.title.toLowerCase().includes(lower));
  }

  if (sections.length === 0) {
    return filtered ? `No section matches "${section}".` : "No endpoints found.";
  }

  const total = sections.reduce((n, s) => n + s.section.items.filter(isEndpoint).length, 0);
  const compact = !filtered && total > FULL_LISTING_MAX_ENDPOINTS;

  let lastTab: string | null = null;
  const blocks = sections.map(({ tab, section: s }) => {
    const heading = tab !== null && tab !== lastTab ? `## ${tab}\n\n` : "";
    lastTab = tab;
    const endpoints = s.items.filter(isEndpoint);
    // Compact: an endpoint section becomes one line; guides and links stay, they are few.
    const shown = compact ? s.items.filter((i) => !isEndpoint(i)) : s.items;
    const lines = shown.map(formatNavItem);
    if (compact && endpoints.length > 0) lines.push(`  - ${endpoints.length} endpoint${endpoints.length === 1 ? "" : "s"}`);
    return `${heading}### ${s.title}\n${lines.join("\n")}`;
  });

  const lead = compact
    ? `${total} endpoints, too many to list at once. Pass \`section\` with a section name below to list its endpoints, or use search_docs.\n\n`
    : "";
  return lead + blocks.join("\n\n");
}

async function fetchNav(apiUrl: string, projectId: string, locale?: string): Promise<NavResponse> {
  return apiFetch<NavResponse>(`${apiUrl}/public/docs/${encodeURIComponent(projectId)}/nav${localeParam(locale, "?")}`);
}

export async function listEndpoints(
  apiUrl: string,
  projectId: string,
  section: string | undefined,
  locale?: string,
): Promise<string> {
  // The languages line is how an agent learns what `locale` can be.
  const [nav, languages] = await Promise.all([
    readIn(apiUrl, projectId, locale, () => fetchNav(apiUrl, projectId, locale)),
    fetchLanguages(apiUrl, projectId),
  ]);
  const listing = formatNav(nav, section);
  const languagesLine = formatLanguages(languages);
  return languagesLine !== "" ? `${listing}\n\n${languagesLine}` : listing;
}

// ─── Tool: get_changelog ───────────────────────────────────────────────────────

interface ChangelogSummary {
  added: number;
  removed: number;
  changed: number;
  totalBreaking: number;
  totalPotentiallyBreaking: number;
  totalNonBreaking: number;
}

interface ChangelogEntry {
  id: string;
  fromVersion: string;
  toVersion: string;
  hasBreakingChanges: boolean;
  generatedAt: string;
  markdown?: string | null;
  summary?: ChangelogSummary | null;
  /** The entry's spec diff as JSON. Only the detail route sends it, on every plan. */
  diffRaw?: string;
  /** Studio deprecations (`ChangelogDeprecation` in @octri/shared). Detail route, every plan. */
  deprecations?: {
    kind: "deprecated" | "updated" | "undeprecated" | "noteRemoved";
    slug: string;
    method?: string;
    path?: string;
    note?: string;
  }[];
  /** Broken SDK methods (`ChangelogSdkImpact` in @octri/shared). Detail route, every plan. */
  sdkImpact?: {
    packageVersion?: string;
    methods: { kind: "removed" | "breaking"; method: string; path: string; name?: string }[];
  } | null;
}

/** The release notes a free entry has no markdown for. A paid entry's markdown already says them. */
function releaseNoteLines(entry: ChangelogEntry): string[] {
  const lines: string[] = [];
  const methods = entry.sdkImpact?.methods ?? [];
  if (methods.length > 0) {
    const shipped = entry.sdkImpact?.packageVersion;
    lines.push("", "### SDK impact", ...(shipped !== undefined ? ["", `Shipped in SDK v${shipped}.`] : []), "");
    for (const m of methods) {
      const label = m.name !== undefined ? `\`${m.name}()\`` : `\`${m.method} ${m.path}\``;
      lines.push(m.kind === "removed" ? `- ${label} is gone: the endpoint was removed.` : `- ${label} has a breaking change.`);
    }
  }
  const deprecations = entry.deprecations ?? [];
  if (deprecations.length > 0) {
    lines.push("", "### Deprecations", "");
    for (const d of deprecations) {
      const label = `\`${d.method !== undefined && d.path !== undefined ? `${d.method} ${d.path}` : d.slug}\``;
      const note = d.note !== undefined ? ` ${d.note}` : "";
      const text = {
        deprecated: `is now deprecated.${note}`,
        updated: `deprecation notice updated.${note}`,
        noteRemoved: "deprecation notice removed.",
        undeprecated: "is no longer deprecated.",
      }[d.kind];
      lines.push(`- ${label} ${text}`);
    }
  }
  return lines;
}

/** The parts of a serialized spec diff (`SpecDiff` in @octri/shared) this tool reads. */
interface DiffEndpoint {
  method?: string;
  path?: string;
  status?: string;
  changes?: { description?: string; breaking?: string }[];
}

/** Endpoints listed per entry, so one large release can't fill an agent's context. */
const CHANGELOG_DIFF_ENDPOINTS = 15;

/**
 * An entry's changes, read from its diff: one line per endpoint that changed,
 * with what changed beneath it. Undefined when the diff can't be read.
 */
function diffLines(diffRaw: string): string[] | undefined {
  let endpoints: DiffEndpoint[];
  try {
    const parsed = JSON.parse(diffRaw) as { endpoints?: unknown };
    if (!Array.isArray(parsed.endpoints)) return undefined;
    endpoints = (parsed.endpoints as DiffEndpoint[]).filter((e) => e.status !== undefined && e.status !== "unchanged");
  } catch {
    return undefined;
  }
  const lines: string[] = [];
  for (const endpoint of endpoints.slice(0, CHANGELOG_DIFF_ENDPOINTS)) {
    lines.push(`- **${endpoint.method ?? ""} ${endpoint.path ?? ""}** ${endpoint.status ?? ""}`.replace(/\s+/g, " ").trim());
    if (endpoint.status !== "changed") continue;
    for (const change of endpoint.changes ?? []) {
      const text = change.description?.trim() ?? "";
      if (text === "") continue;
      const flag = change.breaking === "breaking" ? " (breaking)" : "";
      lines.push(`  - ${text}${flag}`);
    }
  }
  if (endpoints.length > CHANGELOG_DIFF_ENDPOINTS) {
    lines.push(`- and ${endpoints.length - CHANGELOG_DIFF_ENDPOINTS} more endpoints`);
  }
  return lines;
}

interface ChangelogListResponse {
  changelogs: ChangelogEntry[];
  total: number;
  release?: {
    revision: number;
    version: string;
    publishedAt: string;
    changelog: string;
  };
}

export function formatChangelog(
  entries: ChangelogEntry[],
  breakingOnly: boolean,
  release?: ChangelogListResponse["release"],
): string {
  const subset = breakingOnly
    ? entries.filter((e) => e.hasBreakingChanges).slice(0, 3)
    : entries.slice(0, 3);

  const history = subset
    .map((entry) => {
      const date = new Date(entry.generatedAt).toLocaleDateString("en-US", {
        year: "numeric",
        month: "long",
        day: "numeric",
      });
      const breakingTag = entry.hasBreakingChanges
        ? " (**Breaking changes**)"
        : "";
      const lines = [
        `## ${entry.fromVersion} → ${entry.toVersion}${breakingTag}`,
        `*${date}*`,
        "",
      ];

      const fromDiff = entry.diffRaw !== undefined ? diffLines(entry.diffRaw) : undefined;
      if (entry.markdown !== null && entry.markdown !== undefined) {
        lines.push(entry.markdown);
      } else if (fromDiff !== undefined && fromDiff.length > 0) {
        lines.push(...fromDiff);
      } else if (entry.summary !== null && entry.summary !== undefined) {
        lines.push(`- Added: ${entry.summary.added}`);
        lines.push(`- Removed: ${entry.summary.removed}`);
        lines.push(`- Changed: ${entry.summary.changed}`);
        lines.push(`- Breaking: ${entry.summary.totalBreaking}`);
        lines.push(
          `- Potentially breaking: ${entry.summary.totalPotentiallyBreaking}`,
        );
      }
      if (entry.markdown === null || entry.markdown === undefined) {
        lines.push(...releaseNoteLines(entry));
      }

      return lines.join("\n");
    })
    .join("\n\n---\n\n");

  if (breakingOnly) {
    return history === "" ? "No breaking changes found in recent history." : history;
  }

  const note = release?.changelog.trim();
  const releaseNote = release !== undefined && note !== undefined && note !== ""
    ? `## Release v${release.version}\n\n${note}`
    : "";
  if (releaseNote !== "" && history !== "") return `${releaseNote}\n\n---\n\n${history}`;
  if (releaseNote !== "") return releaseNote;
  if (history === "") {
    return breakingOnly
      ? "No breaking changes found in recent history."
      : "No changelog entries found.";
  }
  return history;
}

export async function getChangelog(
  apiUrl: string,
  projectId: string,
  breakingOnly: boolean,
  locale?: string,
): Promise<string> {
  const base = `${apiUrl}/public/changelog/${encodeURIComponent(projectId)}`;
  const data = await apiFetch<ChangelogListResponse>(base);
  // The list carries each entry's heading only; what changed is on the entry's
  // own route, which is also the one that translates. Fetch it for the few
  // entries shown, keeping the heading when one fails, except for a language
  // the docs aren't in: the heading alone would pass the source text off as it.
  const shown = (breakingOnly ? data.changelogs.filter((e) => e.hasBreakingChanges) : data.changelogs).slice(0, 3);
  const detailed = await readIn(apiUrl, projectId, locale, () =>
    Promise.all(
      shown.map(async (entry) => {
        try {
          return { ...entry, ...(await apiFetch<ChangelogEntry>(`${base}/${encodeURIComponent(entry.id)}${localeParam(locale, "?")}`)) };
        } catch (err) {
          if (err instanceof ApiError && err.code === "LOCALE_NOT_SERVED") throw err;
          return entry;
        }
      }),
    ),
  );
  return formatChangelog(detailed, breakingOnly, data.release);
}

// ─── Tool: list_sdks ───────────────────────────────────────────────────────────

interface SdkBuild {
  lang: string;
  version: string;
  downloadUrl: string;
}

interface SdkArtifactsResponse {
  builds: SdkBuild[];
  cdnEnabled: boolean;
}

export async function listSdks(apiUrl: string, projectId: string): Promise<string> {
  const data = await apiFetch<SdkArtifactsResponse>(
    `${apiUrl}/public/sdk/${encodeURIComponent(projectId)}/latest-artifacts`,
  );

  if (data.builds.length === 0) {
    return "No SDK client libraries have been published for this API yet.";
  }

  const rows = data.builds
    .map((b) => `- **${b.lang}** v${b.version}, download: ${b.downloadUrl}`)
    .join("\n");

  const cdnNote = data.cdnEnabled
    ? "\n\nThese SDKs are also available via the hosted CDN."
    : "";

  return `## Available SDKs\n\n${rows}${cdnNote}`;
}

// ─── Tool: get_guide ───────────────────────────────────────────────────────────

interface PublicGuide {
  slug: string;
  title: string;
  compiledHtml: string;
  group: { slug: string; title: string } | null;
}

/**
 * Turns the compiled HTML into readable plain text for AI context. Headings
 * keep their Markdown level and list items their bullet, so an agent can still
 * tell a section from the paragraph under it.
 */
export function htmlToText(html: string): string {
  return html
    .replace(/<\s*(script|style)\b[^>]*>[\s\S]*?<\/\s*\1\s*>/gi, "")
    .replace(/<\s*h([1-6])\b[^>]*>/gi, (_tag, level: string) => `\n\n${"#".repeat(Number(level))} `)
    .replace(/<\s*li\b[^>]*>/gi, "\n- ")
    .replace(/<\s*br\s*\/?>/gi, "\n")
    // A list item's line starts at its opening tag, so its close adds none.
    .replace(/<\/\s*(p|div|h[1-6]|pre|tr)\s*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export async function getGuide(
  apiUrl: string,
  projectId: string,
  slug: string,
  groupSlug: string | undefined,
  locale?: string,
): Promise<string> {
  const pid = encodeURIComponent(projectId);
  // A guide in a group is only served under its group, and models rarely pass
  // one: the navigation says which group a slug belongs to. Slugs and groups
  // are the same in every language, and the source navigation lists a guide
  // that a language's navigation may hide while it is untranslated.
  const group =
    groupSlug !== undefined && groupSlug !== ""
      ? groupSlug
      : navSections(await fetchNav(apiUrl, projectId))
          .flatMap((s) => s.section.items)
          .find((i) => i.type === "guide" && i.slug === slug)?.groupSlug ?? undefined;
  const path =
    group !== undefined
      ? `${apiUrl}/public/docs/${pid}/guides/${encodeURIComponent(group)}/${encodeURIComponent(slug)}`
      : `${apiUrl}/public/docs/${pid}/guides/${encodeURIComponent(slug)}`;

  const data = await readIn(apiUrl, projectId, locale, () =>
    apiFetch<{ guide: PublicGuide; localization?: PageLocalization }>(`${path}${localeParam(locale, "?")}`),
  );
  const guide = data.guide;
  const section = guide.group !== null ? `\n*Section: ${guide.group.title}*` : "";
  return `${localizationNotice(data.localization)}# ${guide.title}${section}\n\n${htmlToText(guide.compiledHtml)}`;
}

// ─── Tool: get_sdk_methods ─────────────────────────────────────────────────────

interface SdkMethod {
  slug: string;
  title: string;
  method: string | null;
  path: string | null;
  methodName: string;
  snippets: Record<string, string>;
}

interface SdkMethodsResponse {
  languages: string[];
  endpoints: SdkMethod[];
}

function formatSdkMethods(data: SdkMethodsResponse, slug: string | undefined): string {
  if (data.endpoints.length === 0) {
    return slug !== undefined && slug !== ""
      ? `No SDK method found for endpoint "${slug}".`
      : "No SDK methods are available for this project yet.";
  }

  return data.endpoints
    .map((ep) => {
      const id = `${ep.method ?? ""} ${ep.path ?? ""}`.trim();
      const blocks = Object.entries(ep.snippets)
        .map(([lang, code]) => `**${lang}**\n\`\`\`${lang}\n${code}\n\`\`\``)
        .join("\n\n");
      // No method name in the heading: `methodName` is the flat generator name
      // (`apiKeysList`), not the call the SDK exposes (`client.apiKeys.list()`),
      // which the code below shows.
      return `## ${ep.title}\n\`${id}\`\n\n${blocks}`;
    })
    .join("\n\n---\n\n");
}

export async function getSdkMethods(
  apiUrl: string,
  projectId: string,
  slug: string | undefined,
  language: string | undefined,
): Promise<string> {
  const params = new URLSearchParams();
  if (slug !== undefined && slug !== "") params.set("slug", slug);
  if (language !== undefined && language !== "") params.set("language", language);
  const index = slug === undefined || slug === "";
  // The index prints no code, so one language's snippets are all it needs to
  // fetch: every language of every endpoint ran past a megabyte for Twilio.
  if (index && !params.has("language")) params.set("language", "typescript");
  const qs = params.toString();
  const url = `${apiUrl}/public/sdk/${encodeURIComponent(projectId)}/methods${qs !== "" ? `?${qs}` : ""}`;

  const data = await apiFetch<SdkMethodsResponse>(url);
  return index ? formatSdkMethodIndex(data) : formatSdkMethods(data, slug);
}

/** The API's own cap on endpoints per methods response. */
const SDK_METHODS_PAGE = 200;

export function formatSdkMethodIndex(data: SdkMethodsResponse): string {
  if (data.endpoints.length === 0) return "No SDK methods are available for this project yet.";
  const rows = data.endpoints.map((ep) => {
    const id = `${ep.method ?? ""} ${ep.path ?? ""}`.trim();
    return `- **${ep.title}**${id !== "" ? ` \`${id}\`` : ""} (slug: \`${ep.slug}\`)`;
  });
  const more =
    data.endpoints.length >= SDK_METHODS_PAGE
      ? `\n\nThe first ${SDK_METHODS_PAGE} endpoints by path. Use search_docs to find the slug of any other.`
      : "";
  return `${rows.join("\n")}\n\nPass \`slug\` to get the code for one endpoint in every SDK language.${more}`;
}

// ─── Arguments ─────────────────────────────────────────────────────────────────

/**
 * One valid call of each documentation tool, quoted back when a call's
 * arguments don't fit the tool's schema: a model shown a working call copies
 * its shape, where one told only "invalid" guesses again.
 */
export const DOCS_TOOL_EXAMPLES: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  search_docs: { query: "create a webhook" },
  get_endpoint: { slug: "create-webhook" },
  list_endpoints: { section: "Webhooks" },
  get_changelog: { breakingOnly: true },
  list_sdks: {},
  get_guide: { slug: "quickstart" },
  get_sdk_methods: { slug: "create-webhook", language: "python" },
};

/** "a string", "a number", "an array": the JSON type of a value, for the reply. */
function jsonTypeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  const type = typeof value;
  return type === "object" ? "an object" : `a ${type}`;
}

/** The same phrase for a JSON Schema `type`; the docs tools only take scalars. */
function schemaTypeLabel(type: string): string {
  return type === "integer" ? "a number" : type === "array" || type === "object" ? `an ${type}` : `a ${type}`;
}

/** Where an agent finds a valid value for an argument it got wrong. */
function argumentSource(name: string): string {
  if (name === "slug") return " search_docs and list_endpoints give each page's slug.";
  if (name === "groupSlug") return " list_endpoints gives each guide's groupSlug.";
  if (name === "locale") return " list_endpoints names the languages these docs are published in.";
  return "";
}

/**
 * Why `a` doesn't fit `tool`'s input schema, or undefined when it does. A
 * required string must also hold more than whitespace: an empty slug or query
 * can only fail at the API, after a round trip, with an answer that names
 * neither the argument nor the fix. An optional argument may be null, which
 * clients send for "not given".
 */
export function docsArgumentProblem(tool: Tool, a: Record<string, unknown>): string | undefined {
  const properties = tool.inputSchema.properties ?? {};
  const required = new Set(tool.inputSchema.required ?? []);
  const example = `A valid call: ${tool.name} ${JSON.stringify(DOCS_TOOL_EXAMPLES[tool.name] ?? {})}`;
  for (const [name, schema] of Object.entries(properties)) {
    const type = typeof schema === "object" && schema !== null && "type" in schema && typeof schema.type === "string" ? schema.type : "string";
    const expected = schemaTypeLabel(type);
    const value = a[name];
    const source = argumentSource(name);
    if (value === undefined || value === null) {
      if (required.has(name)) return `\`${name}\` is missing: ${tool.name} needs it, as ${expected}.${source} ${example}`;
      continue;
    }
    if (jsonTypeOf(value) !== expected) {
      return `\`${name}\` must be ${expected}, not ${jsonTypeOf(value)}.${source} ${example}`;
    }
    if (required.has(name) && typeof value === "string" && value.trim() === "") {
      return `\`${name}\` is empty: ${tool.name} needs a non-empty value.${source} ${example}`;
    }
  }
  return undefined;
}

// ─── Dispatch ──────────────────────────────────────────────────────────────────

/** True for one of the seven documentation tools every server carries. */
export function isDocsTool(name: string): boolean {
  return TOOLS.some((t) => t.name === name);
}

/**
 * Runs one documentation tool against the Octri API and returns its text.
 * Callers check `isDocsTool` first; an unknown name is a programming error.
 */
export async function runDocsTool(
  name: string,
  a: Record<string, unknown>,
  apiUrl: string,
  projectId: string,
): Promise<string> {
  // Checked before any request: a call the API can only refuse costs a round
  // trip and comes back without the argument at fault or a call that works.
  const tool = TOOLS.find((t) => t.name === name);
  // Every string goes into a URL: a lone surrogate would make building it throw.
  a = Object.fromEntries(Object.entries(a).map(([key, value]) => [key, typeof value === "string" ? wellFormedText(value) : value]));
  const problem = tool !== undefined ? docsArgumentProblem(tool, a) : undefined;
  if (problem !== undefined) throw new Error(problem);
  // An empty tag is the source language, the same as leaving it out.
  const locale = typeof a["locale"] === "string" && a["locale"].trim() !== "" ? a["locale"].trim() : undefined;
  switch (name) {
    case "search_docs": {
      const query = typeof a["query"] === "string" ? a["query"] : "";
      const limit = typeof a["limit"] === "number" ? a["limit"] : 5;
      return searchDocs(apiUrl, projectId, query, limit, locale);
    }
    case "get_endpoint": {
      const slug = typeof a["slug"] === "string" ? a["slug"] : "";
      return getEndpoint(apiUrl, projectId, slug, locale);
    }
    case "list_endpoints": {
      const section = typeof a["section"] === "string" ? a["section"] : undefined;
      return listEndpoints(apiUrl, projectId, section, locale);
    }
    case "get_changelog":
      return getChangelog(apiUrl, projectId, a["breakingOnly"] === true, locale);
    case "list_sdks":
      return listSdks(apiUrl, projectId);
    case "get_guide": {
      const slug = typeof a["slug"] === "string" ? a["slug"] : "";
      const groupSlug = typeof a["groupSlug"] === "string" ? a["groupSlug"] : undefined;
      return getGuide(apiUrl, projectId, slug, groupSlug, locale);
    }
    case "get_sdk_methods": {
      const slug = typeof a["slug"] === "string" ? a["slug"] : undefined;
      const lang = typeof a["language"] === "string" ? a["language"] : undefined;
      return getSdkMethods(apiUrl, projectId, slug, lang);
    }
    default:
      throw new Error(`Not a documentation tool: ${name}`);
  }
}
