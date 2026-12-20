import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { narrowToGroup } from "./core.js";

import type { ToolManifest } from "./core.js";

// The project's skill (T23) is listed as resources with `_skill…` slugs, and it
// covers the whole API, so every tool group's server keeps it, while the
// owner's own resources stay with the groups they were published in.

describe("skill resources on a tool group's server", () => {
  const resource = (slug: string, uri: string) => ({ slug, uri, name: slug, mimeType: "text/markdown" });
  const manifest: ToolManifest = {
    baseUrl: "https://api.test",
    auth: "none",
    tools: [],
    resources: [
      resource("spec", "docs://openapi.json"),
      resource("_skill", "skill://acme-api/SKILL.md"),
      resource("_skill~quickstart", "skill://acme-api/guides/quickstart.md"),
    ],
    groups: [
      { slug: "billing", name: "Billing", docs: true, tools: [], resources: ["spec"] },
      { slug: "reads", name: "Reads", docs: true, tools: [] },
    ],
  };

  it("keeps the skill in every group, and the owner's resources only where published", () => {
    assert.deepEqual(narrowToGroup(manifest, "billing").resources?.map((r) => r.slug), ["spec", "_skill", "_skill~quickstart"]);
    assert.deepEqual(narrowToGroup(manifest, "reads").resources?.map((r) => r.slug), ["_skill", "_skill~quickstart"]);
  });

  it("lists each skill file once, however often the manifest is narrowed", () => {
    const once = narrowToGroup(manifest, "billing");
    assert.deepEqual(narrowToGroup(once, "billing"), once);
  });
});
