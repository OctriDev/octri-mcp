// ─── A local MCP Apps host, for testing result views ─────────────────────────
//
// Chat apps cannot be driven from a test, so this plays the host's side of the
// extension the way its reference host does (ext-apps examples/basic-host):
//
// - the host page runs the extension's own AppBridge (@modelcontextprotocol/
//   ext-apps), which does the `ui/initialize` handshake and sends the tool's
//   input and result;
// - the view runs inside a sandbox proxy on a second origin, which writes the
//   page into an inner iframe and passes messages both ways, as the extension's
//   "Sandbox proxy" section requires;
// - the proxy is served with the Content-Security-Policy the extension builds
//   from the resource's `_meta.ui.csp` ("CSP Construction from Metadata"), as
//   an HTTP header. The page's own policy applies on top.
//
// Not shipped: package.json `files` leaves out `*.test.*`, and `node --test`
// runs only `*.test.js`.

import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";

import { build } from "esbuild";
import { chromium, type Browser, type Frame, type Page } from "playwright-core";

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);

/** The reference host's style variables (ext-apps examples/basic-host/src/host-styles.ts), the colours and fonts. */
export const REFERENCE_HOST_STYLES: Record<string, string> = {
  "--color-background-primary": "light-dark(#ffffff, #1a1a1a)",
  "--color-background-secondary": "light-dark(#f5f5f5, #2d2d2d)",
  "--color-text-primary": "light-dark(#1f2937, #f3f4f6)",
  "--color-text-secondary": "light-dark(#6b7280, #9ca3af)",
  "--color-text-danger": "light-dark(#b91c1c, #f87171)",
  "--color-text-success": "light-dark(#15803d, #4ade80)",
  "--color-border-primary": "light-dark(#e5e7eb, #404040)",
  "--color-border-secondary": "light-dark(#d1d5db, #525252)",
  "--color-ring-primary": "light-dark(#3b82f6, #60a5fa)",
  "--font-sans": "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
  "--font-mono": "ui-monospace, 'SF Mono', Monaco, 'Cascadia Code', monospace",
  "--font-text-sm-size": "0.875rem",
  "--font-text-md-size": "1rem",
};

export interface ResourceCsp {
  connectDomains?: string[];
  resourceDomains?: string[];
  frameDomains?: string[];
  baseUriDomains?: string[];
}

/** The policy the extension's host builds from a resource's `_meta.ui.csp`, word for word. */
export function hostPolicy(csp: ResourceCsp | undefined): string {
  const resources = (csp?.resourceDomains ?? []).join(" ");
  return [
    "default-src 'none'",
    `script-src 'self' 'unsafe-inline' ${resources}`.trim(),
    `style-src 'self' 'unsafe-inline' ${resources}`.trim(),
    `connect-src 'self' ${(csp?.connectDomains ?? []).join(" ")}`.trim(),
    `img-src 'self' data: ${resources}`.trim(),
    `font-src 'self' ${resources}`.trim(),
    `media-src 'self' data: ${resources}`.trim(),
    `frame-src ${(csp?.frameDomains ?? []).join(" ") || "'none'"}`,
    "object-src 'none'",
    `base-uri ${(csp?.baseUriDomains ?? []).join(" ") || "'self'"}`,
  ].join("; ");
}

// The reference host's sandbox proxy (examples/basic-host/src/sandbox.ts), less its TypeScript.
const SANDBOX_PAGE = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Sandbox</title>
<style>html,body{margin:0;height:100%;}iframe{width:100%;height:100%;border:0;display:block;}</style></head><body>
<script>
var EXPECTED_HOST_ORIGIN = new URL(document.referrer).origin;
var OWN_ORIGIN = location.origin;
var inner = document.createElement("iframe");
inner.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms");
inner.title = "Tool result";
document.body.appendChild(inner);
window.addEventListener("message", function (event) {
  if (event.source === window.parent) {
    if (event.origin !== EXPECTED_HOST_ORIGIN) return;
    if (event.data && event.data.method === "ui/notifications/sandbox-resource-ready") {
      var html = event.data.params.html;
      var doc = inner.contentDocument;
      doc.open(); doc.write(html); doc.close();
    } else if (inner.contentWindow) {
      inner.contentWindow.postMessage(event.data, "*");
    }
  } else if (event.source === inner.contentWindow) {
    if (event.origin !== OWN_ORIGIN) return;
    window.parent.postMessage(event.data, EXPECTED_HOST_ORIGIN);
  }
});
window.parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/sandbox-proxy-ready", params: {} }, EXPECTED_HOST_ORIGIN);
</script></body></html>`;

const HOST_PAGE = (sandboxOrigin: string, theme: "light" | "dark") => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Host</title>
<style>
:root { color-scheme: ${theme}; }
body { margin: 0; padding: 16px; font-family: system-ui, sans-serif; background: ${theme === "dark" ? "#1a1a1a" : "#ffffff"}; }
#frame { width: 100%; border: 0; display: block; height: 80px; }
</style>
<script src="/bridge.js"></script></head><body>
<iframe id="frame" title="Tool result view"></iframe>
<script>
window.sizes = [];
window.messages = [];
window.renderView = function (options) {
  var iframe = document.getElementById("frame");
  iframe.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms");
  var ready = new Promise(function (resolve) {
    window.addEventListener("message", function listener(event) {
      if (event.source === iframe.contentWindow && event.data && event.data.method === "ui/notifications/sandbox-proxy-ready") {
        window.removeEventListener("message", listener);
        resolve();
      }
    });
  });
  var url = new URL("${sandboxOrigin}/sandbox.html");
  if (options.csp) url.searchParams.set("csp", JSON.stringify(options.csp));
  iframe.src = url.href;
  return ready.then(function () {
    var bridge = new OctriHost.AppBridge(null, { name: "octri-test-host", version: "1.0.0" }, { openLinks: {}, logging: {} }, {
      hostContext: Object.assign({ theme: options.theme, platform: "web", displayMode: "inline", availableDisplayModes: ["inline"],
        containerDimensions: { maxHeight: 6000 }, locale: "en-US" },
        options.hostStyles ? { styles: { variables: options.hostStyles } } : {})
    });
    bridge.onsizechange = function (size) {
      window.sizes.push(size);
      if (size.height) iframe.style.height = size.height + "px";
    };
    var initialized = new Promise(function (resolve) { bridge.oninitialized = function () { resolve(); }; });
    window.bridge = bridge;
    return bridge.connect(new OctriHost.PostMessageTransport(iframe.contentWindow, iframe.contentWindow))
      .then(function () { return bridge.sendSandboxResourceReady({ html: options.html, csp: options.csp }); })
      .then(function () { return initialized; })
      .then(function () {
        bridge.sendToolInput({ arguments: options.input });
        if (options.result) bridge.sendToolResult(options.result);
      });
  });
};
</script></body></html>`;

export interface RenderOptions {
  html: string;
  csp?: ResourceCsp;
  input: Record<string, unknown>;
  /** The CallToolResult; absent leaves the view waiting (an approval card before the answer). */
  result?: Record<string, unknown>;
  theme: "light" | "dark";
  /** The host's style variables, or none (the view's own defaults). */
  hostStyles?: Record<string, string>;
  width?: number;
}

export interface RenderedView {
  page: Page;
  /** The view's own frame, inside the sandbox proxy. */
  view: Frame;
  /** Policy violations the browser reported while it ran. */
  violations: string[];
  /** Requests beyond the host page, its bridge and the sandbox proxy: anything the view loaded. */
  requests: string[];
  close(): Promise<void>;
}

export interface ViewHost {
  render(options: RenderOptions): Promise<RenderedView>;
  /** Runs axe-core in the view's frame; returns the violations (rule id: nodes). */
  axe(view: Frame): Promise<AxeViolation[]>;
  close(): Promise<void>;
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address !== null ? address.port : 0);
    });
  });
}

async function bridgeBundle(): Promise<string> {
  const out = await build({
    stdin: {
      contents: 'export { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";',
      resolveDir: packageRoot,
      loader: "js",
    },
    bundle: true,
    format: "iife",
    globalName: "OctriHost",
    platform: "browser",
    target: "chrome120",
    write: false,
    logLevel: "silent",
  });
  return out.outputFiles[0]?.text ?? "";
}

/** Starts the host and sandbox servers and a headless Chromium. */
export async function startViewHost(): Promise<ViewHost> {
  const bundle = await bridgeBundle();
  const axeSource = await readFile(require.resolve("axe-core/axe.min.js"), "utf8");
  let sandboxOrigin = "";
  const themes = new Map<string, "light" | "dark">();
  const host = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/bridge.js") {
      res.writeHead(200, { "content-type": "text/javascript" }).end(bundle);
    } else if (url.pathname === "/host.html") {
      res.writeHead(200, { "content-type": "text/html" }).end(HOST_PAGE(sandboxOrigin, themes.get(url.searchParams.get("t") ?? "") ?? "light"));
    } else res.writeHead(404).end();
  });
  const sandbox = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/sandbox.html") {
      res.writeHead(404).end();
      return;
    }
    let csp: ResourceCsp | undefined;
    const raw = url.searchParams.get("csp");
    if (raw !== null) csp = JSON.parse(raw) as ResourceCsp;
    res
      .writeHead(200, { "content-type": "text/html", "content-security-policy": hostPolicy(csp), "cache-control": "no-store" })
      .end(SANDBOX_PAGE);
  });
  const hostPort = await listen(host);
  const sandboxPort = await listen(sandbox);
  // Different origins, as the extension requires: localhost for the host, 127.0.0.1 for the sandbox.
  sandboxOrigin = `http://127.0.0.1:${sandboxPort}`;
  const browser: Browser = await chromium.launch({ headless: true });
  let renders = 0;

  return {
    async render(options) {
      const context = await browser.newContext({ viewport: { width: options.width ?? 760, height: 900 }, colorScheme: options.theme });
      const page = await context.newPage();
      const violations: string[] = [];
      page.on("console", (message) => {
        if (/Content Security Policy|Refused to/i.test(message.text())) violations.push(message.text());
      });
      const own = new Set([`http://localhost:${hostPort}/bridge.js`]);
      const requests: string[] = [];
      page.on("request", (request) => {
        const url = request.url();
        if (own.has(url) || url.startsWith(`http://localhost:${hostPort}/host.html`) || url.startsWith(`${sandboxOrigin}/sandbox.html`)) return;
        requests.push(url);
      });
      const key = String(++renders);
      themes.set(key, options.theme);
      await page.goto(`http://localhost:${hostPort}/host.html?t=${key}`);
      const args = {
        html: options.html,
        csp: options.csp,
        input: options.input,
        result: options.result,
        theme: options.theme,
        hostStyles: options.hostStyles,
      };
      await page.evaluate(`window.renderView(${JSON.stringify(args)})`);
      const view = await waitForView(page, options.result === undefined ? "waiting" : "result");
      await settled(page);
      return { page, view, violations, requests, close: () => context.close() };
    },
    async axe(view) {
      await view.evaluate(axeSource);
      const raw: unknown = await view.evaluate(`(async () => {
        const result = await axe.run(document, {
          resultTypes: ["violations"],
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] },
        });
        return JSON.stringify(result.violations.map((v) => ({
          id: v.id,
          impact: v.impact,
          nodes: v.nodes.map((n) => JSON.stringify(n.target) + " " + (n.failureSummary || "")),
        })));
      })()`);
      return parseViolations(raw);
    },
    async close() {
      await browser.close();
      await new Promise((resolve) => host.close(resolve));
      await new Promise((resolve) => sandbox.close(resolve));
    },
  };
}

/**
 * Once the frame has the height the view last reported: the view tells the
 * host its size after it draws, and the host resizes the frame after that.
 */
export async function settled(page: Page): Promise<void> {
  let last = "";
  let stableSince = Date.now();
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const now = String(await page.evaluate('JSON.stringify([window.sizes.length, document.getElementById("frame").style.height])'));
    if (now !== last) {
      last = now;
      stableSince = Date.now();
    } else if (Date.now() - stableSince > 250 && !now.startsWith("[0,")) return;
    await page.waitForTimeout(50);
  }
}

/** The view's frame once it shows the state asked for. */
async function waitForView(page: Page, state: "waiting" | "result"): Promise<Frame> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      if (frame.parentFrame() === null || frame.parentFrame()?.parentFrame() === null) continue;
      const shown: unknown = await frame
        .evaluate('document.getElementById("app") && document.getElementById("app").getAttribute("data-state")')
        .catch(() => null);
      if (shown === state) return frame;
    }
    await page.waitForTimeout(50);
  }
  throw new Error(`The view never reached "${state}".`);
}

interface AxeViolation {
  id: string;
  impact: string | null;
  nodes: string[];
}

function parseViolations(raw: unknown): AxeViolation[] {
  if (typeof raw !== "string") throw new Error("axe returned no report.");
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error("axe returned no report.");
  return parsed.map((entry: unknown) => {
    if (entry === null || typeof entry !== "object") throw new Error("axe returned a malformed violation.");
    const id = "id" in entry && typeof entry.id === "string" ? entry.id : "unknown";
    const impact = "impact" in entry && typeof entry.impact === "string" ? entry.impact : null;
    const nodes = "nodes" in entry && Array.isArray(entry.nodes) ? entry.nodes.filter((n: unknown): n is string => typeof n === "string") : [];
    return { id, impact, nodes };
  });
}
