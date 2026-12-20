import type { Tool } from "@modelcontextprotocol/server";

import { readEnv, type EnvSource } from "./env.js";
import { isReadMethod } from "./permissions.js";
import type { CodeLanguage, CodeModeManifest } from "./code-sdk.js";
import type { UserPermissions } from "./config.js";

// ─── Function tools ────────────────────────────────────────────────────────────
//
// A tool whose body is the owner's own TypeScript or Python. It runs exactly as
// a code mode script runs (code-mode.ts): the same WebAssembly sandbox, the
// same limits, and the same `client`, whose every call goes back through the
// server's own call path. So a function tool asks for every approval, is held
// to every scope, permission and safety limit, and is counted in usage and the
// audit log, call by call, as if the agent had made those calls itself.
//
// Two things differ from `run_code`. The code is the owner's, published with
// the project, not the agent's; and the tool's arguments and the owner's
// configuration reach it as `args` and `config`. A tool published as
// read-only (`writes` false) is refused any operation that changes data,
// before it is sent, so its read-only hint is a promise the runtime keeps.
//
// Mirrors `McpFunctionManifest` and `McpFunctionsManifest` in @octri/shared
// (this package does not depend on it).

export interface FunctionTool {
  slug: string;
  name: string;
  description: string;
  language: CodeLanguage;
  code: string;
  inputSchema: Tool["inputSchema"];
  writes: boolean;
  destructive: boolean;
  /** Plain values, by name. */
  config?: Record<string, string>;
  /** Names of secret values the host supplies when the tool runs. */
  secrets?: string[];
  tags?: string[];
}

export interface FunctionsManifest {
  tools: FunctionTool[];
  /** Per operation tool name, its call path under `client` in each language. */
  paths: Record<string, { typescript: string; python: string }>;
}

/** The JSON type of a value, as a schema's `type` names it. */
function jsonTypeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

/**
 * Why `args` do not fit a function tool's published arguments, or null: a
 * required one missing, or one of the wrong JSON type. Checked before the
 * sandbox starts, as an operation's are: the owner's code read a missing
 * `args.name` as undefined and went on to call the API with it.
 */
export function functionArgumentProblem(fn: Pick<FunctionTool, "name" | "inputSchema">, args: Record<string, unknown>): string | null {
  const properties = (fn.inputSchema.properties ?? {}) as Record<string, { type?: unknown }>;
  const required = fn.inputSchema.required ?? [];
  const missing = required.filter((key) => args[key] === undefined || args[key] === null || args[key] === "");
  if (missing.length > 0) {
    return `Error: ${fn.name} is missing required ${missing.length === 1 ? "argument" : "arguments"}: ${missing.join(", ")}.`;
  }
  for (const [key, value] of Object.entries(args)) {
    const expected = properties[key]?.type;
    if (typeof expected !== "string" || value === undefined || value === null) continue;
    const actual = jsonTypeOf(value);
    if (actual === expected || (expected === "number" && actual === "integer")) continue;
    return `Error: ${fn.name}'s argument \`${key}\` must be ${expected === "integer" || expected === "array" || expected === "object" ? `an ${expected}` : `a ${expected}`}, not ${actual}.`;
  }
  return null;
}

/** Where a function tool's secret values come from: the hosted server's sealed store, or the environment. */
export type FunctionSecrets = (tool: FunctionTool) => Promise<Record<string, string>>;

/** The key an allow or deny list names a function tool by, beside its name: `function:<slug>`. */
export function functionKey(fn: Pick<FunctionTool, "slug">): string {
  return `function:${fn.slug}`;
}

/**
 * Whether the end user's limits let a function tool be listed and called: not
 * denied by name or key, and in read-only mode only a tool that never writes.
 * What its code calls is checked again call by call.
 */
export function userAllowsFunction(fn: FunctionTool, permissions: UserPermissions): boolean {
  if (permissions.deny.has(fn.name) || permissions.deny.has(functionKey(fn))) return false;
  return !(permissions.readOnly && fn.writes);
}

/** A function tool's MCP hints, from what the owner published and the runtime enforces. */
export function functionAnnotations(fn: FunctionTool): Tool["annotations"] {
  return {
    title: fn.name,
    readOnlyHint: !fn.writes,
    destructiveHint: fn.writes && fn.destructive,
    // Code that makes several calls is never safe to repeat blindly, unless it only reads.
    idempotentHint: !fn.writes,
    openWorldHint: true,
  };
}

/** What a function tool's code may call: the SDK paths it was published with, in its language. */
export function functionSdkManifest(functions: FunctionsManifest, language: CodeLanguage): CodeModeManifest {
  return { languages: [language], methods: functions.paths };
}

/** Why a read-only function tool's call is refused, or null to let it through. */
export function readOnlyRefusal(fn: FunctionTool, tool: { name: string; http: { method: string } }): string | null {
  if (fn.writes || isReadMethod(tool.http.method)) return null;
  return `${fn.name} is published as read-only, so it cannot call ${tool.name}, which changes data. Nothing was sent.`;
}

/** The pseudo-operation a function tool's scope is read off: a write scope when it may write. */
export function functionScopeSubject(fn: FunctionTool): { slug: string; http: { method: string } } {
  return { slug: functionKey(fn), http: { method: fn.writes ? "POST" : "GET" } };
}

/** Configuration names a function's code can read, as `config.NAME`. */
export function configNames(fn: FunctionTool): string[] {
  return [...Object.keys(fn.config ?? {}), ...(fn.secrets ?? [])];
}

/**
 * Secret values from the environment, for a server on the user's own machine:
 * `<PREFIX>_FN_<NAME>` (OCTRI_FN_STRIPE_KEY). The owner's secrets never ship in
 * a package; whoever runs it sets them.
 */
export function envFunctionSecrets(env: EnvSource): FunctionSecrets {
  return async (fn) => {
    const out: Record<string, string> = {};
    for (const name of fn.secrets ?? []) {
      const value = readEnv(env, `FN_${name}`);
      if (value !== undefined && value !== "") out[name] = value;
    }
    return out;
  };
}
