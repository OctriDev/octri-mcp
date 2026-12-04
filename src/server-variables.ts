import { envValue, type EnvSource } from "./env.js";

// ─── Server variables ─────────────────────────────────────────────────────────
//
// Some APIs have one host per customer: Zendesk is `https://{subdomain}.zendesk.com`.
// A server that called one fixed base URL could serve one tenant only. A
// manifest with a `baseUrlTemplate` names the variables each caller may set,
// and the server substitutes the caller's values into that template, never a
// URL of the caller's own. A value is one DNS label (or one of the variable's
// listed values), so it can pick a tenant but not a different host.

/** One placeholder of a base URL template that a caller may set. */
export interface ServerVariable {
  /** The name inside the braces, as the API's spec writes it. */
  name: string;
  /** The value when the caller sets none. */
  default: string;
  /** The only values accepted, when the spec lists them. */
  enum?: string[];
  /** The spec's words for it. */
  description?: string;
  /** The request header a hosted server reads it from: `x-octri-server-subdomain`. */
  header: string;
  /** The variable a local server reads it from, after the prefix: `SERVER_SUBDOMAIN`. */
  env: string;
}

/** A base URL whose `{name}` placeholders each caller fills in. */
export interface BaseUrlTemplate {
  /** The URL with a `{name}` for each variable below, every other part fixed. */
  url: string;
  variables: ServerVariable[];
}

/**
 * One DNS label: letters, digits and inner hyphens, at most 63 characters.
 * No dot, slash, colon or `@`, so a value cannot add a host, port, path or
 * credentials to the URL it fills.
 */
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The header for a variable: `x-octri-server-` and its name in lower-case kebab. */
export function serverVariableHeader(name: string): string {
  return `x-octri-server-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}`;
}

/** The variable suffix for a variable: `SERVER_` and its name in upper snake case. */
export function serverVariableEnv(name: string): string {
  return `SERVER_${name.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "")}`;
}

/**
 * The value a caller sent for a variable, checked: the listed value it
 * matches, or a single DNS label in lower case. An error names where the
 * value came from (`source`: the header by default, or a local server's
 * variable) and says what was wrong without echoing the value back.
 */
export function checkServerVariable(
  variable: ServerVariable,
  raw: string,
  source: string = variable.header,
): { ok: true; value: string } | { ok: false; error: string } {
  const value = raw.trim();
  if (variable.enum !== undefined) {
    if (variable.enum.includes(value)) return { ok: true, value };
    return { ok: false, error: `${source} must be one of: ${variable.enum.join(", ")}.` };
  }
  const lower = value.toLowerCase();
  if (LABEL.test(lower)) return { ok: true, value: lower };
  return {
    ok: false,
    error: `${source} must be letters, digits and hyphens (1 to 63, not starting or ending with a hyphen).`,
  };
}

/**
 * The template with each variable replaced: the caller's checked value, else
 * the default. An unchecked value never reaches the URL.
 */
export function fillBaseUrlTemplate(
  template: BaseUrlTemplate,
  values: Record<string, string>,
  sourceOf: (variable: ServerVariable) => string = (variable) => variable.header,
): { ok: true; url: string } | { ok: false; error: string } {
  const filled: Record<string, string> = {};
  for (const variable of template.variables) {
    const raw = values[variable.name];
    if (raw === undefined) {
      filled[variable.name] = variable.default;
      continue;
    }
    const checked = checkServerVariable(variable, raw, sourceOf(variable));
    if (!checked.ok) return checked;
    filled[variable.name] = checked.value;
  }
  const url = template.url.replace(/\{([^{}]+)\}/g, (placeholder, name: string) =>
    Object.hasOwn(filled, name) ? filled[name]! : placeholder,
  );
  return { ok: true, url };
}

/** The values a local server's environment sets: `OCTRI_SERVER_SUBDOMAIN=acme`. */
export function serverVariableValues(template: BaseUrlTemplate, env: EnvSource): Record<string, string> {
  const values: Record<string, string> = {};
  for (const variable of template.variables) {
    const value = envValue(env.vars, `${env.prefix}_${variable.env}`);
    if (value !== undefined) values[variable.name] = value;
  }
  return values;
}
