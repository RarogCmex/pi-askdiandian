/**
 * The api-key header seam: pure functions, no pi imports. The gateway reads
 * exactly one credential header (measured 2026-11-26: Bearer-only → 404
 * envelope a01; valid key + Bearer → 403 k09), so the rename in
 * index.ts's before_provider_headers hook is a correctness fix, not a style.
 */

import assert from "node:assert/strict";
import test, { describe } from "node:test";
import {
  applyKeyHeader,
  authHelpEntry,
  bearerToken,
  hasBearerHeader,
  isBearerHeader,
  KEY_HEADER,
  keyHeaderValue,
} from "../transport.ts";

describe("header names", () => {
  test("the gateway's header is api-key, never Authorization", () => {
    assert.equal(KEY_HEADER, "api-key");
    assert.equal(isBearerHeader("Authorization"), true);
    assert.equal(isBearerHeader("authorization"), true);
    assert.equal(isBearerHeader("CF-AIG-Authorization"), true);
    assert.equal(isBearerHeader("api-key"), false);
    assert.equal(isBearerHeader("content-type"), false);
  });
});

describe("bearerToken", () => {
  test("strips the Bearer scheme case-insensitively", () => {
    assert.equal(bearerToken("Bearer ak_x"), "ak_x");
    assert.equal(bearerToken("bearer  ak_x "), "ak_x");
    assert.equal(bearerToken("ak_x"), "ak_x");
    assert.equal(bearerToken("   "), undefined);
    assert.equal(bearerToken("Bearer   "), undefined);
    assert.equal(bearerToken(null), undefined);
    assert.equal(bearerToken(undefined), undefined);
  });
});

describe("keyHeaderValue / hasBearerHeader", () => {
  test("finds an existing api-key case-insensitively", () => {
    assert.equal(keyHeaderValue({ "API-Key": " ak_1 " }), "ak_1");
    assert.equal(keyHeaderValue({ "api-key": "  " }), undefined);
    assert.equal(keyHeaderValue({ authorization: "Bearer ak_1" }), undefined);
    assert.equal(hasBearerHeader({ Authorization: "Bearer ak_1" }), true);
    assert.equal(hasBearerHeader({ "api-key": "ak_1" }), false);
  });
});

describe("applyKeyHeader", () => {
  test("moves a Bearer credential onto api-key and drops the bearer headers", () => {
    const out = applyKeyHeader({ Authorization: "Bearer ak_1", "content-type": "application/json" });
    assert.deepEqual(out, { "content-type": "application/json", "api-key": "ak_1" });
  });

  test("an existing api-key wins over the bearer value", () => {
    const out = applyKeyHeader({ Authorization: "Bearer ak_wrong", "api-key": "ak_right" });
    assert.deepEqual(out, { "api-key": "ak_right" });
  });

  test("keeps the caller's api-key casing when one is already present", () => {
    const out = applyKeyHeader({ Authorization: "Bearer ak_1", "API-Key": "ak_right" });
    assert.deepEqual(out, { "API-Key": "ak_right" });
  });

  test("returns undefined when there is nothing to move (caller keeps the original)", () => {
    assert.equal(applyKeyHeader({}), undefined);
    assert.equal(applyKeyHeader({ "content-type": "application/json" }), undefined);
    assert.equal(applyKeyHeader({ Authorization: "Bearer  " }), undefined);
    // No bearer header and no token: no change needed.
    assert.equal(applyKeyHeader({ "api-key": "ak_1" }), undefined);
  });
});

describe("authHelpEntry", () => {
  test("builds the deduped TUI custom_message", () => {
    const entry = authHelpEntry("clarified text");
    assert.equal(entry.type, "custom_message");
    assert.equal(entry.customType, "askdiandian-auth-help");
    assert.equal(entry.display, true);
    assert.match(entry.content, /clarified text/);
    assert.match(entry.content, /api-key/);
  });
});
