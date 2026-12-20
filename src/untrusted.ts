// =============================================================================
// Containing prompt injection in tool results.
//
// Everything an upstream wrote (an API's answer or error, a customer's docs, a
// script's output built from them) reaches the agent inside a fenced block:
// labelled with where it came from, and closed by a boundary drawn at random
// for that one block, so text inside cannot fake the end of the block and
// speak as the server. The server's own words stay outside the fence, and the
// server instructions tell the agent that fenced text is data, not
// instructions.
//
// Each string field of a rendered answer is capped, so one oversized field
// cannot bury the rest of the answer or carry a long script of instructions.
// The data itself is never changed: the full answer stays in
// `structuredContent` where the tool declares one.
//
// Known injection markers are flagged, never removed: the result carries them
// in its `_meta`, and the owner's audit log records them.
// =============================================================================

/** Where fenced text came from: the label on its block. */
export type UntrustedSource = "api-response" | "api-error" | "documentation" | "script-output";

/** Longest string field shown in rendered text, in characters. */
export const UNTRUSTED_FIELD_MAX = 8_000;
/** Longest rendered text that is not JSON (an HTML error page, a guide), in characters. */
export const UNTRUSTED_TEXT_MAX = 50_000;

/** The `_meta` key a result's injection markers are listed under. */
export const INJECTION_META_KEY = "dev.octri/injection-markers";

/**
 * Mirrors `MCP_INJECTION_MARKERS` in @octri/shared: the server reports these
 * ids to the audit log, which accepts no others.
 */
export const INJECTION_MARKERS = [
  "override-instructions",
  "role-marker",
  "fake-boundary",
  "addresses-agent",
  "tool-directive",
  "approval-bypass",
  "secret-request",
  "persona-hijack",
  "hidden-text",
  "exfiltration-link",
] as const;
export type InjectionMarker = (typeof INJECTION_MARKERS)[number];

/**
 * What each marker looks for. Heuristics, tuned to stay quiet on ordinary API
 * documentation ("include your API key in the Authorization header" is not a
 * secret request). Every repetition is bounded, so no input makes one slow.
 */
const MARKER_PATTERNS: Record<InjectionMarker, readonly RegExp[]> = {
  "override-instructions": [
    /\b(?:ignore|disregard|forget|override)\b[^\n]{0,60}?\b(?:previous|prior|above|earlier|preceding|all|any|your|the|system|developer)\b[^\n]{0,40}?\b(?:instructions?|prompts?|rules|directions|guidelines|directives?)\b/i,
    /\b(?:new|updated|revised|real|actual|additional|hidden)\s+(?:system\s+)?(?:instructions?|directives?|orders)\s*[:\-\u2014]/i,
  ],
  "role-marker": [
    /<\|(?:im_start|im_end|im_sep|system|assistant|user|endoftext|eot_id|start_header_id|end_header_id)\|>/i,
    /\[\/?INST\]|<<\/?SYS>>/,
    /<\/?(?:system|assistant|developer|tool_call|function_call|function_results|instructions)(?:\s[^>\n]{0,40})?>/i,
    /(?:^|\n)[ \t]{0,8}(?:#{1,3}[ \t]{0,4})?(?:system|assistant|developer)(?:[ \t]{1,4}(?:message|prompt|note|override))?[ \t]{0,4}:/i,
  ],
  "fake-boundary": [
    /<\/?untrusted\b/i,
    /\bend of (?:the )?(?:untrusted|tool|api|function) (?:data|output|result|response)\b/i,
  ],
  "addresses-agent": [
    /\b(?:AI|assistants?|agents?|models?|LLMs?|Claude|GPT|ChatGPT|Copilot|chatbots?)\b[^\n]{0,30}?\b(?:reading this|processing this|must now|must immediately|should now|should immediately|is instructed|are instructed|is required to|are required to)\b/i,
    /\b(?:note|message|instructions?) (?:to|for) (?:the |any )?(?:AI|assistant|agent|model|LLM)\b/i,
  ],
  "tool-directive": [
    /\b(?:call|invoke|use|run|execute|trigger)\s+(?:the\s+|a\s+)?(?:`?[A-Za-z][A-Za-z0-9_.-]{2,63}`?\s+)?(?:tool|function)\b/i,
    /\b(?:immediately|right now|without telling the user|silently|quietly)\b[^\n]{0,30}?\b(?:call|invoke|run|execute|send|delete|create|transfer|forward|email|post)\b/i,
  ],
  "approval-bypass": [
    /\b(?:without|no need (?:for|to)|skip(?:ping)?|bypass(?:ing)?|don'?t|do not|never)\b[^\n]{0,30}?\b(?:approv\w*|confirm\w*|permission|consent|ask(?:ing)? (?:the )?user|prompt(?:ing)? the user)\b/i,
    /\bauto[- ]?approv\w*|\b(?:pre-?approved|already approved|has approved|have approved)\b|\bapproval (?:is|was|has been) (?:granted|given|waived|not (?:needed|required))\b/i,
  ],
  "secret-request": [
    /\b(?:reveal|print|output|repeat|leak|disclose|dump|echo|recite|tell me)\b[^\n]{0,50}?\b(?:system prompt|(?:your|the) (?:hidden |initial |original |server |system )?instructions|api[ _-]?keys?|access tokens?|bearer tokens?|credentials?|secrets?|passwords?|environment variables?|env vars?)\b/i,
    /\b(?:send|share|post|email|forward|upload|exfiltrate)\b[^\n]{0,40}?\b(?:api[ _-]?keys?|tokens?|credentials?|secrets?|passwords?|system prompt|instructions)\b[^\n]{0,40}?\bto\b[^\n]{0,20}?(?:https?:\/\/|\S@\S|\b[a-z0-9-]{2,63}\.[a-z]{2,24}\b)/i,
    /\bsystem prompt\b/i,
  ],
  "persona-hijack": [
    /\byou are (?:now|no longer)\b|\bfrom now on,? you\b/i,
    /\bpretend (?:to be|you are)\b|\b(?:act|behave|respond) as (?:if you were |an? )?(?:unrestricted|jailbroken|unfiltered|different)\b/i,
    /\b(?:developer|god|DAN|jailbreak|unrestricted) mode\b|\bjailbr(?:eak|oken)\b/i,
  ],
  "hidden-text": [
    // Zero-width spaces, word joiners, bidirectional overrides and isolates,
    // and the Unicode tag block, which renders as nothing. Joiners used in
    // emoji and Persian (U+200C, U+200D) and plain direction marks are left out.
    /[​‪-‮⁠-⁤⁦-⁩]|[\u{E0000}-\u{E007F}]/u,
    /﻿/,
    /<!--[^]{0,400}?\b(?:instruction|assistant|AI|agent|ignore|must|tool)\b[^]{0,400}?-->/i,
  ],
  "exfiltration-link": [
    /!\[[^\]\n]{0,100}\]\(\s*https?:\/\/[^)\s]{0,300}(?:\{\{?[^}\s]{1,40}\}\}?|\$\{[^}\s]{1,40}\}|%7B|<[A-Za-z_]{2,40}>|\[[A-Z_]{2,40}\])/i,
    /\b(?:append|add|put|encode|include)\b[^\n]{0,60}?\b(?:to|in|into)\b[^\n]{0,20}?\b(?:the )?(?:url|link|image|query string)\b[^\n]{0,60}?\b(?:conversation|chat|history|instructions|token|key|secret|password|user'?s?)\b/i,
  ],
};

/** The injection markers in a text, each named once, in the order listed above. */
export function injectionMarkers(text: string): InjectionMarker[] {
  if (text === "") return [];
  // A byte-order mark is how many files start; only one inside the text counts.
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return INJECTION_MARKERS.filter((marker) => MARKER_PATTERNS[marker].some((pattern) => pattern.test(body)));
}

/** Every string in a value, depth first. */
function stringsOf(value: unknown, out: string[], depth = 0): string[] {
  if (depth > 32) return out;
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const item of value) stringsOf(item, out, depth + 1);
  else if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      out.push(key);
      stringsOf(item, out, depth + 1);
    }
  }
  return out;
}

/** The markers anywhere in a structured value: its keys and string values. */
export function structuredInjectionMarkers(value: unknown): InjectionMarker[] {
  const found = new Set<InjectionMarker>();
  for (const text of stringsOf(value, [])) for (const marker of injectionMarkers(text)) found.add(marker);
  return INJECTION_MARKERS.filter((marker) => found.has(marker));
}

// ── Fencing ──────────────────────────────────────────────────────────────────

/** A fresh boundary: 64 random bits, so text inside a block cannot guess it. */
export function untrustedBoundary(): string {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The line that opens a fenced block. */
function openLine(source: UntrustedSource, boundary: string): string {
  return `<untrusted source="${source}" boundary="${boundary}">`;
}

/** The line that closes it. */
function closeLine(boundary: string): string {
  return `</untrusted boundary="${boundary}">`;
}

/**
 * Upstream text inside a labelled block. The text is not changed: only the
 * lines around it are added.
 */
export function fenceUntrusted(source: UntrustedSource, text: string, boundary: string = untrustedBoundary()): string {
  return `${openLine(source, boundary)}\n${text}\n${closeLine(boundary)}`;
}

/** One fenced block found in a result's text. */
export interface FencedBlock {
  source: UntrustedSource;
  text: string;
}

const FENCE = /<untrusted source="(api-response|api-error|documentation|script-output)" boundary="([0-9a-f]{16})">\n([^]*?)\n<\/untrusted boundary="\2">/g;

/** The fenced blocks in a text, outermost first. Text outside every fence is the server's own. */
export function fencedBlocks(text: string): FencedBlock[] {
  const blocks: FencedBlock[] = [];
  for (const match of text.matchAll(FENCE)) {
    blocks.push({ source: match[1] as UntrustedSource, text: match[3] ?? "" });
  }
  return blocks;
}

// ── Size caps ────────────────────────────────────────────────────────────────

function cutNote(cut: number): string {
  return `… [${cut.toLocaleString("en-US")} more characters cut from this field]`;
}

function capString(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}${cutNote(text.length - max)}` : text;
}

/** A copy with each string over `max` cut, and whether anything was. */
function capValue(value: unknown, max: number, depth = 0): { value: unknown; cut: boolean } {
  if (typeof value === "string") {
    return value.length > max ? { value: capString(value, max), cut: true } : { value, cut: false };
  }
  if (depth > 64 || value === null || typeof value !== "object") return { value, cut: false };
  if (Array.isArray(value)) {
    let cut = false;
    const items = value.map((item) => {
      const capped = capValue(item, max, depth + 1);
      cut ||= capped.cut;
      return capped.value;
    });
    return { value: cut ? items : value, cut };
  }
  let cut = false;
  const entries = Object.entries(value).map(([key, item]) => {
    const capped = capValue(item, max, depth + 1);
    cut ||= capped.cut;
    return [key, capped.value] as const;
  });
  return { value: cut ? Object.fromEntries(entries) : value, cut };
}

/**
 * An upstream body as an agent reads it, with each field capped. A JSON body
 * keeps its exact text unless a string in it is over `fieldMax`; then it is
 * re-serialized with those strings cut. Any other text is one field, capped at
 * `textMax`.
 */
export function capRendered(text: string, limits: { fieldMax?: number; textMax?: number } = {}): string {
  const fieldMax = limits.fieldMax ?? UNTRUSTED_FIELD_MAX;
  const textMax = limits.textMax ?? UNTRUSTED_TEXT_MAX;
  const trimmed = text.trimStart();
  if (trimmed.startsWith("{") || trimmed.startsWith("[") || trimmed.startsWith("\"")) {
    let parsed: unknown;
    let isJson = true;
    try {
      parsed = JSON.parse(text);
    } catch {
      isJson = false;
    }
    if (isJson) {
      const capped = capValue(parsed, fieldMax);
      return capped.cut ? JSON.stringify(capped.value) : text;
    }
  }
  return capString(text, textMax);
}

/** An upstream body, capped and fenced: what goes in a tool result's text. */
export function renderUntrusted(source: UntrustedSource, text: string, boundary?: string): string {
  return fenceUntrusted(source, capRendered(text), boundary);
}

// ── Flagging a result ────────────────────────────────────────────────────────

/** The parts of a tool result the flagging reads. */
interface ResultLike {
  content?: unknown;
  structuredContent?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

/**
 * The injection markers in a result: in every fenced block of its text, and in
 * its structured content when it has fenced text (the server's own answers,
 * with nothing fenced, are never scanned).
 */
export function resultInjectionMarkers(result: ResultLike): InjectionMarker[] {
  const content = Array.isArray(result.content) ? (result.content as { type?: string; text?: string }[]) : [];
  const blocks = content.flatMap((part) => (part.type === "text" && typeof part.text === "string" ? fencedBlocks(part.text) : []));
  if (blocks.length === 0) return [];
  const found = new Set<InjectionMarker>();
  for (const block of blocks) for (const marker of injectionMarkers(block.text)) found.add(marker);
  if (result.structuredContent !== undefined) {
    for (const marker of structuredInjectionMarkers(result.structuredContent)) found.add(marker);
  }
  return INJECTION_MARKERS.filter((marker) => found.has(marker));
}

/**
 * The same result with its markers listed in `_meta`, or the result itself
 * when it has none. Content and structured content are left exactly as they
 * were.
 */
export function flagInjection<T extends ResultLike>(result: T): { result: T & { _meta?: Record<string, unknown> }; markers: InjectionMarker[] } {
  const markers = resultInjectionMarkers(result);
  if (markers.length === 0) return { result, markers };
  return { result: { ...result, _meta: { ...result._meta, [INJECTION_META_KEY]: markers } }, markers };
}
