/**
 * Catalog → pi Model conversion: compat flags, thinking metadata, published
 * zero prices, and the conservative shape handed to ids the live overlay
 * discovers.
 */

import assert from "node:assert/strict";
import test, { describe } from "node:test";
import { clampThinkingLevel, getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { CATALOG_BY_ID } from "../catalog.ts";
import {
  buildModels,
  CHAT_COMPAT,
  DEFAULT_BASE_URL,
  entryToModel,
  isCredentialRefusal,
  NO_KEY_MESSAGE,
  NO_KEY_MESSAGE_PREFIX,
  PROVIDER_ID,
  PUBLISHED_COST,
  UNKNOWN_MODEL_DEFAULTS,
  unknownModelToModel,
} from "../models.ts";

describe("the curated model", () => {
  const model = entryToModel(CATALOG_BY_ID.get("dots3-note-prev")!, DEFAULT_BASE_URL);

  test("registers under its own id, provider, host and api", () => {
    assert.equal(model.id, "dots3-note-prev");
    assert.equal(model.provider, "askdiandian");
    assert.equal(PROVIDER_ID, "askdiandian");
    assert.equal(model.api, "openai-completions");
    assert.equal(model.baseUrl, "https://note3-prev-api.askdiandian.com/v1");
  });

  test("publishes the documented window and the reserve cap", () => {
    assert.equal(model.contextWindow, 524_288);
    assert.equal(model.maxTokens, 32_768);
  });

  test("publishes zero prices while the free trial holds (never an invented rate)", () => {
    assert.deepEqual(model.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
    assert.deepEqual(PUBLISHED_COST, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
  });

  test("advertises text+image in, text reasoning-capable out", () => {
    assert.deepEqual(model.input, ["text", "image"]);
    assert.equal(model.reasoning, true);
  });

  test("buildModels converts the whole catalog", () => {
    const models = buildModels(DEFAULT_BASE_URL);
    assert.equal(models.length, 1);
    assert.equal(models[0].id, "dots3-note-prev");
  });
});

describe("request-shape compat flags", () => {
  test("pin the measured/documented flags on every model", () => {
    for (const model of buildModels(DEFAULT_BASE_URL)) {
      assert.deepEqual(model.compat, { ...CHAT_COMPAT }, model.id);
    }
    assert.equal(CHAT_COMPAT.maxTokensField, "max_tokens");
    assert.equal(CHAT_COMPAT.thinkingFormat, "chat-template");
    assert.deepEqual(CHAT_COMPAT.chatTemplateKwargs, {
      enable_thinking: { $var: "thinking.enabled" },
    });
    assert.equal(CHAT_COMPAT.supportsReasoningEffort, false);
    assert.equal(CHAT_COMPAT.supportsDeveloperRole, false);
    assert.equal(CHAT_COMPAT.supportsStore, false);
    assert.equal(CHAT_COMPAT.supportsLongCacheRetention, false);
    assert.equal(CHAT_COMPAT.supportsStrictMode, false);
    assert.equal(CHAT_COMPAT.supportsUsageInStreaming, true);
    assert.equal(CHAT_COMPAT.supportsFinishReason, true);
  });
});

describe("thinking metadata", () => {
  const model = entryToModel(CATALOG_BY_ID.get("dots3-note-prev")!, DEFAULT_BASE_URL);

  test("every pi level stays selectable, including off", () => {
    assert.deepEqual(getSupportedThinkingLevels(model), [
      "off",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
  });

  test("off never clamps upward (which would bill disabled thinking)", () => {
    assert.equal(clampThinkingLevel(model, "off"), "off");
    assert.equal(clampThinkingLevel(model, "max"), "max");
  });
});

describe("the local no-credential refusal", () => {
  test("is recognised by pi-ai's own opening words", () => {
    // pi-ai's getClientApiKey throws `No API key for provider: <id>` before
    // any header hook could run.
    assert.equal(NO_KEY_MESSAGE_PREFIX, "No API key for provider");
    assert.ok(isCredentialRefusal(`No API key for provider: ${PROVIDER_ID}`));
    assert.ok(isCredentialRefusal(NO_KEY_MESSAGE));
    assert.equal(isCredentialRefusal("403: whatever"), false);
    assert.equal(isCredentialRefusal(undefined), false);
    assert.match(NO_KEY_MESSAGE, /\/login askdiandian/);
    assert.match(NO_KEY_MESSAGE, /ASKDIANDIAN_API_KEY/);
    assert.match(NO_KEY_MESSAGE, /api-key/);
  });
});

describe("unknown ids from discovery", () => {
  test("get the small safe floor and no thinking control (pitfalls T27)", () => {
    const mystery = unknownModelToModel("some-future-id", DEFAULT_BASE_URL);
    assert.equal(mystery.id, "some-future-id");
    assert.equal(mystery.provider, PROVIDER_ID);
    assert.equal(mystery.api, "openai-completions");
    assert.equal(mystery.contextWindow, UNKNOWN_MODEL_DEFAULTS.contextWindow);
    assert.equal(mystery.maxTokens, UNKNOWN_MODEL_DEFAULTS.maxTokens);
    assert.equal(UNKNOWN_MODEL_DEFAULTS.contextWindow, 32_768);
    assert.equal(UNKNOWN_MODEL_DEFAULTS.maxTokens, 4_096);
    assert.equal(mystery.reasoning, false);
    assert.equal(mystery.thinkingLevelMap, undefined);
    assert.deepEqual(mystery.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
    assert.deepEqual(mystery.input, ["text"]);
    // The compat table is shared: an unknown id still must not get store/developer.
    assert.deepEqual(mystery.compat, { ...CHAT_COMPAT });
  });
});
