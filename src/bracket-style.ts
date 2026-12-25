// =============================================================================
// A value written in brackets, OpenAPI's `style: deepObject`
//
// `expand[]=a`, `customer[name]=Ada`, `items[0][price]=p`. OpenAPI defines only
// the object of plain values; the rest is what the APIs that use the style
// (Stripe) read. The SDKs write the same table: `bracket-cases.json` is the
// generator's own (shared/functions/bracketStyle.js), and every place that
// builds a request replays it. octri-mcp carries a copy of this file, because
// it is published on its own; a test holds the two together.
// =============================================================================

/** The name and value pairs of `value` under `name`, not yet encoded. */
export function bracketPairs(name: string, value: unknown): [string, string][] {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) {
    // Items that have parts of their own are numbered, to keep those together.
    const numbered = value.some((item) => typeof item === "object" && item !== null);
    return value.flatMap((item, index) =>
      bracketPairs(`${name}[${numbered ? String(index) : ""}]`, item),
    );
  }
  if (typeof value !== "object") return [[name, String(value)]];
  return Object.entries(value).flatMap(([key, member]) => bracketPairs(`${name}[${key}]`, member));
}
