import { logLine } from "./log.js";

// ─── API client ────────────────────────────────────────────────────────────────

/** How long to wait on a 429 when the API sent no usable `Retry-After`. */
const DEFAULT_RETRY_SECONDS = 60;

/**
 * What to do about a failed call, by the API's error code first and its status
 * second. Every answer says whether changing the arguments can help: a model
 * told only a status number retries the same call or gives up, and neither
 * helps it or the person waiting.
 */
export function apiErrorAdvice(status: number, code: string | undefined, retryAfterSeconds?: number): string {
  switch (code) {
    case "LOCALE_NOT_SERVED":
      return "These docs are not published in that language. Leave `locale` out to read the source language: list_endpoints names the languages they are published in.";
    case "DOCS_LOCKED":
      return "These docs are protected, and this server can't unlock them. Retrying will fail the same way: tell the person the docs owner has restricted who can read them.";
    case "NO_CURRENT_SPEC":
      return "This project has no published API spec yet, so there is nothing to read here. Retrying will fail the same way: tell the person the project owner needs to publish a spec.";
    case "VALIDATION_ERROR":
    case "BAD_REQUEST":
      return "The Octri API refused the arguments of this call. Leave `projectId` out unless you need another project (it must then be a real project id), give a search `query` of at least 2 characters, and check the rest against the tool's input schema.";
    case "rate_limited":
    case "RATE_LIMITED":
      return rateLimited(retryAfterSeconds);
    default:
      break;
  }
  if (status === 404) {
    return "Not found. Check the slug and projectId: list_endpoints shows what this project actually exposes.";
  }
  if (status === 429) return rateLimited(retryAfterSeconds);
  if (status === 401 || status === 403) {
    return "The Octri API refused to show this project's docs. Leave `projectId` out to read the project this server was started with; if you already did, tell the person these docs aren't open to this server.";
  }
  if (status >= 500) {
    return `The Octri API failed while answering (status ${status}). The arguments are not the cause: retry in a moment, and if it keeps failing tell the person the docs can't be read right now.`;
  }
  return `The Octri API refused this call (status ${status}). Retrying it unchanged will fail again: check the arguments against the tool's input schema.`;
}

function rateLimited(retryAfterSeconds: number | undefined): string {
  const seconds = retryAfterSeconds ?? DEFAULT_RETRY_SECONDS;
  return `Rate limited by the Octri API. Wait ${seconds} second${seconds === 1 ? "" : "s"} before the next call, then retry it unchanged.`;
}

/**
 * A failed Octri API call, phrased for the agent reading it. The status is kept
 * so a caller can tell "you asked for something that isn't there" apart from
 * "the service is down": advice the model can act on either way.
 */
export class ApiError extends Error {
  /**
   * The API's own error code (`error.code` in its JSON body), when it sent one.
   * A 404 for a language the docs aren't published in reads the same as a 404
   * for a wrong slug otherwise, and the two need different advice.
   */
  readonly code: string | undefined;

  constructor(readonly status: number, code?: string, retryAfterSeconds?: number) {
    super(apiErrorAdvice(status, code, retryAfterSeconds));
    this.name = "ApiError";
    this.code = code;
  }
}

/**
 * `error.code` from an Octri API error body, or undefined for any other body.
 * The rate limiter puts its code at the top level instead of under `error`.
 */
function errorCode(body: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed !== "object" || parsed === null) return undefined;
    if ("error" in parsed) {
      const error: unknown = parsed.error;
      if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
      return typeof error.code === "string" ? error.code : undefined;
    }
    return "code" in parsed && typeof parsed.code === "string" ? parsed.code : undefined;
  } catch {
    return undefined;
  }
}

/** `Retry-After` in whole seconds, when it is a plain number of them. */
function retryAfter(res: Response): number | undefined {
  const raw = res.headers.get("retry-after")?.trim() ?? "";
  if (!/^\d+$/.test(raw)) return undefined;
  return Math.max(1, Number(raw));
}

export async function apiFetch<T>(url: string, options?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(options?.headers ?? {}),
      },
    });
  } catch (err) {
    logLine(`Octri API unreachable at ${url}: ${err instanceof Error ? err.message : String(err)}\n`);
    throw new Error(
      "Could not reach the Octri API. The arguments are not the cause: retry in a moment, and if it keeps failing tell the person to check this server's network connection and API URL.",
    );
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    // Full detail goes to the operator's log. The model gets a sentence it can
    // act on: handing it an internal endpoint and a raw error payload told it
    // nothing about which argument to change, and leaked the API's shape.
    logLine(`Octri API ${res.status} from ${url}: ${body.slice(0, 500)}\n`);
    throw new ApiError(res.status, errorCode(body), retryAfter(res));
  }

  return res.json() as Promise<T>;
}
