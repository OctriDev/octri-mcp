import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { bracketPairs } from "./bracket-style.js";
import { buildOperationRequest, type OperationTool } from "./operations.js";

// The generated SDKs' own table, kept in the monorepo's shared package.
const table = new URL("../../shared/src/sdk/bracket-cases.json", import.meta.url);

interface BracketCase {
  name: string;
  value: unknown;
  pairs: [string, string][];
}

/** The request one tool call sends, built but not sent. */
function sent(http: Partial<OperationTool["http"]>, args: Record<string, unknown>) {
  const tool: OperationTool = {
    name: "orders", slug: "orders", description: "Orders", deprecated: false, policy: "auto",
    inputSchema: { type: "object", properties: {} },
    http: { method: "GET", path: "/orders", pathParams: [], queryParams: [], bodyParams: [], constants: [], ...http },
  };
  const built = buildOperationRequest(tool, { baseUrl: "https://api.example.com", tools: [tool] } as never, args);
  if (!built.ok) throw new Error(built.text);
  return built.request;
}

const brackets = { style: "deepObject", explode: true };

describe("deepObject on the wire", { skip: !existsSync(table) }, () => {
  const cases = existsSync(table) ? (JSON.parse(readFileSync(table, "utf8")) as BracketCase[]) : [];
  for (const { name, value, pairs } of cases) {
    it(`writes ${JSON.stringify(value)} as the SDKs do, in a query and in a form`, () => {
      assert.deepEqual(bracketPairs(name, value), pairs);
      const query = sent({ queryParams: [{ name: "q", wireName: name, ...brackets }] }, { q: value });
      assert.deepEqual([...query.url.searchParams], pairs);

      const form = sent(
        {
          method: "POST",
          requestBody: { contentType: "application/x-www-form-urlencoded", encoding: { [name]: brackets } },
        },
        { body: { [name]: value } },
      );
      assert.deepEqual([...new URLSearchParams(String(form.body))], pairs);
    });
  }
});
