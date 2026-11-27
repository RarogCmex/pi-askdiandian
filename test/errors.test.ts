/**
 * Error layer against pi-ai's real classifiers.
 *
 * Every body is a byte-identical recording from the 2026-11-26 live rerun
 * (test/fixtures.ts). The tests assert both directions of every rewrite:
 * what pi already does right (a throttle stays retryable, a 404 route miss
 * stays untouched) and what our rewrites must never become (retryable, or
 * an overflow trigger).
 */

import assert from "node:assert/strict";
import test, { describe } from "node:test";
import {
  getOverflowPatterns,
  isContextOverflow,
  isRetryableAssistantError,
} from "@earendil-works/pi-ai";
import {
  classifyAuthMessage,
  clarifyAuthError,
  kindSentence,
  looksLikeBearerOnlyMiss,
  shouldClarifyAuth,
  statusOf,
} from "../errors.ts";
import { RECORDED_BODIES } from "./fixtures.ts";
import { NO_KEY_MESSAGE, PROVIDER_ID } from "../models.ts";

const ZERO_USAGE = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function assistant(errorMessage: string, provider: string = PROVIDER_ID): Parameters<typeof isContextOverflow>[0] {
  return {
    role: "assistant",
    content: [],
    api: "openai-completions",
    provider,
    model: "dots3-note-prev",
    usage: ZERO_USAGE,
    stopReason: "error",
    timestamp: 0,
    errorMessage,
  } as unknown as Parameters<typeof isContextOverflow>[0];
}

/** pi-ai composes `STATUS: <body>` from a gateway error (measured). */
function composed(status: number, body: string): string {
  return `${status}: ${body}`;
}

describe("recorded fixtures", () => {
  test("statuses match their recordings", () => {
    assert.equal(RECORDED_BODIES.KEY_NOT_ALLOWED_STATUS, 403);
    assert.equal(RECORDED_BODIES.MISSING_KEY_STATUS, 401);
    assert.equal(RECORDED_BODIES.BEARER_ONLY_MISS_STATUS, 404);
    assert.equal(RECORDED_BODIES.MODEL_NOT_CONFIGURED_STATUS, 400);
    assert.equal(RECORDED_BODIES.BAD_REQUEST_STATUS, 400);
    assert.equal(RECORDED_BODIES.TPM_LIMIT_STATUS, 429);
    assert.equal(RECORDED_BODIES.STREAM_REJECTED_STATUS, 404);
  });
});

describe("statusOf / looksLikeBearerOnlyMiss", () => {
  test("reads the leading status pi-ai puts in front", () => {
    assert.equal(statusOf(composed(403, RECORDED_BODIES.KEY_NOT_ALLOWED)), 403);
    assert.equal(statusOf("local refusal, no status"), undefined);
  });

  test("the Bearer-only miss is the 404 JSON envelope, not a plain-text route miss", () => {
    assert.equal(looksLikeBearerOnlyMiss(composed(404, RECORDED_BODIES.BEARER_ONLY_MISS)), true);
    assert.equal(looksLikeBearerOnlyMiss("404 page not found"), false);
    assert.equal(looksLikeBearerOnlyMiss(composed(400, RECORDED_BODIES.BAD_REQUEST)), false);
  });
});

describe("auth classification on recorded bodies", () => {
  test("403 key_not_allowed classifies as auth-rejected", () => {
    const raw = composed(403, RECORDED_BODIES.KEY_NOT_ALLOWED);
    assert.equal(classifyAuthMessage(raw), "auth-rejected");
  });

  test("401 missing_api_key classifies as auth-missing", () => {
    const raw = composed(401, RECORDED_BODIES.MISSING_KEY);
    assert.equal(classifyAuthMessage(raw), "auth-missing");
  });

  test("the 404 Bearer-only envelope classifies as auth-bearer-miss", () => {
    const raw = composed(404, RECORDED_BODIES.BEARER_ONLY_MISS);
    assert.equal(classifyAuthMessage(raw), "auth-bearer-miss");
  });

  test("a bare 403 without the key dialect still classifies as rejected", () => {
    assert.equal(classifyAuthMessage('403: {"error_type":"something_else"}'), "auth-rejected");
  });

  test("throttles, 5xx and the local no-key refusal are left alone", () => {
    assert.equal(classifyAuthMessage(composed(429, RECORDED_BODIES.TPM_LIMIT)), undefined);
    assert.equal(classifyAuthMessage(composed(500, RECORDED_BODIES.UNKNOWN_500)), undefined);
    assert.equal(classifyAuthMessage(composed(400, RECORDED_BODIES.MODEL_NOT_CONFIGURED)), undefined);
    assert.equal(classifyAuthMessage(composed(400, RECORDED_BODIES.BAD_REQUEST)), undefined);
    assert.equal(classifyAuthMessage(NO_KEY_MESSAGE), undefined, "already actionable");
    assert.equal(classifyAuthMessage(""), undefined);
  });
});

describe("the rewrite", () => {
  const cases = [
    ["auth-rejected", composed(403, RECORDED_BODIES.KEY_NOT_ALLOWED)],
    ["auth-missing", composed(401, RECORDED_BODIES.MISSING_KEY)],
    ["auth-bearer-miss", composed(404, RECORDED_BODIES.BEARER_ONLY_MISS)],
  ] as const;

  for (const [kind, raw] of cases) {
    test(`rewrites the recorded ${kind} body, keeping the original text`, () => {
      const out = clarifyAuthError(raw);
      assert.ok(out, "rewrite missing");
      assert.match(out!, /askdiandian auth: /);
      assert.ok(out!.includes(raw.trim().slice(0, 60)), "original body preserved");
      assert.match(out!, /\/login askdiandian/);
      assert.match(out!, /ASKDIANDIAN_API_KEY/);
      assert.match(out!, /api-key/);
      assert.match(out!, /Authorization: Bearer/);
      // Never becomes retryable, never an overflow trigger (pitfalls S33).
      assert.equal(isRetryableAssistantError(assistant(out!)), false);
      assert.equal(isContextOverflow(assistant(out!), 524_288), false);
      assert.equal(getOverflowPatterns().some((p) => p.test(out!)), false);
    });
  }

  test("is idempotent — a second pass returns the text unchanged, never re-prefixed", () => {
    const once = clarifyAuthError(composed(403, RECORDED_BODIES.KEY_NOT_ALLOWED))!;
    assert.equal(clarifyAuthError(once), once, "no double prefix");
    assert.equal(once.indexOf("askdiandian auth: "), once.lastIndexOf("askdiandian auth: "));
    // index.ts's message_end skips when the rewrite equals the current text.
  });

  test("a bare 403 is auth-rejected by status alone; the `rejected` hint upgrades other statuses", () => {
    // On this host any 403 means the credential/binding was refused (k02/k05/k09/k11).
    assert.equal(clarifyAuthError('403: {"detail":"opaque"}') !== undefined, true);
    const raw = '500: {"detail":"opaque"}';
    assert.equal(clarifyAuthError(raw), undefined);
    assert.ok(clarifyAuthError(raw, { rejected: true }));
  });

  test("kindSentence names the real cause in one line", () => {
    assert.match(kindSentence("auth-bearer-miss"), /api-key/);
    assert.match(kindSentence("auth-missing"), /401/);
    assert.match(kindSentence("auth-rejected"), /403/);
  });
});

describe("shouldClarifyAuth guards", () => {
  const raw = composed(403, RECORDED_BODIES.KEY_NOT_ALLOWED);

  test("requires assistant + error + our provider + a classifiable message", () => {
    assert.equal(
      shouldClarifyAuth({ role: "assistant", stopReason: "error", provider: PROVIDER_ID, errorMessage: raw }),
      true,
    );
    assert.equal(
      shouldClarifyAuth({ role: "assistant", stopReason: "error", provider: "openai", errorMessage: raw }),
      false,
    );
    assert.equal(
      shouldClarifyAuth({ role: "assistant", stopReason: "stop", provider: PROVIDER_ID, errorMessage: raw }),
      false,
    );
    assert.equal(shouldClarifyAuth({ role: "user", stopReason: "error", provider: PROVIDER_ID, errorMessage: raw }), false);
    assert.equal(
      shouldClarifyAuth({ role: "assistant", stopReason: "error", provider: PROVIDER_ID, errorMessage: "fine" }),
      false,
    );
  });
});

describe("negative controls against pi's real classifiers", () => {
  test("the recorded throttle stays retryable and is not rewritten", () => {
    const raw = composed(429, RECORDED_BODIES.TPM_LIMIT);
    assert.equal(isRetryableAssistantError(assistant(raw)), true, "pi must still retry 429s");
    assert.equal(clarifyAuthError(raw), undefined);
    assert.equal(isContextOverflow(assistant(raw), 524_288), false);
  });

  test("model-not-configured and malformed-body stay exactly as pi composed them", () => {
    for (const raw of [
      composed(400, RECORDED_BODIES.MODEL_NOT_CONFIGURED),
      composed(400, RECORDED_BODIES.BAD_REQUEST),
    ]) {
      assert.equal(clarifyAuthError(raw), undefined, raw.slice(0, 40));
      assert.equal(isRetryableAssistantError(assistant(raw)), false);
      assert.equal(isContextOverflow(assistant(raw), 524_288), false);
    }
  });

  test("a 500 stays untouched AND keeps pi's own retryable classification", () => {
    // pi retries bare 5xx; our layer must neither rewrite it nor break that.
    const raw = composed(500, RECORDED_BODIES.UNKNOWN_500);
    assert.equal(clarifyAuthError(raw), undefined);
    assert.equal(isRetryableAssistantError(assistant(raw)), true);
    assert.equal(isContextOverflow(assistant(raw), 524_288), false);
  });

  test("the stream-rejected 404 envelope is textually identical to the Bearer-only miss", () => {
    // st01 (stream:true rejected) and a01 (Bearer-only) share the same
    // envelope, so by text alone they cannot be told apart; the rewrite
    // describes the header convention instead of asserting the cause.
    // The README records this ambiguity next to the error layer.
    const raw = composed(404, RECORDED_BODIES.STREAM_REJECTED);
    assert.equal(classifyAuthMessage(raw), "auth-bearer-miss");
    assert.ok(clarifyAuthError(raw));
    // ...and the rewrite still never becomes retryable or an overflow trigger.
    const out = clarifyAuthError(raw)!;
    assert.equal(isRetryableAssistantError(assistant(out)), false);
    assert.equal(isContextOverflow(assistant(out), 524_288), false);
  });
});
