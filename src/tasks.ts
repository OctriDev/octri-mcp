// =============================================================================
// Long-running operations as tasks.
//
// Some operations answer "accepted, still working" (a 202, an
// `Operation-Location`) instead of their result. Without help an agent would
// have to poll a status URL it cannot call. Here the server does the polling:
//
//   • A client that declares the tasks extension (`io.modelcontextprotocol/tasks`,
//     2026-07-28, per-request capabilities) gets a task back from tools/call
//     and reads the outcome with `tasks/get`. Schema and wording:
//     https://github.com/modelcontextprotocol/ext-tasks, schema/2026-07-28
//     (commit 0d0a6bd4, 2026-08-24) and specification/2026-07-28/tasks.md.
//   • Any other client gets the API's answer plus a plain instruction: call
//     `check_operation` with the operation id until it says the work is done.
//     Both paths share one record and one poller.
//
// The server polls only when asked (`tasks/get` or `check_operation`), never
// more often than the poll interval, and only the status URL's own origin:
// the same origin as the call, so the caller's credentials go nowhere new. A
// record belongs to whoever started it (see TaskOwner); anyone else is told it
// does not exist. Upstream text reaches the agent only inside the result,
// fenced like any other answer; a task's status message is always the
// server's own words.
// =============================================================================

import type { StandardSchemaV1, Tool } from "@modelcontextprotocol/server";

/** The extension's identifier, in per-request client capabilities and the server's own. */
export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";
/** The tool a client without the extension polls with. */
export const CHECK_OPERATION = "check_operation";
/** The `_meta` key on an operation result that started accepted work: its id and poll interval. */
export const OPERATION_META_KEY = "dev.octri/operation";

/** How long a task lives, from its creation: past it, the server stops checking. */
export const TASK_TTL_MS = 60 * 60_000;
/** How long a finished task's record is kept after its TTL, for a late `tasks/get`. */
export const TASK_KEEP_MS = 10 * 60_000;
/** Poll interval when the API says nothing (`Retry-After`). */
export const DEFAULT_POLL_INTERVAL_MS = 2_000;
export const MIN_POLL_INTERVAL_MS = 1_000;
export const MAX_POLL_INTERVAL_MS = 60_000;
/** Status checks in a row that may fail (no answer, 429, 5xx) before the task ends in an error. */
export const MAX_POLL_FAILURES = 5;
/** Longest a status check may hold the record against a second poller. */
export const POLL_CLAIM_MS = 35_000;

export type TaskStatus = "working" | "input_required" | "completed" | "failed" | "cancelled";

/**
 * Who a task belongs to. A request whose owner differs in any field is told
 * the task does not exist. `session` is set for a 2025 session (one server
 * per session); a 2026-07-28 request has none and is matched on the rest.
 */
export interface TaskOwner {
  /** The host's identity of the caller: sign-in, installation or credential, and project. */
  scope: string;
  session?: string;
}

/** A tool result as a task keeps it: what tools/call would have answered. */
export interface TaskToolResult {
  content: { type: "text"; text: string }[];
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

/** One task as the server keeps it. Never sent as is: see `wireTask`. */
export interface TaskRecord {
  v: 1;
  taskId: string;
  owner: TaskOwner;
  /** The operation tool that started it, for the result's schema and view. */
  tool: string;
  createdAt: string;
  lastUpdatedAt: string;
  ttlMs: number;
  pollIntervalMs: number;
  status: TaskStatus;
  statusMessage: string;
  /** Where to check on the work. Absent for a practice task, which has nothing to check. */
  statusUrl?: string;
  /** The call that started it, for the text of the result. */
  request: { method: string; url: string };
  /** Epoch ms before which no status check is sent. */
  nextPollAt: number;
  failures: number;
  /** A practice task: finishes on its first check with the practice answer. */
  practice?: true;
  /** The final tool result, once completed (a practice task holds it from the start). */
  result?: TaskToolResult;
  /** The JSON-RPC error, once failed. */
  error?: { code: number; message: string };
}

/** Where task records live. A host serving many replicas passes a shared one. */
export interface TaskStore {
  /** Stores the record; resolves once a `get` would find it. */
  put(record: TaskRecord): Promise<void>;
  get(taskId: string): Promise<TaskRecord | undefined>;
  /** True for the one poller that may check now; the claim lapses after `ms`. */
  claim(taskId: string, ms: number): Promise<boolean>;
  release(taskId: string): Promise<void>;
}

/** How long a store keeps a record: its TTL from creation, then a while to read the outcome. */
export function recordLifetimeMs(record: Pick<TaskRecord, "createdAt" | "ttlMs">, now: number = Date.now()): number {
  return Math.max(1, Date.parse(record.createdAt) + record.ttlMs + TASK_KEEP_MS - now);
}

/** An in-process store, for a self-hosted server: bounded, expired records dropped as it goes. */
export function memoryTaskStore(max = 1_000): TaskStore {
  const records = new Map<string, { record: TaskRecord; until: number }>();
  const claims = new Map<string, number>();
  const sweep = (now: number) => {
    for (const [id, entry] of records) if (entry.until <= now) records.delete(id);
    while (records.size > max) {
      const oldest = records.keys().next();
      if (oldest.done === true) break;
      records.delete(oldest.value);
    }
  };
  return {
    put(record) {
      const now = Date.now();
      records.delete(record.taskId);
      records.set(record.taskId, { record: structuredClone(record), until: now + recordLifetimeMs(record, now) });
      sweep(now);
      return Promise.resolve();
    },
    get(taskId) {
      const entry = records.get(taskId);
      if (entry === undefined || entry.until <= Date.now()) return Promise.resolve(undefined);
      return Promise.resolve(structuredClone(entry.record));
    },
    claim(taskId, ms) {
      const now = Date.now();
      const held = claims.get(taskId);
      if (held !== undefined && held > now) return Promise.resolve(false);
      claims.set(taskId, now + ms);
      return Promise.resolve(true);
    },
    release(taskId) {
      claims.delete(taskId);
      return Promise.resolve();
    },
  };
}

let processStore: TaskStore | undefined;
/** The store a server uses when its host gives none: one per process, shared by its servers. */
export function processTaskStore(): TaskStore {
  processStore ??= memoryTaskStore();
  return processStore;
}

/** Whether a request's declared capabilities include the tasks extension. */
export function declaresTasks(capabilities: unknown): boolean {
  if (capabilities === null || typeof capabilities !== "object") return false;
  const extensions = (capabilities as { extensions?: unknown }).extensions;
  if (extensions === null || typeof extensions !== "object") return false;
  const declared = (extensions as Record<string, unknown>)[TASKS_EXTENSION];
  return declared !== undefined && declared !== null && typeof declared === "object";
}

/** Whether a record belongs to the owner asking for it. */
export function ownsTask(record: TaskRecord, owner: TaskOwner): boolean {
  return record.owner.scope === owner.scope && (record.owner.session ?? "") === (owner.session ?? "");
}

export function isTerminal(status: TaskStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

// ─── Reading an accepted answer ───────────────────────────────────────────────

/** An answer as the task code reads it. Header names lower-case. */
export interface AcceptedAnswer {
  status: number;
  body: string;
  request: { method: string; url: string };
  statusHeaders?: Record<string, string>;
}

/** Body fields a status URL is sometimes given in, as paths. */
const BODY_STATUS_URL_PATHS: readonly (readonly (string | number)[])[] = [
  ["status_url"],
  ["statusUrl"],
  ["status_uri"],
  ["statusUri"],
  ["monitor_url"],
  ["monitorUrl"],
  ["operation_url"],
  ["operationUrl"],
  ["links", "status"],
  ["links", "status", "href"],
  ["_links", "status", "href"],
  // DigitalOcean: the action that tracks the work.
  ["links", "actions", 0, "href"],
];

function parseJson(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed === "" || (trimmed[0] !== "{" && trimmed[0] !== "[")) return undefined;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
}

function at(value: unknown, path: readonly (string | number)[]): unknown {
  let node = value;
  for (const key of path) {
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<string | number, unknown>)[key];
  }
  return node;
}

/** `raw` resolved against the call's URL, when it stays on the call's origin; undefined otherwise. */
export function sameOriginUrl(raw: string, base: string): URL | undefined {
  let url: URL;
  let from: URL;
  try {
    from = new URL(base);
    url = new URL(raw, from);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (url.username !== "" || url.password !== "") return undefined;
  return url.origin === from.origin ? url : undefined;
}

/** A `Retry-After` value in ms (seconds or an HTTP date), clamped to the poll bounds; undefined when absent or unreadable. */
export function retryAfterMs(raw: string | undefined, now: number = Date.now()): number | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const value = raw.trim();
  let ms: number;
  if (/^\d+$/.test(value)) ms = Number(value) * 1_000;
  else {
    const when = Date.parse(value);
    if (Number.isNaN(when)) return undefined;
    ms = when - now;
  }
  return Math.min(MAX_POLL_INTERVAL_MS, Math.max(MIN_POLL_INTERVAL_MS, ms));
}

/**
 * Whether an answer is accepted work the server can check on, and where:
 *   • a 202, or a 2xx with an `Operation-Location` / `Azure-AsyncOperation`;
 *   • its status URL from those headers, a `Location` on the 202, or a status
 *     link in the body; for a GET with none, the same request again (as
 *     GitHub's statistics endpoints ask: "retry the request").
 * `cross-origin` when the only status URL is on another host: the caller's
 * credentials are never sent there, so the server cannot check for it.
 * Undefined when the answer is not accepted work, or gives no way to check.
 */
export function acceptedWork(
  answer: AcceptedAnswer,
): { statusUrl: URL; pollIntervalMs: number } | { crossOrigin: string } | undefined {
  const headers = answer.statusHeaders ?? {};
  const operationLocation = headers["operation-location"] ?? headers["azure-asyncoperation"];
  const accepted = answer.status === 202 || (answer.status >= 200 && answer.status < 300 && operationLocation !== undefined);
  if (!accepted) return undefined;
  const pollIntervalMs = retryAfterMs(headers["retry-after"]) ?? DEFAULT_POLL_INTERVAL_MS;
  const candidates: string[] = [];
  if (operationLocation !== undefined) candidates.push(operationLocation);
  if (answer.status === 202 && headers["location"] !== undefined) candidates.push(headers["location"]);
  const body = parseJson(answer.body);
  for (const path of BODY_STATUS_URL_PATHS) {
    const value = at(body, path);
    if (typeof value === "string" && value.trim() !== "") candidates.push(value.trim());
  }
  for (const candidate of candidates) {
    const url = sameOriginUrl(candidate, answer.request.url);
    if (url !== undefined) return { statusUrl: url, pollIntervalMs };
  }
  if (candidates.length > 0) return { crossOrigin: candidates[0]! };
  if (answer.request.method.toUpperCase() === "GET") {
    const again = sameOriginUrl(answer.request.url, answer.request.url);
    if (again !== undefined) return { statusUrl: again, pollIntervalMs };
  }
  return undefined;
}

// ─── Reading a status check ───────────────────────────────────────────────────

const WORKING = new Set([
  "accepted", "queued", "pending", "running", "inprogress", "processing", "started", "notstarted", "waiting",
  "scheduled", "submitted", "new", "creating", "provisioning", "updating", "deleting", "validating",
  "initializing", "building", "working",
]);
const FAILED = new Set(["failed", "failure", "error", "errored", "timedout", "rejected", "aborted"]);
const CANCELLED = new Set(["canceled", "cancelled"]);

/** Where a status document keeps its state word. */
const STATE_PATHS: readonly (readonly string[])[] = [
  ["status"],
  ["state"],
  ["phase"],
  ...["operation", "job", "action", "task", "data"].flatMap((parent) => [[parent, "status"], [parent, "state"]]),
];
/** Body fields that point at the finished resource. */
const RESULT_URL_PATHS: readonly (readonly string[])[] = [["resourceLocation"], ["result_url"], ["resultUrl"]];

/** The state word of a status document, normalized, or undefined when it has none. */
export function stateWord(body: unknown): string | undefined {
  for (const path of STATE_PATHS) {
    const value = at(body, path);
    if (typeof value === "string" && value.trim() !== "") return value.toLowerCase().replace(/[^a-z]/g, "");
  }
  return undefined;
}

/** What one status check said. */
export type CheckReading =
  /** Still going. */
  | { kind: "working"; pollIntervalMs?: number }
  /** Done: this answer is the result, or the result is at `resultUrl`. */
  | { kind: "done"; ok: boolean; resultUrl?: URL; cancelled?: true }
  /** No usable answer (429, 5xx): try again later, up to MAX_POLL_FAILURES. */
  | { kind: "retry"; pollIntervalMs?: number }
  /** The status URL itself is wrong or gone (4xx): the task ends with this answer as an error. */
  | { kind: "gone" };

/** Reads one answer from a status URL. `statusUrl` resolves relative links and fixes the origin. */
export function readCheck(
  answer: { status: number; body: string; statusHeaders?: Record<string, string> },
  statusUrl: string,
): CheckReading {
  const headers = answer.statusHeaders ?? {};
  const interval = retryAfterMs(headers["retry-after"]);
  const withInterval = <T extends object>(reading: T): T & { pollIntervalMs?: number } =>
    interval !== undefined ? { ...reading, pollIntervalMs: interval } : reading;
  if (answer.status === 202) return withInterval({ kind: "working" as const });
  if (answer.status >= 300 && answer.status < 400) {
    const target = headers["location"] !== undefined ? sameOriginUrl(headers["location"], statusUrl) : undefined;
    return target !== undefined ? { kind: "done", ok: true, resultUrl: target } : { kind: "gone" };
  }
  if (answer.status === 429 || answer.status >= 500) return withInterval({ kind: "retry" as const });
  if (answer.status >= 400) return { kind: "gone" };
  const body = parseJson(answer.body);
  const word = stateWord(body);
  if (word !== undefined && WORKING.has(word)) return withInterval({ kind: "working" as const });
  if (word !== undefined && FAILED.has(word)) return { kind: "done", ok: false };
  if (word !== undefined && CANCELLED.has(word)) return { kind: "done", ok: false, cancelled: true };
  // Succeeded ("succeeded", "completed", "done", ...), or a state word the
  // server does not know (a droplet's "active"): the API
  // answered the status URL with a success, so its answer is the outcome.
  // Either way it may point at the finished resource.
  for (const path of RESULT_URL_PATHS) {
    const value = at(body, path);
    if (typeof value === "string") {
      const target = sameOriginUrl(value, statusUrl);
      if (target !== undefined && target.toString() !== statusUrl) return { kind: "done", ok: true, resultUrl: target };
    }
  }
  return { kind: "done", ok: true };
}

// ─── Request params ───────────────────────────────────────────────────────────

/** A Standard Schema (what the SDK's `setRequestHandler` checks custom params with). */
function paramsSchema<T>(read: (value: Record<string, unknown>) => T | string): StandardSchemaV1<unknown, T> {
  return {
    "~standard": {
      version: 1,
      vendor: "octri",
      validate: (value) => {
        if (value === null || typeof value !== "object" || Array.isArray(value)) return { issues: [{ message: "params must be an object" }] };
        const read_ = read(value as Record<string, unknown>);
        return typeof read_ === "string" ? { issues: [{ message: read_ }] } : { value: read_ };
      },
    },
  };
}

const taskIdOf = (value: Record<string, unknown>): string | undefined =>
  typeof value["taskId"] === "string" && value["taskId"] !== "" ? value["taskId"] : undefined;

/**
 * `tasks/get`, `tasks/cancel` and `tasks/update`: `{ taskId }`. An update's
 * `inputResponses` never reach the params: the SDK lifts that key into the
 * request context on 2026-07-28, as it does for every multi round-trip retry.
 */
export const TASK_ID_PARAMS = paramsSchema((value) => {
  const taskId = taskIdOf(value);
  return taskId === undefined ? "taskId must be a non-empty string" : { taskId };
});

// ─── What the client sees ─────────────────────────────────────────────────────

/** The server's own words for each state: never upstream text (see untrusted.ts). */
export const STATUS_MESSAGES = {
  working: "The API accepted the request and is still working on it. Octri checks its status for you.",
  completed: "The API finished the work. The result is the operation's answer.",
  completedWithError: "The API finished the work, but it did not succeed. The result is the API's answer.",
  cancelledUpstream: "The API reports the work as cancelled. The result is the API's answer.",
  cancelled: "Cancelled by the client. Octri stopped checking; the API may still finish the work.",
  expired: "The work did not finish within the task's time to live, so Octri stopped checking.",
  practice: "Practice: nothing was sent. The answer is the documented example.",
} as const;

/** The protocol fields of a task, as the extension's `Task` shape has them. */
export function wireTask(record: TaskRecord): {
  taskId: string;
  status: TaskStatus;
  statusMessage: string;
  createdAt: string;
  lastUpdatedAt: string;
  ttlMs: number;
  pollIntervalMs: number;
} {
  return {
    taskId: record.taskId,
    status: record.status,
    statusMessage: record.statusMessage,
    createdAt: record.createdAt,
    lastUpdatedAt: record.lastUpdatedAt,
    ttlMs: record.ttlMs,
    pollIntervalMs: record.pollIntervalMs,
  };
}

/**
 * The answer to tools/call that hands over a task (`CreateTaskResult`). The
 * empty `content` only carries it through the SDK's result check; the server
 * takes it off before the answer is sent (see TaskServer in server.ts).
 */
export function createTaskResult(record: TaskRecord): { content: []; isError?: false; resultType: "task" } & ReturnType<typeof wireTask> {
  return { content: [], resultType: "task", ...wireTask(record) };
}

/** The answer to `tasks/get` (`GetTaskResult`): the task, with its result or error once it has one. */
export function getTaskResult(record: TaskRecord): Record<string, unknown> {
  return {
    resultType: "complete",
    ...wireTask(record),
    // The result is the tools/call answer, which on 2026-07-28 says it is complete.
    ...(record.status === "completed" && record.result !== undefined ? { result: { ...record.result, resultType: "complete" } } : {}),
    ...(record.status === "failed" && record.error !== undefined ? { error: record.error } : {}),
  };
}

/** Whether a tools/call result is a task handed over, which goes back untouched. */
export function isCreateTaskResult(result: unknown): boolean {
  return result !== null && typeof result === "object" && (result as { resultType?: unknown }).resultType === "task";
}

const seconds = (ms: number) => Math.max(1, Math.round(ms / 1_000));

/** What a client without the extension is told after an accepted answer. */
export function pollYourselfText(record: TaskRecord): string {
  return (
    `The API accepted this request and is still working on it. Octri checks on it for you: call ${CHECK_OPERATION} ` +
    `with {"operation":"${record.taskId}"} in about ${seconds(record.pollIntervalMs)} s, and again each time it says ` +
    `the work is still running, until it returns the outcome. The operation id stays valid for ` +
    `${Math.round(record.ttlMs / 60_000)} minutes.`
  );
}

/** What `check_operation` says while the work goes on. */
export function stillWorkingText(record: TaskRecord): string {
  return `Still working: operation ${record.taskId} has not finished yet. Call ${CHECK_OPERATION} again in about ${seconds(record.pollIntervalMs)} s.`;
}

/** The text for an accepted answer whose status URL is on another host, so the server cannot check it. */
export function crossOriginText(): string {
  return (
    "The API accepted this request and is still working on it, but it gives a status URL on another host. " +
    "Octri only sends your credentials to the API's own host, so it cannot check that URL for you; the answer above is all there is for now."
  );
}

/** The tool a client without the extension polls with. */
export function checkOperationTool(): Tool {
  return {
    name: CHECK_OPERATION,
    title: "Check a long-running operation",
    description:
      "Checks on work an API operation started but has not finished: some operations answer \"accepted\" and keep working. " +
      "Pass the operation id the call returned. It answers \"still working\" with when to check again, or the operation's final result.",
    inputSchema: {
      type: "object",
      properties: {
        operation: { type: "string", description: "The operation id from the call that was accepted." },
      },
      required: ["operation"],
    },
    annotations: { title: "Check a long-running operation", readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  };
}

/** What `check_operation` returns as data. */
export const CHECK_OPERATION_OUTPUT_SCHEMA: NonNullable<Tool["outputSchema"]> = {
  type: "object",
  properties: {
    operation: { type: "string", description: "The operation id." },
    state: {
      type: "string",
      enum: ["working", "completed", "failed", "cancelled"],
      description: "Where the work stands. On completed, status and body are the operation's final answer.",
    },
    pollIntervalMs: { type: "integer", description: "While working: how long to wait before checking again, in milliseconds." },
    status: { type: "integer", description: "On completed: the HTTP status of the final answer." },
    body: { description: "On completed: the final answer's body, parsed from JSON." },
  },
  required: ["operation", "state"],
};
