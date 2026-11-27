/**
 * Catalog invariants and data provenance.
 *
 * The catalog is the source of truth for every number pi shows, so a
 * hand-edited row that breaks a rule (a cap above the window, a zero price
 * with no note, a level map that leaks an internal name) must fail here
 * rather than at runtime against the gateway.
 */

import assert from "node:assert/strict";
import test, { describe } from "node:test";
import { CATALOG, CATALOG_BY_ID, CHAT_TEMPLATE_THINKING, MAX_TOKENS_RESERVE } from "../catalog.ts";

describe("catalog shape", () => {
  test("registers exactly the one live chat id, uniquely", () => {
    // GET /v1/models (unauthenticated) lists exactly this id (p01–p04, g01–g07).
    assert.deepEqual(
      CATALOG.map((entry) => entry.id),
      ["dots3-note-prev"],
    );
    assert.equal(CATALOG_BY_ID.size, CATALOG.length, "duplicate model id");
  });

  test("windows are positive and the output reserve never exceeds the window", () => {
    for (const entry of CATALOG) {
      assert.ok(entry.contextWindow > 0, `${entry.id} contextWindow`);
      assert.ok(entry.maxTokens > 0, `${entry.id} maxTokens`);
      assert.ok(
        entry.maxTokens <= entry.contextWindow,
        `${entry.id}: maxTokens ${entry.maxTokens} > contextWindow ${entry.contextWindow}`,
      );
      assert.ok(entry.name.length > 0, `${entry.id} has no display name`);
      assert.deepEqual(entry.input, ["text", "image"], `${entry.id} input modalities`);
      assert.equal(entry.thinking.kind, "chat-template", `${entry.id} thinking world`);
    }
  });
});

describe("measured/documented numbers are pinned to their probe", () => {
  const entry = CATALOG_BY_ID.get("dots3-note-prev")!;

  test("the window is the documented 512K, not a measured enforcement", () => {
    // Docs bundle: input + max_tokens <= 524_288. The cap oracle is dead on
    // this host (c01/r06–r08 answer a generic 400 naming no ceiling), so the
    // documented number is published and marked as such in the header.
    assert.equal(entry.contextWindow, 524_288);
  });

  test("maxTokens is a reserve of the shared window, not an advertised cap", () => {
    assert.equal(MAX_TOKENS_RESERVE, 32_768);
    assert.equal(entry.maxTokens, MAX_TOKENS_RESERVE);
    assert.ok(entry.maxTokens < entry.contextWindow);
  });

  test("list price is the documented $0.14/$0.28 per 1M, with the free-trial note", () => {
    assert.deepEqual(entry.usd, { input: 0.14, output: 0.28 });
    assert.match(entry.priceNote, /0\.14/);
    assert.match(entry.priceNote, /0\.28/);
    // The shipped docs bundle carries the free-trial wording verbatim.
    assert.match(entry.priceNote, /暂不收费/);
  });
});

describe("thinking level map", () => {
  test("off maps to the literal \"off\" so it can never reach the wire", () => {
    // A false here would be inlined as enable_thinking:false on EVERY level;
    // the string "off" is an unsupported map value that is only read when a
    // level is set, and streamSimple maps level "off" to reasoningEffort
    // undefined, which $var:"thinking.enabled" resolves to false.
    assert.equal(CHAT_TEMPLATE_THINKING.off, "off");
  });

  test("every non-off level maps to \"true\" (only the max tier exists, r05)", () => {
    for (const level of ["minimal", "low", "medium", "high", "xhigh", "max"] as const) {
      assert.equal(CHAT_TEMPLATE_THINKING[level], "true", level);
    }
  });

  test("no pi-internal level name is ever a map value", () => {
    for (const [level, rawValue] of Object.entries(CHAT_TEMPLATE_THINKING)) {
      assert.equal(typeof rawValue, "string", level);
      const value = rawValue as string;
      assert.ok(
        !["minimal", "low", "medium", "high", "xhigh", "max"].includes(value),
        `${level} maps to the internal name ${value}`,
      );
    }
    // Indexing by the literal union, not a bare string.
    assert.equal(CHAT_TEMPLATE_THINKING["low" as const], "true");
  });
});
