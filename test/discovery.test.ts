/**
 * Discovery overlay: parse the recorded listing, keep the overlay additive
 * and unknowns-only, and prove the fetch never throws (the unauthenticated
 * GET /v1/models is a catalog oracle, not a key oracle — g01–g07).
 */

import assert from "node:assert/strict";
import test, { describe, afterEach } from "node:test";
import type { RefreshModelsContext } from "@earendil-works/pi-ai";
import { RECORDED_BODIES } from "./fixtures.ts";
import { buildOverlay, fetchAskdiandianModels, isKnownId, parseListing, selectOverlayIds } from "../discovery.ts";
import { DEFAULT_BASE_URL, PROVIDER_ID } from "../models.ts";

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

function makeContext(overrides: Partial<RefreshModelsContext> = {}): RefreshModelsContext {
  return {
    allowNetwork: true,
    signal: new AbortController().signal,
    publish: async () => true,
    ...overrides,
  } as RefreshModelsContext;
}

describe("parseListing", () => {
  test("reads the exact recorded listing", () => {
    assert.deepEqual(parseListing(JSON.parse(RECORDED_BODIES.MODELS_LISTING)), [
      { id: "dots3-note-prev", ownedBy: "system" },
    ]);
  });

  test("trims ids and survives malformed payloads (dedupe happens in selectOverlayIds)", () => {
    const payload = (data: unknown) => ({ data });
    assert.deepEqual(parseListing(payload([{ id: "a" }, { id: " a " }])), [
      { id: "a", ownedBy: undefined },
      { id: "a", ownedBy: undefined },
    ]);
    assert.deepEqual(selectOverlayIds(parseListing(payload([{ id: "a" }, { id: " a " }]))), [
      { id: "a", ownedBy: undefined },
    ]);
    assert.deepEqual(parseListing(null), []);
    assert.deepEqual(parseListing({}), []);
    assert.deepEqual(parseListing({ data: "nope" }), []);
    assert.deepEqual(parseListing({ data: [null, 1, {}, { id: "" }, { id: "  " }] }), []);
  });
});

describe("the overlay is additive and unknowns-only", () => {
  test("the current listing produces no overlay: the only id is curated", () => {
    const overlay = buildOverlay(parseListing(JSON.parse(RECORDED_BODIES.MODELS_LISTING)), DEFAULT_BASE_URL);
    assert.deepEqual(overlay, []);
  });

  test("an unknown id is added with the conservative defaults and zero cost", () => {
    const rows = selectOverlayIds([
      { id: "dots3-note-prev", ownedBy: "system" },
      { id: "dots4-future", ownedBy: "system" },
      { id: " dots4-future " },
    ]);
    assert.deepEqual(rows, [{ id: "dots4-future", ownedBy: "system" }]);
    assert.equal(isKnownId("dots3-note-prev"), true);
    assert.equal(isKnownId("dots4-future"), false);

    const overlay = buildOverlay(rows, DEFAULT_BASE_URL);
    assert.equal(overlay.length, 1);
    assert.equal(overlay[0].id, "dots4-future");
    assert.equal(overlay[0].provider, PROVIDER_ID);
    assert.equal(overlay[0].reasoning, false);
    assert.deepEqual(overlay[0].cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
  });
});

describe("fetchAskdiandianModels", () => {
  test("GETs the listing without a credential and overlays unknowns only", async () => {
    let seen: { url: string; headers: unknown } | undefined;
    globalThis.fetch = (async (input: any, init: any) => {
      seen = { url: String(input), headers: init?.headers ?? null };
      return new Response(
        JSON.stringify({ data: [{ id: "dots3-note-prev", owned_by: "system" }, { id: "dots4-future" }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const models = await fetchAskdiandianModels(DEFAULT_BASE_URL, makeContext());
    assert.deepEqual(models.map((m) => m.id), ["dots4-future"]);
    assert.equal(seen?.url, "https://note3-prev-api.askdiandian.com/v1/models");
    // Unauthenticated by measurement (g01–g07): no Authorization/api-key is sent.
    assert.equal(seen?.headers, null);
  });

  test("is inert without network permission or on an aborted signal", async () => {
    globalThis.fetch = (async () => {
      throw new Error("must not be called");
    }) as unknown as typeof fetch;
    assert.deepEqual(await fetchAskdiandianModels(DEFAULT_BASE_URL, makeContext({ allowNetwork: false })), []);
    const aborted = new AbortController();
    aborted.abort();
    assert.deepEqual(
      await fetchAskdiandianModels(DEFAULT_BASE_URL, makeContext({ signal: aborted.signal })),
      [],
    );
  });

  test("never throws — a failed listing degrades to the curated baseline", async () => {
    globalThis.fetch = (async () => new Response("nope", { status: 401 })) as unknown as typeof fetch;
    assert.deepEqual(await fetchAskdiandianModels(DEFAULT_BASE_URL, makeContext()), []);

    globalThis.fetch = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    assert.deepEqual(await fetchAskdiandianModels(DEFAULT_BASE_URL, makeContext()), []);

    globalThis.fetch = (async () => new Response("not json", { status: 200 })) as unknown as typeof fetch;
    assert.deepEqual(await fetchAskdiandianModels(DEFAULT_BASE_URL, makeContext()), []);
  });
});
