/**
 * Error-message clarification for the askdiandian gateway.
 *
 * Three jobs, all unit-testable without a network:
 *
 *  1. Auth clarification. A key the gateway does not accept answers HTTP 403 with
 *     {"title":"Request processing error","detail":"The request could not be
 *     completed.","error_type":"governance.dots_platform_key_not_allowed"} — recorded
 *     live with three different keys and a garbage key (k02/k05/k09). pi flattens
 *     that to `403: {…}`, which names neither the cause nor the fix. The rewrite
 *     keeps the status token and the raw body (pi classifies on text) and adds the
 *     docs page, `/login` and the env var.
 *
 *  2. Bearer clarification. A request carrying a valid key only as
 *     `Authorization: Bearer`, with no `api-key` header, is answered HTTP 404 with
 *     {"title":"Invalid provider request","status":404,
 *     "error_type":"provider.client_bad_request"} (a01, 2/2) — not 401/403. Read
 *     literally that says "does not exist", and the first thing a user checks is a
 *     renamed model, so the 404-with-that-envelope shape gets a sentence naming the
 *     one header this host reads.
 *
 *     The same envelope is also what this gateway sends for *any* malformed body
 *     (an empty body is k01's 400 with the same error_type; m02 sent a body it did
 *     not like and got 400), so the sentence describes the header convention instead
 *     of asserting the cause. It cannot be told apart from a genuine routing 404 by
 *     text alone; the README records the ambiguity.
 *
 *  3. A locally refused request — no credential resolved at all — is already an
 *     actionable sentence when it arrives here (`models.ts`'s `NO_KEY_MESSAGE`). It
 *     is passed through unchanged so the user sees the cause, not a paraphrase.
 *
 * Deliberately NOT here: an overflow rewrite. The oversized requests in the probe
 * ladder (r06/r07, huge `max_tokens`) were answered with the *same* generic 400
 * `provider.client_bad_request` as an empty body (k01) and a malformed `max_tokens`
 * (c01) — the wording names no token count, no window and no field, so tagging it
 * as an overflow would compact every session that ever sent a malformed body.
 * pi's own silent-overflow detector (usage against the catalog window) is what
 * remains, and the README says so plainly rather than pretending otherwise.
 *
 * Neither rewrite may turn a permanent credential failure into a retry loop, so
 * both avoid the substrings pi's transient classifier keys on (`rate limit`, `too
 * many requests`, …) and keep every status token the SDK composed.
 */

import { API_KEYS_URL, isCredentialRefusal, NO_KEY_MESSAGE, PROVIDER_ID } from "./models.ts";

/** Recorded 2026-11-26 (k02/k05/k09): the key was not accepted. */
const KEY_NOT_ALLOWED_RE = /dots_platform_key_not_allowed/i;

/** Recorded 2026-11-26 (k03): no credential header at all. */
const MISSING_KEY_RE = /missing_api_key/i;

/** Never treat a throttle or a server fault as a credential problem. */
/** Prefixed to every rewrite, so a second pass is a no-op. */
const SENTINEL = "askdiandian auth: ";

/** Never treat a throttle or a server fault as a credential problem. */
const NOT_AUTH_RE = /rate.?limit|too many requests|\b429\b|\btpm_limit\b|\b5\d\d\b/i;

/** The actionable half of every rewrite. */
const HELP_TEXT =
  ` The Dots developer docs are at ${API_KEYS_URL} (the key console sits behind ` +
  "that page's login; keys look like `ak_…`). Then run " +
  `\`/login ${PROVIDER_ID}\` or export \`ASKDIANDIAN_API_KEY\`. The key must travel in the ` +
  "custom `api-key` header — never in `Authorization: Bearer`, which this host refuses " +
  "even next to a valid key.";

export type AuthKind = "auth-rejected" | "auth-missing" | "auth-bearer-miss";

/**
 * The status number pi-ai's formatter puts in front of a gateway body
 * (`403: {…}` on completions). Undefined when the text is not that shape — a
 * local refusal, for instance.
 */
export function statusOf(errorMessage: string): number | undefined {
  const match = /^(\d{3})\b/.exec(errorMessage.trim());
  return match ? Number(match[1]) : undefined;
}

/**
 * The recorded Bearer-only shape (a01, 2/2): HTTP 404 *and* a body whose own
 * `status` is 404 and whose `error_type` is `provider.client_bad_request`.
 * A plain-text `404 page not found` (the host root, p05) is a route miss and
 * must not be dressed as an auth problem.
 */
export function looksLikeBearerOnlyMiss(errorMessage: string): boolean {
  const text = errorMessage.trim();
  if (!/^404\b/.test(text)) return false;
  if (!/invalid provider request/i.test(text)) return false;
  if (!/provider\.client_bad_request/i.test(text)) return false;
  return /"status"\s*:\s*404/.test(text);
}

/**
 * Which kind of auth rewrite this flattened message gets, if any. `undefined`
 * means "leave it exactly as pi produced it" — a throttle, a 5xx, improved by
 * nobody here.
 */
export function classifyAuthMessage(errorMessage: string): AuthKind | undefined {
  const text = errorMessage.trim();
  if (!text) return undefined;
  if (isCredentialRefusal(text) || text === NO_KEY_MESSAGE) return undefined; // already actionable
  if (NOT_AUTH_RE.test(text)) return undefined;
  if (KEY_NOT_ALLOWED_RE.test(text)) return "auth-rejected";
  if (looksLikeBearerOnlyMiss(text)) return "auth-bearer-miss";
  if (statusOf(text) === 403) return "auth-rejected";
  if (MISSING_KEY_RE.test(text)) return "auth-missing";
  return undefined;
}

/** Whether an assistant message is one pi should show the clarified sentence for. */
export function shouldClarifyAuth(message: {
  role: string;
  stopReason?: string;
  provider?: string;
  errorMessage?: string;
}): boolean {
  if (message.role !== "assistant") return false;
  if (message.stopReason !== "error") return false;
  if (message.provider !== PROVIDER_ID) return false;
  if (typeof message.errorMessage !== "string") return false;
  return classifyAuthMessage(message.errorMessage) !== undefined;
}

/** What each kind means in one line, before the untouched original text. */
export function kindSentence(kind: AuthKind): string {
  if (kind === "auth-bearer-miss") {
    return (
      "this request was not authenticated: Dots reads the credential from the custom " +
      "`api-key` header only, and a key sent as `Authorization: Bearer …` (what a generic " +
      "OpenAI client does) is not read — measured with a valid key, 2/2 attempts, and the " +
      "host answers 404 `Invalid provider request`."
    );
  }
  if (kind === "auth-missing") {
    return "no API key was sent (HTTP 401 governance.missing_api_key).";
  }
  return (
    "the gateway did not accept this API key (HTTP 403 " +
    "governance.dots_platform_key_not_allowed rolling). It is a credential problem — not context, " +
    "model or rate — and the `/v1/models` listing proves nothing, since it is " +
    "unauthenticated."
  );
}

/**
 * Rewrite one flattened error into an actionable sentence, or undefined when the
 * message is not ours to touch. Idempotent: an already-clarified text is returned
 * **unchanged** (never re-prefixed) — `index.ts`'s message_end compares against
 * the current `errorMessage` and skips, while turn_end still receives the
 * clarified text to build the persistent TUI entry from (pi replaces the stored
 * message in place between the two events, so a second message_end pass must
 * not double-prefix, and turn_end must not see `undefined`).
 *
 * `rejected` is the transport hint: the gateway answered 401/403 to a request pi
 * actually sent with our header, which on this host is an auth verdict whatever
 * the body says. It is only ever passed by `index.ts` for a status it read, never
 * guessed by a regex here.
 */
export function clarifyAuthError(
  errorMessage: string,
  options: { rejected?: boolean } = {},
): string | undefined {
  const kind = classifyAuthMessage(errorMessage) ?? (options.rejected === true ? "auth-rejected" : undefined);
  if (kind === undefined) return undefined;
  const text = errorMessage.trim();
  if (text.startsWith(SENTINEL)) return text;
  return `${SENTINEL}${kindSentence(kind)} ${text}${HELP_TEXT}`;
}
