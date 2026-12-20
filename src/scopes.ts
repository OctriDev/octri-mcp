import { functionScopeSubject } from "./functions.js";
import { findServedTool, type ToolManifest } from "./server.js";
import { CALL_READ_TOOL, CALL_TOOL } from "./tool-search.js";
import { isReadMethod } from "./permissions.js";

// ─── OAuth scopes ──────────────────────────────────────────────────────────────
//
// What a signed-in person let an MCP client do, when Octri is the
// authorization server (Octri sign-in or the key page). A token carries some of:
//
//   docs:read              the documentation tools
//   tools:read             every operation that only reads (GET, HEAD, OPTIONS)
//   tools:write            every operation, writes included
//   tools:<group>:read     the reads of one tool group's operations
//   tools:<group>:write    every operation of one tool group
//
// A write scope includes the read scope of the same reach, and any tools scope
// includes docs:read: the docs are the reference for the tools, and reading
// them is never more than calling a read tool. A token with no scopes recorded
// predates scopes and holds all of them.
//
// Every operation call goes through one check (see `runOperation` in
// server.ts), whichever way it was reached: by its own name, through
// `call_tool`, as a step of a chained tool, or as an SDK call inside a
// `run_code` script. A chained tool needs the scopes of every step.
//
// Mirrors the scope names in @octri/shared (`MCP_OAUTH_SCOPES`), which this
// package does not depend on.

export const SCOPE_DOCS_READ = "docs:read";
export const SCOPE_TOOLS_READ = "tools:read";
export const SCOPE_TOOLS_WRITE = "tools:write";

/** The read and write scopes of one tool group. */
export function groupScopes(group: string): { read: string; write: string } {
  return { read: `tools:${group}:read`, write: `tools:${group}:write` };
}

/**
 * The scopes a person signed in with, for one session. Mutable: a client that
 * signs in again with more access keeps its session, and each request's token
 * replaces the set (see the hosted server in the Octri API).
 */
export interface ScopeGrant {
  granted: Set<string>;
}

/** Every scope a server offers: the three base scopes, and a read and a write scope per tool group. */
export function scopesSupported(groups: readonly string[]): string[] {
  return [SCOPE_DOCS_READ, SCOPE_TOOLS_READ, SCOPE_TOOLS_WRITE, ...groups.flatMap((g) => [groupScopes(g).read, groupScopes(g).write])];
}

/** Whether a grant lets the documentation tools be used. */
export function grantAllowsDocs(grant: ScopeGrant): boolean {
  for (const scope of grant.granted) if (scope === SCOPE_DOCS_READ || scope.startsWith("tools:")) return true;
  return false;
}

/** The groups whose published members include an operation, by its endpoint slug. */
function groupsOfTool(manifest: Pick<ToolManifest, "groups">, slug: string): string[] {
  return (manifest.groups ?? []).filter((g) => g.tools.includes(slug)).map((g) => g.slug);
}

/** Whether a grant lets one operation run: a read needs a read or write scope, a write a write scope. */
export function grantAllowsOperation(
  grant: ScopeGrant,
  tool: { slug: string; http: { method: string } },
  manifest: Pick<ToolManifest, "groups">,
): boolean {
  const { granted } = grant;
  const reads = isReadMethod(tool.http.method);
  if (granted.has(SCOPE_TOOLS_WRITE)) return true;
  if (reads && granted.has(SCOPE_TOOLS_READ)) return true;
  return groupsOfTool(manifest, tool.slug).some((g) => {
    const scopes = groupScopes(g);
    return granted.has(scopes.write) || (reads && granted.has(scopes.read));
  });
}

/**
 * The scope to ask for when a grant does not reach an operation, or null when
 * it does. On a tool group's own server that group's scope, otherwise the
 * project-wide one: `tools:write` for a write, `tools:read` for a read.
 */
export function missingScopeFor(
  grant: ScopeGrant,
  tool: { slug: string; http: { method: string } },
  manifest: Pick<ToolManifest, "groups">,
  servedGroup?: string,
): string | null {
  if (grantAllowsOperation(grant, tool, manifest)) return null;
  const reads = isReadMethod(tool.http.method);
  if (servedGroup !== undefined) return reads ? groupScopes(servedGroup).read : groupScopes(servedGroup).write;
  return reads ? SCOPE_TOOLS_READ : SCOPE_TOOLS_WRITE;
}

/**
 * The scope a call needs and the grant lacks, by the name an agent called,
 * or null when the grant reaches it (or the name is not an operation or a
 * chained tool, which the server answers itself). A chained tool needs every
 * step's scope; the first a step lacks is the one named, a write before a read.
 */
export function missingScopeForName(
  grant: ScopeGrant,
  manifest: ToolManifest,
  name: string,
  servedGroup?: string,
): string | null {
  const served = findServedTool(manifest, name);
  if (served === undefined) return null;
  // A function tool is checked as a read, or a write when it may write; each
  // call its code makes is checked again on its own.
  const tools =
    served.kind === "operation"
      ? [served.tool]
      : served.kind === "chain"
        ? served.chain.steps.map((s) => s.tool)
        : [functionScopeSubject(served.fn)];
  const missing = tools.map((t) => missingScopeFor(grant, t, manifest, servedGroup)).filter((s): s is string => s !== null);
  return missing.find((s) => s.endsWith(":write")) ?? missing[0] ?? null;
}

/**
 * The scope a JSON-RPC message needs and the grant lacks, read before the
 * server sees it: a `tools/call` by name, or through `call_tool` /
 * `call_read_tool`. Lets the HTTP layer answer `403 insufficient_scope` so the
 * client can ask the person for more. A script's SDK calls cannot be read this
 * way; `run_code` refuses them one by one with the same scope named.
 */
export function missingScopeForMessage(
  grant: ScopeGrant,
  manifest: ToolManifest,
  message: unknown,
  servedGroup?: string,
): string | null {
  if (message === null || typeof message !== "object" || Array.isArray(message)) return null;
  const { method, params } = message as { method?: unknown; params?: unknown };
  if (method !== "tools/call" || params === null || typeof params !== "object") return null;
  const { name, arguments: args } = params as { name?: unknown; arguments?: unknown };
  if (typeof name !== "string") return null;
  if (name === CALL_TOOL || name === CALL_READ_TOOL) {
    let forwarded: unknown = args;
    if (typeof forwarded === "string") {
      try {
        forwarded = JSON.parse(forwarded) as unknown;
      } catch {
        return null;
      }
    }
    const inner = forwarded !== null && typeof forwarded === "object" ? (forwarded as { name?: unknown }).name : undefined;
    return typeof inner === "string" ? missingScopeForName(grant, manifest, inner.trim(), servedGroup) : null;
  }
  return missingScopeForName(grant, manifest, name, servedGroup);
}

/** What an agent is told when a call needs more than the person allowed. */
export function insufficientScopeText(name: string, scope: string): string {
  const write = scope.endsWith(":write");
  return (
    `Not sent: ${name} ${write ? "changes data" : "reads data"}, and the person signed in without ${write ? "write" : "read"} access (it needs the ${scope} scope). ` +
    `Nothing was sent. Tell the user: they can sign in again and allow ${write ? "changes" : "access"} if they want this to run.`
  );
}
