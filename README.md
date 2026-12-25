# @octri/mcp

**An MCP server that turns your API documentation into tools an AI assistant can
call.** Claude, Cursor, VS Code Copilot, and any other MCP client can search your
endpoints, open a guide, pull a ready-to-use SDK snippet in any supported
language, and check the changelog for breaking changes, all from the same
OpenAPI spec your docs are built from.

Octri turns an OpenAPI spec into a documentation site, client SDKs for twelve
languages, an MCP server your AI assistant can call, and monitoring for the
API behind them. This package is the MCP server. See
[octri.dev/mcp](https://octri.dev/mcp).

Node 20 or newer. Runs over stdio for a local client, or Streamable HTTP when
you host it.

Operation bodies use documented media type. For multipart or binary values,
pass files only as bounded inline descriptor:
`{ "filename": "report.csv", "content": "base64...", "contentType": "text/csv" }`.
Paths and URLs are intentionally unsupported.

Explicit URL-encoded `deepObject` fields with `explode: true` use bracketed
wire keys, including nested objects and arrays. This covers APIs such as Stripe
that mark fields like `invoice_settings` and `tax_id_data` as `deepObject`.

## Install

```bash
npx -y @octri/mcp
```

Most clients are configured with that command, so a global install is optional.
The Installation section below has the exact config block for each one.

Or install it in one click. VS Code asks for your project ID; Cursor writes
`YOUR_PROJECT_ID` into its `mcp.json` for you to replace.

[![Add to Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/install-mcp?name=octri-api-docs&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkBvY3RyaS9tY3AiXSwiZW52Ijp7Ik9DVFJJX1BST0pFQ1RfSUQiOiJZT1VSX1BST0pFQ1RfSUQifX0%3D)
[![Install in VS Code](https://img.shields.io/badge/VS_Code-Install_Server-0098FF?style=flat-square&logo=visualstudiocode&logoColor=white)](https://vscode.dev/redirect/mcp/install?name=octri-api-docs&inputs=%5B%7B%22type%22%3A%22promptString%22%2C%22id%22%3A%22octri_project_id%22%2C%22description%22%3A%22Octri%20project%20ID%22%7D%5D&config=%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40octri%2Fmcp%22%5D%2C%22env%22%3A%7B%22OCTRI_PROJECT_ID%22%3A%22%24%7Binput%3Aoctri_project_id%7D%22%7D%7D)

Listed in the official MCP Registry as `dev.octri/mcp`.

## Tools

| Tool | Description |
|------|-------------|
| `search_docs` | Search the API documentation for an endpoint or concept |
| `get_endpoint` | Get full documentation for a specific API endpoint |
| `list_endpoints` | List all available API endpoints, optionally filtered by section |
| `get_changelog` | Get recent API changes and breaking changes |
| `list_sdks` | List the available SDK client libraries (languages, versions, download links) |
| `get_guide` | Get the full content of a written guide by its slug |
| `get_sdk_methods` | Get ready-to-use SDK code snippets for each endpoint in every supported language |

---

## Installation

### Claude Desktop

One click: download `octri-mcp-<version>.mcpb` from the
[latest release](https://github.com/octridev/octri-mcp/releases/latest) and open
it. Claude Desktop installs the server and asks for the project ID and the
API's credentials, keeping secrets in the system keychain. No Node install, no
config file.

Or by hand: add to `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or `%APPDATA%\Claude\claude_desktop_config.json` (Windows):

```json
{
  "mcpServers": {
    "my-api-docs": {
      "command": "npx",
      "args": ["@octri/mcp", "--project-id", "YOUR_PROJECT_ID"]
    }
  }
}
```

### Cursor

Add to `.cursor/mcp.json` in your project root (or `~/.cursor/mcp.json` globally):

```json
{
  "mcpServers": {
    "my-api-docs": {
      "command": "npx",
      "args": ["@octri/mcp"],
      "env": {
        "OCTRI_PROJECT_ID": "YOUR_PROJECT_ID"
      }
    }
  }
}
```

### VS Code (Copilot / MCP extension)

Add to `.vscode/mcp.json`:

```json
{
  "servers": {
    "my-api-docs": {
      "type": "stdio",
      "command": "npx",
      "args": ["@octri/mcp", "--project-id", "YOUR_PROJECT_ID"]
    }
  }
}
```

---

## Environment variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `OCTRI_PROJECT_ID` | Yes* | None | The project to connect to. Can also be set via `--project-id` CLI flag. |
| `OCTRI_GROUP` | No | None | Serve only one tool group the project owner published (for example `billing`). Can also be set via `--group`. A group the project does not have serves no tools. |
| `OCTRI_SKIP_PROMPTS` | No | None | Prompts to leave out, by name, comma-separated. Can also be set via `--skip-prompts`. The project's Claude Code plugin sets it for the prompts it already ships as slash commands, so each shows once. |
| `OCTRI_API_URL` | No | `https://api.octri.dev/api/v1` | Override the API base URL for local development or an authorized private test endpoint. Hosted Octri self-hosting is not available. |
| `MCP_TRANSPORT` | No | `stdio` | `http` for remote hosting (Streamable HTTP), or `sse` for the legacy transport. |
| `PORT` | No | `3000` | HTTP port for the `http` and `sse` transports. |
| `MCP_HOST` | No | `127.0.0.1` | Interface to bind. Widening it requires `MCP_AUTH_TOKEN`. |
| `MCP_ALLOWED_ORIGINS` | No | None | Comma-separated browser origins allowed to reach an HTTP transport. |
| `MCP_AUTH_TOKEN` | When `MCP_HOST` is not loopback | None | Bearer token every HTTP request must send as `Authorization: Bearer <token>`. |

\* Required unless every tool call passes `projectId` explicitly.

### Credentials for the API being called

Operation tools call your real API, and these supply its credentials:

| Variable | Description |
|----------|-------------|
| `OCTRI_API_BASE_URL` | Target API base for operation calls (falls back to the studio's Base URL). |
| `OCTRI_SERVER_<NAME>` | For an API with one host per customer (Zendesk's `https://{subdomain}.zendesk.com`): your value for that server variable, e.g. `OCTRI_SERVER_SUBDOMAIN=acme`. One DNS label, or one of the spec's listed values. `OCTRI_API_BASE_URL` wins when both are set. On the hosted server, send it as the `x-octri-server-<name>` header. |
| `OCTRI_API_TOKEN` | Bearer / OAuth2 token. |
| `OCTRI_API_KEY` (+ `OCTRI_API_KEY_HEADER`) | API-key value, and the header it goes in (default `X-API-Key`). |
| `OCTRI_API_USERNAME` / `OCTRI_API_PASSWORD` | Basic-auth credentials. |

All of these are sent as **HTTP headers**. An API that takes its credentials in
the request *body* instead (Plaid's `client_id` and `secret`, for example) is
not served by them: those are ordinary body fields, so they appear as tool
arguments and the agent passes them like any other field. Setting
`OCTRI_API_KEY` for such an API adds a header it ignores.

### Permissions

The project owner sets every operation tool to run on its own, ask first, or
off, and publishes that from the MCP page. Reads run on their own by default and
everything else asks first. An "ask first" call is shown to the user through MCP
elicitation (Claude Code 2.1.76+, VS Code) with its method, URL and body, and is
sent only on approval. A client that cannot ask is refused the call instead.
On protocol revision 2026-07-28 the server cannot send the client a request, so
the call's first answer is `input_required` with the prompt, and the client
sends the call again with the user's answer. The call is checked before
anything is sent, so the second request is the one that sends it. A code mode
script cannot wait for that answer, so on that revision a call in a script
that would ask first is refused, as for a client that cannot ask.

These narrow what the owner allowed. Only `ALLOW` widens anything, and nothing
brings back a tool the owner turned off:

| Variable | Flag | Effect |
|----------|------|--------|
| `OCTRI_READ_ONLY=1` | `--read-only` | List and run only tools that read. On the hosted server, add `?read_only=1` to the URL. |
| `OCTRI_DENY_TOOLS=a,b` | `--deny-tools a,b` | Never list or run these tools. Matches a tool's name, its endpoint slug, or the name it had before the project owner renamed it. |
| `OCTRI_ALLOW_TOOLS=a,b` | `--allow-tools a,b` | Run these "ask first" tools without asking (`*` for all). Matches a tool's current name or its endpoint slug; after a rename, an old name asks again. |
| `OCTRI_ALLOW_WRITES=1` | `--allow-writes` | Same as `OCTRI_ALLOW_TOOLS=*`. |
| `OCTRI_DRY_RUN=1` | `--dry-run` | Build each call and return it to the agent unsent. |
| `OCTRI_PRACTICE=1` | `--practice` | Practice mode: answer every call with fake data built from the API's documentation, keeping records the agent creates for the session. A 2026-07-28 client has no session, so each of its requests starts from the documented examples again. Nothing is sent and no credential is needed. The project's owner must turn practice mode on. |

### Tool groups

A project owner can split the tools into groups, each served as its own MCP
server, so a team connects only the tools a job needs. Pass `--group <slug>` (or
set `OCTRI_GROUP`) to serve one. Inside a group every tool keeps the owner's
permissions and the limits above: a group only takes tools away. Each group can
also be reached hosted, at `https://api.octri.dev/api/v1/public/mcp/<project id>/g/<group>/mcp`.

### Usage reporting

Each tool call reports its tool name, outcome, duration, tool group (when one is
served) and the client's name to
Octri, so the project owner can see which tools agents use. Arguments and
responses are never sent. Set `OCTRI_TELEMETRY=0` or pass `--no-telemetry` to
turn it off.

---

## Remote hosting

Use **Streamable HTTP** (`MCP_TRANSPORT=http`), the transport the MCP spec has
defined for remote servers since revision 2025-03-26 and the one a current
client tries first:

```bash
docker build -t octri-mcp .

docker run -p 3000:3000 \
  -e MCP_AUTH_TOKEN=<a long random token> \
  -e OCTRI_PROJECT_ID=YOUR_PROJECT_ID \
  octri-mcp
```

The image binds all interfaces, so it refuses to start without
`MCP_AUTH_TOKEN`; clients send it as `Authorization: Bearer <token>`. It runs as
a non-root user, and `GET /health` answers a container or load balancer probe
without the token.

It serves a single endpoint, `/mcp`. A client's first request opens a session
and gets its id back in the `mcp-session-id` header; every later request
carries it and reaches the same server. That is what lets a tool that asks
first work: the approval prompt goes out in the middle of a call and the
answer comes back on another request. Sessions idle for 30 minutes are closed.
Behind more than one replica, route by `mcp-session-id` (sticky sessions).
Point a remote MCP client at `http://your-host:3000/mcp`.

A client on protocol revision 2026-07-28 opens no session: each request is
answered by a server built for it, so any replica can take it. When the project
owner caps writes per session, this host counts that client's writes across its
requests and starts over after 30 minutes without one. The Cloudflare Worker
and Octri's hosted server keep such a project's clients on 2025 sessions,
which they fall back to on their own.

### Legacy HTTP+SSE transport

`MCP_TRANSPORT=sse` serves the older 2024-11-05 design, kept so existing
deployments keep working. It exposes `GET /sse` to open a connection and
`POST /messages?sessionId=<id>` to relay client messages. Prefer `http` for
anything new.

### Binding and origins

Both HTTP transports bind `127.0.0.1` by default and refuse any request whose
`Origin` is not listed in `MCP_ALLOWED_ORIGINS`, or whose `Host` is not
loopback. This server holds your API credentials, and any page the browser
visits can reach a loopback port.

Widening `MCP_HOST` puts those credentials on the network, so the server then
refuses to start without `MCP_AUTH_TOKEN`, and every request must send
`Authorization: Bearer <token>`. Configure the same header in your MCP client,
and list browser origins explicitly.

---

## Check your setup

```bash
npx -y @octri/mcp doctor --project-id YOUR_PROJECT_ID
```

Confirms the project and its tools load, the base URL and credentials are set,
and makes one real read call, then says what to fix if anything fails.
`--no-call` skips the call. Exits non-zero on a failure.

---

## Keep the credential out of the config

```bash
npx -y @octri/mcp login --project-id YOUR_PROJECT_ID
```

Asks for the API credential the project's scheme needs and saves it in your
system keychain (macOS Keychain, Windows Credential Manager, or the Secret
Service on Linux). Your MCP client's config then needs no `OCTRI_API_*`
variable. A variable set in the config still wins. `logout` removes it.

The keychain store, `@napi-rs/keyring`, is an optional dependency. Where it
cannot install or the system has no secret store, `login` says so and env
variables work as before.

---

## Local development

```bash
# Build
pnpm build

# Run in stdio mode
OCTRI_PROJECT_ID=my-project node dist/index.js

# Run in Streamable HTTP mode (POST /mcp)
MCP_TRANSPORT=http OCTRI_PROJECT_ID=my-project node dist/index.js

# Run in the legacy SSE mode
MCP_TRANSPORT=sse OCTRI_PROJECT_ID=my-project node dist/index.js
```

### As a library

The `octri-mcp` command is one host for the server core. `createServer` takes
the tool source and everything else a host decides:

```ts
import { createServer, startStdio, processEnv, loadUserPermissions } from "@octri/mcp";

const env = processEnv("ACME"); // reads ACME_API_TOKEN, ACME_ALLOW_TOOLS, ...
await startStdio(() =>
  createServer({
    // "live" fetches tools from the Octri API; "static" serves a fixed manifest.
    source: { kind: "static", manifest },
    branding: { name: "acme-mcp", version: "2.4.0" },
    env,
    permissions: loadUserPermissions(process.argv.slice(2), env),
  }),
);
```

A static source serves Octri's documentation tools, and reports usage, only
when it is given an Octri project (`octri: { apiUrl, projectId }`).

`createServer` returns a `Server` from `@modelcontextprotocol/server` (MCP SDK
v2). To serve revision 2026-07-28 over HTTP yourself, pass a factory to the
SDK's `createMcpHandler`; give every server one `writeCounter` (such as
`new IdleWriteCounter(30 * 60_000)`) so a cap on writes per session still holds
across requests.

---

## Publishing

```bash
pnpm build
pnpm pack:mcpb
npm publish --access public
gh release upload v<version> octri-mcp-<version>.mcpb --repo octridev/octri-mcp
mcp-publisher publish
```

Requires an npm account with access to the `@octri` scope. `pack:mcpb` writes
the MCP Bundle and points `server.json` at it on the GitHub release, so upload
that exact file before `mcp-publisher publish`.

---

## The rest of Octri

| Product | What it does |
|---|---|
| [API Studio](https://octri.dev/api-studio) | Your OpenAPI spec becomes a hosted documentation site with a live request playground, editable page by page. |
| [SDK Studio](https://octri.dev/sdk-studio) | The same spec becomes client libraries for twelve languages, versioned and released together. |
| [MCP](https://octri.dev/mcp) | Your endpoints and docs become tools an AI assistant can call, generated from the same spec. |
| [Monitoring](https://octri.dev/monitoring) | Errors, traces, uptime and releases for the API, joined to the SDK calls that reached it. |

### Monitoring runtimes

[Node](https://github.com/octridev/octri-node) ·
[Python](https://github.com/octridev/octri-python) ·
[Go](https://github.com/octridev/octri-go) ·
[Ruby](https://github.com/octridev/octri-ruby) ·
[Rust](https://github.com/octridev/octri-rust) ·
[PHP](https://github.com/octridev/octri-php) ·
[Java](https://github.com/octridev/octri-java) ·
[Kotlin](https://github.com/octridev/octri-kotlin) ·
[Swift](https://github.com/octridev/octri-swift) ·
[Dart](https://github.com/octridev/octri-dart) ·
[C#](https://github.com/octridev/octri-csharp) ·
[Elixir](https://github.com/octridev/octri-elixir)

[Documentation](https://octri.dev/developers) ·
[Pricing](https://octri.dev/pricing) ·
[Changelog](https://github.com/octridev/octri-mcp/blob/main/CHANGELOG.md)

MIT licensed.
