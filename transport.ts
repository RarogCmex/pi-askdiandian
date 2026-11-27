/**
 * `api-key` transport for the askdiandian / Dots gateway.
 *
 * Dots reads exactly one credential header: `api-key`. The probe ladder measured
 * the alternatives live (2026-11-26), so how the key leaves this plugin is a
 * correctness question, not a preference:
 *
 *   - a valid key sent only as `Authorization: Bearer` on a real model answers the
 *     gateway's 404 "Invalid provider request" envelope (a01, 2/2) — it is not
 *     read as a credential at all, and the status reads like "no such model";
 *   - a valid key sent together with a Bearer header answers 403
 *     `governance.dots_platform_key_not_allowed` (k09) — the extra header fails the
 *     request.
 *
 * `createProvider` has no `headers` field (so `authHeader` cannot be used here), and
 * writing the key into the model's own `headers` cannot work: pi-ai builds the
 * client's `defaultHeaders` from the model *before* auth resolves, and a header it
 * does not know is not a credential to the SDK (`node_modules/openai/client.js:357-365,
 * 427-430`). So the key stays in `options.apiKey`, where the SDK makes it a
 * credential, and `index.ts` installs a `before_provider_headers` handler — pi's one
 * seam that receives the composed header set — to rename it here.
 *
 * This is the pure half, so it unit-tests offline.
 */

import { PROVIDER_ID } from "./models.ts";

/** The header the gateway reads. Deliberately not `Authorization`. */
export const KEY_HEADER = "api-key";

/** Header names pi-ai's OpenAI SDK client may use for a bearer credential. */
const BEARER_HEADERS = ["authorization", "cf-aig-authorization"];

export type HeaderMap = Record<string, string | null | undefined>;

export function isBearerHeader(name: string): boolean {
  return BEARER_HEADERS.includes(name.trim().toLowerCase());
}

/**
 * The credential inside a bearer value: `Bearer <token>` → `<token>`, any other
 * non-empty value → itself trimmed. Undefined when nothing usable survives.
 */
export function bearerToken(value: string | null | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  // `Bearer <token>` → `<token>`; a bare scheme word ("Bearer") is not a token.
  const stripped = value.trim().replace(/^bearer(\s+|$)/i, "").trim();
  return stripped || undefined;
}

/**
 * The key already present, if any. Case-insensitive on the name, so pi's casing
 * never decides whether we think a key was supplied.
 */
export function keyHeaderValue(headers: HeaderMap): string | undefined {
  for (const [name, value] of Object.entries(headers)) {
    if (name.trim().toLowerCase() !== KEY_HEADER || typeof value !== "string") continue;
    if (value.trim()) return value.trim();
  }
  return undefined;
}

/** Whether a composed header set still carries a bearer credential. */
export function hasBearerHeader(headers: HeaderMap): boolean {
  return Object.keys(headers).some(isBearerHeader);
}

/**
 * Replace the bearer credential with `api-key`, leaving an `api-key` that is
 * already present untouched. Returns a new record only when a change was needed
 * (no bearer header, or no token to move), otherwise `undefined` so the caller
 * keeps the original object — pi passes the composed headers straight to the SDK.
 */
/**
 * The credential this process last resolved for the provider.
 *
 * `before_provider_headers` fires for *every* provider and its context does not
 * carry a model (measured on pi 1.6.1: `emitBeforeProviderHeaders` builds the
 * extension context with `createContext()`, where `ctx.model` is undefined), so
 * the provider id cannot be used as the guard there — the earlier guard
 * `ctx.model.provider !== PROVIDER_ID` returned on every call and the rename
 * never happened, which surfaced live as the gateway's 400 "Invalid provider
 * request" (Bearer-only). Matching the bearer token against the key we resolved
 * identifies our own request without needing the model.
 */
let activeKey: string | undefined;

/** Record the key resolved by the auth method (called from `resolve`). */
export function noteActiveKey(key: string | null | undefined): void {
  activeKey = typeof key === "string" && key.trim() ? key.trim() : undefined;
}

/** The key recorded by {@link noteActiveKey}, trimmed; undefined before any resolve. */
export function getActiveKey(): string | undefined {
  return activeKey;
}

/**
 * Rename the Bearer credential onto `api-key`, but only when the bearer token is
 * the key this provider resolved. Returns undefined for every other request, so
 * the handler stays inert on foreign providers.
 */
export function applyKeyHeaderForActiveKey(headers: HeaderMap): HeaderMap | undefined {
  if (!activeKey) return undefined;
  const bearerValue = Object.entries(headers).find(([name]) => isBearerHeader(name))?.[1];
  const token = bearerToken(bearerValue);
  if (!token || token !== activeKey) return undefined;
  return applyKeyHeader(headers);
}

/** A `fetch`-shaped function: what pi-ai hands to the OpenAI SDK client. */
export type FetchLike = (input: any, init?: any) => Promise<any>;

/**
 * Wrap a `fetch` so the credential leaves as `api-key`, never as `Authorization`.
 *
 * This is the seam that actually works on pi 1.6.1: `before_provider_headers`
 * receives an empty header set (the SDK composes `Authorization` after pi's
 * `transformHeaders`), while `options.fetch` is handed straight to the OpenAI SDK
 * client — `pi-ai/dist/api/openai-completions.js` (`createClient({ fetch })`), so a
 * wrapper here sees the final header map and can rewrite it.
 *
 * Inert for every other request: nothing happens unless the bearer token is exactly
 * the key this provider resolved.
 */
export function withKeyHeaderFetch(base?: FetchLike): FetchLike {
  const real: FetchLike = base ?? ((input: any, init?: any) => globalThis.fetch(input, init));
  return async (input: any, init?: any) => {
    if (!activeKey) return real(input, init);
    const headers = new Headers((init?.headers ?? {}) as HeadersInit);
    const token = bearerToken(headers.get("authorization") ?? headers.get("cf-aig-authorization"));
    if (!token || token !== activeKey) return real(input, init);
    const map: HeaderMap = {};
    headers.forEach((value, name) => {
      map[name] = value;
    });
    const next = applyKeyHeader(map);
    if (!next) return real(input, init);
    const rewritten = new Headers();
    for (const [name, value] of Object.entries(next)) {
      if (typeof value === "string") rewritten.set(name, value);
    }
    const res = await real(input, { ...init, headers: rewritten });
    return res;
  };
}

export function applyKeyHeader(headers: HeaderMap): HeaderMap | undefined {
  const entries = Object.entries(headers);
  if (entries.length === 0) return undefined;
  // No bearer credential present: nothing to rename, keep the original object.
  if (!hasBearerHeader(headers)) return undefined;

  const existing = Object.keys(headers).find(
    (name) => name.trim().toLowerCase() === KEY_HEADER,
  );
  const bearerValue = entries.find(([name]) => isBearerHeader(name))?.[1];
  const token = keyHeaderValue(headers) ?? bearerToken(bearerValue);
  if (!token) return undefined;

  const next: HeaderMap = {};
  for (const [name, value] of entries) {
    if (isBearerHeader(name)) continue;
    if (name.trim().toLowerCase() === KEY_HEADER) continue;
    next[name] = value;
  }
  next[existing ?? KEY_HEADER] = token;
  return next;
}

/** The persistent TUI entry explaining where the credential goes. */
export function authHelpEntry(clarified: string): {
  type: "custom_message";
  customType: string;
  content: string;
  display: true;
} {
  return {
    type: "custom_message",
    customType: "askdiandian-auth-help",
    content:
      `${clarified}\n\n` +
      "To wire a client by hand: `headers: { \"api-key\": <key> }` and no `apiKey`/" +
      "`Authorization` header (index.ts applies the same rename to pi's own requests).",
    display: true,
  };
}

