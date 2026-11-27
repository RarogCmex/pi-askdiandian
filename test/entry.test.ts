/**
 * Fake-pi entry test: import the real extension default export with a stubbed
 * `ExtensionAPI` and assert the wiring, then drive the hooks with the shapes
 * pi passes them. The preload aliases "@earendil-works/pi-ai" to the compat
 * entrypoint so `index.ts` imports.
 */

import assert from "node:assert/strict";
import test, { describe } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import askdiandianExtension, { rewriteFor } from "../index.ts";
import { noteActiveKey, withKeyHeaderFetch } from "../transport.ts";
import { RECORDED_BODIES } from "./fixtures.ts";
import { PROVIDER_ID } from "../models.ts";

type Handler = (event: any, context?: any) => any;

function fakePi(): {
  pi: ExtensionAPI;
  handlers: Map<string, Handler[]>;
  providers: any[];
} {
  const handlers = new Map<string, Handler[]>();
  const providers: any[] = [];
  const pi = {
    on: (event: string, handler: Handler) => {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
      return () => {};
    },
    registerProvider: (provider: any) => {
      providers.push(provider);
    },
    registerCommand: () => {},
  } as unknown as ExtensionAPI;
  return { pi, handlers, providers };
}

function run(handlers: Map<string, Handler[]>, event: string, payload: any, context?: any): any {
  const list = handlers.get(event) ?? [];
  let result: any;
  for (const handler of list) result = handler(payload, context);
  return result;
}

/** pi applies a `message_end` replacement in place, then fires `turn_end`. */
function replaceInPlace(target: Record<string, unknown>, replacement: Record<string, unknown>): void {
  for (const key of Object.keys(target)) delete target[key];
  Object.assign(target, replacement);
}

function runTurn(
  handlers: Map<string, Handler[]>,
  rawErrorMessage: string,
  { hasUI = true, entries = [] as unknown[] } = {},
) {
  const message = {
    role: "assistant",
    stopReason: "error",
    provider: PROVIDER_ID,
    errorMessage: rawErrorMessage,
  } as unknown as Record<string, unknown>;
  const endResult = run(handlers, "message_end", { message });
  if (endResult?.message) replaceInPlace(message, endResult.message as Record<string, unknown>);
  const turnResult = run(handlers, "turn_end", { outcome: "error", message, entries }, { hasUI });
  return { message, turnResult };
}

describe("extension wiring", () => {
  test("registers exactly one provider and the expected hooks", () => {
    const { pi, handlers, providers } = fakePi();
    askdiandianExtension(pi);
    assert.equal(providers.length, 1);
    assert.equal(providers[0].id, "askdiandian");
    assert.deepEqual(
      [...handlers.keys()].sort(),
      ["before_provider_request", "message_end", "turn_end"],
    );
  });

  test("registers the system-hoist payload hook and no header hook", () => {
    // Measured 2026-11-27: the gateway 404s on `role: "system"`, so the payload hook
    // is load-bearing (payload.test.ts). `before_provider_headers` is gone on
    // purpose: its header set arrives empty, and the credential is renamed on
    // `options.fetch` instead (transport.test.ts).
    const { pi, handlers } = fakePi();
    askdiandianExtension(pi);
    assert.equal(handlers.has("before_provider_request"), true);
    assert.equal(handlers.has("before_provider_headers"), false);
  });

  test("hoists a system message onto the payload's system field, ours only", () => {
    const { pi, handlers } = fakePi();
    askdiandianExtension(pi);
    const ours = {
      model: "dots3-note-prev",
      messages: [
        { role: "system", content: "be terse" },
        { role: "user", content: "hi" },
      ],
    };
    const rewritten = run(handlers, "before_provider_request", { payload: ours }, undefined);
    assert.deepEqual(rewritten, {
      model: "dots3-note-prev",
      system: "be terse",
      messages: [{ role: "user", content: "hi" }],
    });
    const foreign = { model: "gpt-5", messages: [{ role: "system", content: "x" }] };
    assert.equal(run(handlers, "before_provider_request", { payload: foreign }, undefined), undefined);
  });
});

describe("api-key transport (options.fetch seam)", () => {
  test("moves a Bearer credential onto api-key, and only for our key", async () => {
    noteActiveKey("ak_live");
    const seen: string[] = [];
    const fake = async (_input: unknown, init?: any) => {
      const headers = new Headers(init?.headers ?? {});
      seen.push([...headers.keys()].sort().join(","));
      assert.equal(headers.get("api-key"), "ak_live");
      assert.equal(headers.has("authorization"), false);
      return new Response("{}", { status: 200 });
    };
    const wrapped = withKeyHeaderFetch(fake);
    await wrapped("https://example.test/v1/chat/completions", {
      headers: { Authorization: "Bearer ak_live", "Content-Type": "application/json" },
    });
    assert.equal(seen.length, 1);
  });

  test("leaves a foreign bearer token alone", async () => {
    noteActiveKey("ak_live");
    let observed = "";
    const fake = async (_input: unknown, init?: any) => {
      observed = new Headers(init?.headers ?? {}).get("authorization") ?? "";
      return new Response("{}", { status: 200 });
    };
    await withKeyHeaderFetch(fake)("https://example.test/v1", {
      headers: { Authorization: "Bearer sk_other" },
    });
    assert.equal(observed, "Bearer sk_other");
  });
});

describe("message_end rewrites", () => {
  const keyRefused = `403: ${RECORDED_BODIES.KEY_NOT_ALLOWED}`;
  const bearerMiss = `404: ${RECORDED_BODIES.BEARER_ONLY_MISS}`;

  test("clarifies a refused key", () => {
    const { pi, handlers } = fakePi();
    askdiandianExtension(pi);
    const result = run(handlers, "message_end", {
      message: { role: "assistant", stopReason: "error", provider: PROVIDER_ID, errorMessage: keyRefused },
    });
    assert.match(result.message.errorMessage, /askdiandian auth: /);
    assert.match(result.message.errorMessage, /api-key/);
    assert.ok(result.message.errorMessage.includes(RECORDED_BODIES.KEY_NOT_ALLOWED.slice(0, 40)));
  });

  test("clarifies the Bearer-only 404 envelope", () => {
    const { pi, handlers } = fakePi();
    askdiandianExtension(pi);
    const result = run(handlers, "message_end", {
      message: { role: "assistant", stopReason: "error", provider: PROVIDER_ID, errorMessage: bearerMiss },
    });
    assert.match(result.message.errorMessage, /not authenticated/);
  });

  test("leaves a model-not-configured 400 alone", () => {
    const { pi, handlers } = fakePi();
    askdiandianExtension(pi);
    const raw = `400: ${RECORDED_BODIES.MODEL_NOT_CONFIGURED}`;
    const result = run(handlers, "message_end", {
      message: { role: "assistant", stopReason: "error", provider: PROVIDER_ID, errorMessage: raw },
    });
    assert.equal(result, undefined);
  });

  test("ignores other providers and non-error messages", () => {
    const { pi, handlers } = fakePi();
    askdiandianExtension(pi);
    assert.equal(
      run(handlers, "message_end", {
        message: { role: "assistant", stopReason: "error", provider: "openai", errorMessage: keyRefused },
      }),
      undefined,
    );
    assert.equal(
      run(handlers, "message_end", {
        message: { role: "assistant", stopReason: "stop", provider: PROVIDER_ID, errorMessage: keyRefused },
      }),
      undefined,
    );
    assert.equal(
      run(handlers, "message_end", {
        message: { role: "user", stopReason: "error", provider: PROVIDER_ID, errorMessage: keyRefused },
      }),
      undefined,
    );
  });
});

describe("turn_end persistent help", () => {
  const keyRefused = `403: ${RECORDED_BODIES.KEY_NOT_ALLOWED}`;

  test("appends one deduped entry, and a re-emit after message_end still classifies", () => {
    const { pi, handlers } = fakePi();
    askdiandianExtension(pi);

    const first = runTurn(handlers, keyRefused);
    assert.equal(first.turnResult.entries.length, 1);
    assert.equal(first.turnResult.entries[0].customType, "askdiandian-auth-help");
    assert.match(first.turnResult.entries[0].content, /api-key/);

    const deduped = run(
      handlers,
      "turn_end",
      { outcome: "error", message: first.message, entries: [{ customType: "askdiandian-auth-help" }] },
      { hasUI: true },
    );
    assert.equal(deduped, undefined);
  });

  test("stays silent in print mode so `pi -p` still prints the error (P23)", () => {
    const { pi, handlers } = fakePi();
    askdiandianExtension(pi);
    const { turnResult } = runTurn(handlers, keyRefused, { hasUI: false });
    assert.equal(turnResult, undefined);
  });

  test("a successful turn produces no entry", () => {
    const { pi, handlers } = fakePi();
    askdiandianExtension(pi);
    const result = run(
      handlers,
      "turn_end",
      { outcome: "success", message: { role: "assistant", stopReason: "stop", provider: PROVIDER_ID }, entries: [] },
      { hasUI: true },
    );
    assert.equal(result, undefined);
  });
});

describe("rewriteFor export", () => {
  test("is undefined for non-ours messages and stable (unchanged) for already-clarified ones", () => {
    assert.equal(rewriteFor({ role: "assistant", stopReason: "error", provider: "openai", errorMessage: "x" }), undefined);
    const out = rewriteFor({ role: "assistant", stopReason: "error", provider: PROVIDER_ID, errorMessage: `401: ${RECORDED_BODIES.MISSING_KEY}` });
    assert.ok(out);
    // After message_end replaced the stored message in place, turn_end must
    // still get the clarified text (not undefined) to build the TUI entry.
    assert.equal(rewriteFor({ role: "assistant", stopReason: "error", provider: PROVIDER_ID, errorMessage: out }), out);
  });
});
