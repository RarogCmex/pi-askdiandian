/**
 * Wire-format tests.
 *
 * These drive pi's real `openai-completions` adapter — the same
 * `openAICompletionsApi()` `index.ts` registers — and capture the request
 * body and headers through `onPayload` + a throwing `fetch`. Nothing touches
 * the network.
 *
 * This is the test that matters most: every compat flag in models.ts exists
 * to change these bytes, and a wrong guess fails only at runtime against the
 * gateway. It also documents *why* the before_provider_headers hook exists:
 * the raw SDK output below carries `authorization: Bearer …`, which this
 * host refuses (k09/a01) — the hook renames it to `api-key`.
 */

import assert from "node:assert/strict";
import test, { describe, afterEach } from "node:test";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import type {
  Context,
  Model,
  ModelThinkingLevel,
  ThinkingLevel,
  Tool,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai";
// pi 1.5.0+ no longer re-exports TypeBox; the builder comes from the host's
// bundled package directly (see scripts/link-pi.mjs).
import { Type } from "typebox";
import { CATALOG } from "../catalog.ts";
import { buildModels, DEFAULT_BASE_URL } from "../models.ts";

const api = openAICompletionsApi();

const weatherTool: Tool = {
  name: "get_weather",
  description: "Look up the weather for a city.",
  parameters: Type.Object({ city: Type.String({ description: "City name" }) }),
};

const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

let requestedUrl: string | undefined;
let requestedHeaders: Record<string, string> | undefined;

afterEach(() => {
  requestedUrl = undefined;
  requestedHeaders = undefined;
});

function context(overrides: Partial<Context> = {}): TranscriptContext {
  return normalizeContext({
    systemPrompt: "You are pi, a coding agent.",
    messages: [{ role: "user", content: "Say hi.", timestamp: Date.now() }],
    ...overrides,
  });
}

async function capture(
  target: Model<"openai-completions">,
  options: {
    // ModelThinkingLevel includes "off"; the stream option's type does not
    // (pi 1.1.0), so the call site casts — at runtime "off" is handled.
    reasoning?: ModelThinkingLevel;
    maxTokens?: number;
    tools?: Tool[];
    messages?: TranscriptContext["messages"];
  } = {},
): Promise<Record<string, any>> {
  let payload: Record<string, any> | undefined;
  const blocked = new Error("network blocked by test");
  const transcript = options.messages
    ? normalizeContext({ systemPrompt: "You are pi, a coding agent.", messages: options.messages })
    : context({ tools: options.tools });

  const stream = api.streamSimple(target, transcript, {
    apiKey: "ak_test",
    reasoning: options.reasoning as ThinkingLevel | undefined,
    maxTokens: options.maxTokens ?? 2048,
    onPayload: (body) => {
      payload = body as Record<string, any>;
    },
    fetch: ((url: any, init: any) => {
      requestedUrl = String(url);
      requestedHeaders =
        init?.headers instanceof Headers ? Object.fromEntries(init.headers.entries()) : init?.headers;
      throw blocked;
    }) as unknown as typeof fetch,
  });

  for await (const event of stream) {
    if (event.type === "error" || event.type === "done") break;
  }

  assert.ok(payload, "adapter never built a request payload");
  // pi assigns several fields the literal value `undefined`; JSON round-trip so
  // `key in body` cannot lie about the wire bytes.
  return JSON.parse(JSON.stringify(payload));
}

describe("request shape of the one catalog model", () => {
  const model = buildModels(DEFAULT_BASE_URL)[0];

  test("posts to /v1/chat/completions on the documented host", async () => {
    await capture(model);
    assert.equal(requestedUrl, "https://note3-prev-api.askdiandian.com/v1/chat/completions");
  });

  test("the raw SDK output carries Authorization: Bearer — the hook's raison d'être", async () => {
    await capture(model);
    // Measured against this host: Bearer is not read (a01) and fails next to
    // a valid key (k09). index.ts renames it to api-key in
    // before_provider_headers; entry.test.ts drives that hook.
    assert.equal(requestedHeaders?.["authorization"], "Bearer ak_test");
    assert.equal(requestedHeaders?.["api-key"], undefined);
  });

  test("uses max_tokens, not max_completion_tokens", async () => {
    const body = await capture(model, { maxTokens: 4096 });
    assert.equal(body.max_tokens, 4096);
    assert.equal("max_completion_tokens" in body, false);
  });

  test("never sends fields this gateway does not document", async () => {
    const body = await capture(model, { tools: [weatherTool] });
    for (const field of [
      "store",
      "prompt_cache_retention",
      "prompt_cache_key",
      "priority",
      "reasoning_effort",
      "developer",
    ]) {
      assert.equal(field in body, false, `${field} should not be sent`);
    }
  });

  test("asks for streaming usage so token accounting works", async () => {
    const body = await capture(model);
    assert.equal(body.stream, true);
    assert.deepEqual(body.stream_options, { include_usage: true });
  });

  test("uses the system role, not developer", async () => {
    const body = await capture(model);
    assert.equal(body.messages[0].role, "system");
    assert.equal(body.messages[0].content, "You are pi, a coding agent.");
    assert.equal(body.messages.some((m: any) => m.role === "developer"), false);
  });

  test("sends plain function tools without the strict flag", async () => {
    const body = await capture(model, { tools: [weatherTool] });
    assert.equal(body.tools.length, 1);
    const fn = body.tools[0].function;
    assert.equal(fn.name, "get_weather");
    assert.deepEqual(fn.parameters.properties.city, { type: "string", description: "City name" });
    assert.equal("strict" in fn, false);
  });

  test("passes an image part through as an image_url data URL (known caveat)", async () => {
    const body = await capture(model, {
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "What color?" },
            { type: "image", image: "AAAA", mimeType: "image/png" },
          ],
          timestamp: Date.now(),
        } as any,
      ],
    });
    const user = body.messages.find((m: any) => m.role === "user");
    assert.equal(Array.isArray(user.content), true);
    const image = user.content.find((p: any) => p.type === "image_url");
    assert.ok(image, "image part must become image_url");
    assert.match(image.image_url.url, /^data:image\/png;base64,/);
    // Measured 2026-11-26 (m03/w01/w02): inline base64 is unreliable on this
    // host — tiny payloads answer wrongly, >=16x16 are rejected. README
    // carries the caveat; the wire shape itself is pi's standard one.
  });
});

describe("the enable_thinking switch (chat_template_kwargs)", () => {
  const model = buildModels(DEFAULT_BASE_URL)[0];

  test("off sends enable_thinking:false, nested — never top-level", async () => {
    const body = await capture(model, { reasoning: "off" });
    assert.deepEqual(body.chat_template_kwargs, { enable_thinking: false });
    assert.equal("enable_thinking" in body, false, "the toggle is nested, not top-level");
  });

  test("every non-off level sends enable_thinking:true", async () => {
    for (const level of LEVELS.slice(1)) {
      const body = await capture(model, { reasoning: level });
      assert.deepEqual(body.chat_template_kwargs, { enable_thinking: true }, `${level} → on`);
    }
  });

  test("no pi-internal level name ever leaks to the wire", async () => {
    for (const level of LEVELS) {
      const body = await capture(model, { reasoning: level });
      for (const leaked of ["minimal", "xhigh", "reasoningEffort", "thinkingLevelMap"]) {
        assert.equal(body[leaked], undefined, `${level} leaked ${leaked}`);
      }
      assert.equal("reasoning_effort" in body, false);
    }
  });

  test("catalog-wide matrix: the model × all levels stay valid", async () => {
    assert.equal(CATALOG.length, 1);
    for (const entry of CATALOG) {
      const m = buildModels(DEFAULT_BASE_URL).find((x) => x.id === entry.id)!;
      for (const level of LEVELS) {
        const body = await capture(m, { reasoning: level });
        assert.deepEqual(
          body.chat_template_kwargs,
          { enable_thinking: level !== "off" },
          `${entry.id} at ${level}`,
        );
        assert.equal(body.stream, true);
        assert.equal(body.model, entry.id);
      }
    }
  });
});
