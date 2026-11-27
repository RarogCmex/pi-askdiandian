/**
 * Live harness for the askdiandian (Dots) plugin. Run explicitly
 * (`npm run live`), never as part of `npm test`.
 *
 * Cost discipline — every check names its class and the ledger itemizes it:
 *
 *   free by construction   pre-inference rejections: key oracle (impossible id →
 *                          400 model_not_configured), garbage-key 403, no-key 401,
 *                          Bearer-only 404 envelope, stream:true 404.
 *   free by trial note     accepted generations bounded to max_tokens <= 8 on the
 *                          only id (dots3-note-prev). The shipped docs bundle says
 *                          the trial is not billed ("暂不收费"); the provider returns
 *                          no cost field, so spend is published as $0 with the
 *                          derived list-price upper bound itemized per call.
 *   spent                  nothing else. No oversized prompt, no tool-call
 *                          generation, no top-up.
 *
 * Keys come from ./secret.env (KEY1..KEYn) or ASKDIANDIAN_API_KEY. Raw keys are
 * never printed or written; the ledger stores sha256/12 fingerprints only.
 * Pacing is 60 s between calls: a 10 s/call run triggered a TPM-burst 429 storm
 * on 2026-11-26; 60–90 s produced none.
 *
 * Usage:
 *   npm run live           # the checks below
 *   npm run live -- --json # machine-readable summary on stdout
 */

import { createHash } from "node:crypto";
import { readFileSync, appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { CATALOG_BY_ID } from "../catalog.ts";
import { DEFAULT_BASE_URL, PROVIDER_ID } from "../models.ts";

const LEDGER_PATH =
  process.env.ASKDIANDIAN_LEDGER ??
  fileURLToPath(
    new URL("../../../../research/providers/askdiandian/raw/build-ledger.json", import.meta.url),
  );

const PACING_MS = 60_000;

interface LedgerRow {
  id: string;
  ts: string;
  key_sha256_12: string;
  url: string;
  model: string | null;
  max_tokens: number | null;
  cost_class: "free-construction" | "free-trial-id";
  http: number | null;
  expected: string;
  ok: boolean;
  detail: string;
  usage: Record<string, number | null>;
  billed: boolean;
}

const rows: LedgerRow[] = [];
let failures = 0;
let acceptedCalls = 0;

function args(): Set<string> {
  return new Set(process.argv.slice(2).map((arg) => arg.replace(/^--/, "")));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fingerprint(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 12);
}

/** Parse KEY1..KEYn (and ignore anything else) without echoing values. */
function loadKeys(): string[] {
  const keys: string[] = [];
  const push = (key: string | undefined) => {
    const trimmed = key?.trim();
    if (trimmed && !keys.includes(trimmed)) keys.push(trimmed);
  };
  push(process.env.ASKDIANDIAN_API_KEY);
  try {
    const text = readFileSync(fileURLToPath(new URL("../secret.env", import.meta.url)), "utf8");
    const vars = new Map<string, string>();
    for (const line of text.split(/\r?\n/)) {
      const match = /^([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line.trim());
      if (match) vars.set(match[1], match[2].replace(/^["']|["']$/g, ""));
    }
    for (let n = 1; n <= 99; n++) push(vars.get(`KEY${n}`));
    const base = vars.get("BASE_URL")?.trim().replace(/\/+$/, "");
    if (base) process.env.ASKDIANDIAN_BASE_URL = base;
  } catch {
    /* no secret.env — env vars still work */
  }
  return keys;
}

interface Response {
  status: number;
  headers: Headers;
  text: string;
}

/**
 * POST with the credential in the custom `api-key` header only — never
 * `Authorization: Bearer`, which this host refuses (k09) or ignores (a01).
 */
async function call(
  baseUrl: string,
  key: string | null,
  path: string,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json", ...extraHeaders };
  if (key !== null) headers["api-key"] = key;
  const response = await fetch(`${baseUrl}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  return { status: response.status, headers: response.headers, text: await response.text() };
}

async function get(baseUrl: string, path: string, key: string | null = null): Promise<Response> {
  const headers: Record<string, string> = {};
  if (key !== null) headers["api-key"] = key;
  const response = await fetch(`${baseUrl}${path}`, { headers });
  return { status: response.status, headers: response.headers, text: await response.text() };
}

/** Retry the transient 404-envelope/429 noise measured on 2026-11-26, paced. */
async function withRetry(fn: () => Promise<Response>, id: string): Promise<Response> {
  let last = await fn();
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (last.status !== 404 && last.status !== 429) return last;
    const delay = last.status === 429 ? 120_000 : 30_000;
    console.log(`  [${last.status}] ${id}: retry ${attempt}/3 after ${delay / 1000}s`);
    await sleep(delay);
    last = await fn();
  }
  return last;
}

function record(row: Omit<LedgerRow, "ts" | "key_sha256_12"> & { key: string }): void {
  const { key, ...rest } = row;
  rows.push({ ...rest, key_sha256_12: fingerprint(key), ts: new Date().toISOString() });
}

function report(name: string, ok: boolean, detail: string): void {
  if (!ok) failures++;
  console.log(`${ok ? "[PASS]" : "[FAIL]"} ${name}`);
  if (detail) console.log(`       ${detail}`);
}

function parseJSON(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function errorType(text: string): string | null {
  return parseJSON(text)?.error_type ?? null;
}

function usageFrom(text: string): Record<string, number | null> {
  const usage = parseJSON(text)?.usage ?? {};
  return {
    prompt_tokens: usage.prompt_tokens ?? null,
    completion_tokens: usage.completion_tokens ?? null,
    total_tokens: usage.total_tokens ?? null,
  };
}

const IMPOSSIBLE_ID = "__pi_askdiandian_probe_nonexistent__";

async function main(): Promise<void> {
  const flags = args();
  const baseUrl = (process.env.ASKDIANDIAN_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  const keys = loadKeys();
  if (keys.length === 0) {
    throw new Error("no keys: set ASKDIANDIAN_API_KEY or provide ./secret.env (KEY1..KEYn)");
  }
  const key = keys[0];
  const id = [...CATALOG_BY_ID.keys()][0];

  console.log("askdiandian live harness — spend target $0.00");
  console.log(`host: ${baseUrl}`);
  console.log(`keys: ${keys.length} loaded, primary sha256/12=${fingerprint(key)} (${keys.map(fingerprint).join(", ")})`);
  console.log(`ledger: ${LEDGER_PATH}\n`);

  // A. Key oracle per key: an impossible id with a valid key answers the
  //    model middleware (400 model_not_configured = key accepted); a garbage
  //    key answers 403 before any body validation. Free by construction.
  for (const [index, k] of keys.entries()) {
    const response = await withRetry(
      () => call(baseUrl, k, "/chat/completions", { model: IMPOSSIBLE_ID, messages: [{ role: "user", content: "x" }], max_tokens: 1 }),
      `A-key-oracle-KEY${index + 1}`,
    );
    const ok = response.status === 400 && errorType(response.text) === "gateway.model_not_configured";
    record({
      id: `A-key-oracle-KEY${index + 1}`,
      key: k,
      url: `${baseUrl}/chat/completions`,
      model: IMPOSSIBLE_ID,
      max_tokens: 1,
      cost_class: "free-construction",
      http: response.status,
      expected: "400 gateway.model_not_configured (key accepted)",
      ok,
      detail: `error_type=${errorType(response.text)}`,
      usage: {},
      billed: false,
    });
    report(`A key oracle KEY${index + 1} (${fingerprint(k)})`, ok, `HTTP ${response.status} ${errorType(response.text)}`);
    await sleep(PACING_MS);
  }

  // B. Auth negative controls: garbage api-key → 403; no key → 401; Bearer-only
  //    → 404 envelope. All free by construction.
  const negatives: Array<[string, string | null, Record<string, string> | null, number, string]> = [
    ["B-garbage-key", "ak_bogus_zzz", null, 403, "governance.dots_platform_key_not_allowed"],
    ["B-no-key", null, null, 401, "governance.missing_api_key"],
    ["B-bearer-only", null, { Authorization: `Bearer ${key}` }, 404, "provider.client_bad_request"],
  ];
  for (const [name, k, extra, wantStatus, wantType] of negatives) {
    const response = await withRetry(
      () => call(baseUrl, k, "/chat/completions", { model: id, messages: [{ role: "user", content: "x" }], max_tokens: 8 }, extra ?? {}),
      name,
    );
    const ok = response.status === wantStatus && errorType(response.text) === wantType;
    record({
      id: name,
      key: k ?? key,
      url: `${baseUrl}/chat/completions`,
      model: id,
      max_tokens: 8,
      cost_class: "free-construction",
      http: response.status,
      expected: `HTTP ${wantStatus} ${wantType}`,
      ok,
      detail: `error_type=${errorType(response.text)}`,
      usage: {},
      billed: false,
    });
    report(`${name}`, ok, `HTTP ${response.status} ${errorType(response.text)}`);
    await sleep(PACING_MS);
  }

  // C. Listing parity: the unauthenticated GET /v1/models must list every
  //    curated id (it is a catalog oracle, not a key oracle — g01–g07).
  {
    const response = await get(baseUrl, "/models");
    const ids: string[] = parseJSON(response.text)?.data?.map((entry: any) => entry.id) ?? [];
    const missing = [...CATALOG_BY_ID.keys()].filter((catalogId) => !ids.includes(catalogId));
    const ok = response.status === 200 && missing.length === 0;
    record({
      id: "C-listing",
      key,
      url: `${baseUrl}/models`,
      model: null,
      max_tokens: null,
      cost_class: "free-construction",
      http: response.status,
      expected: "200, all catalog ids present (no credential sent)",
      ok,
      detail: missing.length ? `missing: ${missing.join(",")}` : `${ids.length} ids listed`,
      usage: {},
      billed: false,
    });
    report("C listing parity (unauthenticated)", ok, `${ids.length} ids listed`);
    await sleep(PACING_MS);
  }

  // D. Bounded generation on the single id, thinking OFF so the 8-token budget
  //    yields visible content (with thinking on, all 8 tokens go to reasoning,
  //    finish_reason "length" — measured r01). Free by trial note, ledgered.
  {
    const response = await withRetry(
      () =>
        call(baseUrl, key, "/chat/completions", {
          model: id,
          messages: [{ role: "user", content: "Say OK" }],
          max_tokens: 8,
          chat_template_kwargs: { enable_thinking: false },
        }),
      "D-generation",
    );
    const body = parseJSON(response.text);
    const ok =
      response.status === 200 &&
      typeof body?.choices?.[0]?.message?.content === "string" &&
      typeof body?.usage?.prompt_tokens === "number";
    acceptedCalls++;
    record({
      id: "D-generation-thinking-off",
      key,
      url: `${baseUrl}/chat/completions`,
      model: id,
      max_tokens: 8,
      cost_class: "free-trial-id",
      http: response.status,
      expected: "200, visible content, usage present",
      ok,
      detail: `finish_reason=${body?.choices?.[0]?.finish_reason} content=${JSON.stringify(body?.choices?.[0]?.message?.content ?? null)} echoed_model=${body?.model}`,
      usage: usageFrom(response.text),
      billed: false,
    });
    report("D generation (max_tokens=8, thinking off)", ok, `HTTP ${response.status} content=${JSON.stringify(body?.choices?.[0]?.message?.content ?? null)}`);
    await sleep(PACING_MS);
  }

  // E. Thinking readout: default must produce reasoning_content; explicit off
  //    must not (measured r01/r03/m03). Both bounded to 8 tokens.
  for (const [label, kwargs, expectReasoning] of [
    ["default", undefined, true],
    ["enable_thinking:false", { enable_thinking: false }, false],
  ] as const) {
    const body0: Record<string, unknown> = {
      model: id,
      messages: [{ role: "user", content: "Say OK" }],
      max_tokens: 8,
    };
    if (kwargs) body0.chat_template_kwargs = kwargs;
    const response = await withRetry(() => call(baseUrl, key, "/chat/completions", body0), `E-thinking-${label}`);
    const message = parseJSON(response.text)?.choices?.[0]?.message ?? {};
    const hasReasoning = typeof message.reasoning_content === "string" && message.reasoning_content.length > 0;
    const ok = response.status === 200 && hasReasoning === expectReasoning;
    acceptedCalls++;
    record({
      id: `E-thinking-${label}`,
      key,
      url: `${baseUrl}/chat/completions`,
      model: id,
      max_tokens: 8,
      cost_class: "free-trial-id",
      http: response.status,
      expected: `reasoning_content ${expectReasoning ? "present" : "absent"}`,
      ok,
      detail: `reasoning=${hasReasoning} finish_reason=${parseJSON(response.text)?.choices?.[0]?.finish_reason}`,
      usage: usageFrom(response.text),
      billed: false,
    });
    report(`E thinking ${label}`, ok, `reasoning_content=${hasReasoning}`);
    await sleep(PACING_MS);
  }

  // F. stream:true is rejected on this host (st01, 2/2) — a free rejection
  //    that pins the README caveat "prefer non-streaming".
  {
    const response = await withRetry(
      () => call(baseUrl, key, "/chat/completions", { model: id, messages: [{ role: "user", content: "x" }], max_tokens: 8, stream: true }),
      "F-stream",
    );
    const ok = response.status === 404 && errorType(response.text) === "provider.client_bad_request";
    record({
      id: "F-stream-rejected",
      key,
      url: `${baseUrl}/chat/completions`,
      model: id,
      max_tokens: 8,
      cost_class: "free-construction",
      http: response.status,
      expected: "404 provider.client_bad_request (stream rejected)",
      ok,
      detail: `error_type=${errorType(response.text)}`,
      usage: {},
      billed: false,
    });
    report("F stream:true rejected", ok, `HTTP ${response.status} ${errorType(response.text)}`);
  }

  const totalInput = rows.reduce((sum, row) => sum + (row.usage.prompt_tokens ?? 0), 0);
  const totalOutput = rows.reduce((sum, row) => sum + (row.usage.completion_tokens ?? 0), 0);
  const summary = {
    run_date: new Date().toISOString(),
    provider: PROVIDER_ID,
    plugin: "@rarogcmex/pi-askdiandian",
    host: baseUrl,
    rows: rows.length,
    failures,
    accepted_calls: acceptedCalls,
    accepted_usage: { input: totalInput, output: totalOutput },
    spend_reported_usd: 0,
    spend_derived_list_price_usd: +((totalInput / 1e6) * 0.14 + (totalOutput / 1e6) * 0.28).toFixed(8),
    basis:
      "every accepted call was bounded to max_tokens<=8 on the only catalog id during the documented free trial (暂不收费); " +
      "the provider returns no cost field, so spend is published as $0 with the list-price upper bound derived here; " +
      "all other probes were pre-inference rejections",
    rows_detail: rows,
  };

  try {
    mkdirSync(dirname(LEDGER_PATH), { recursive: true });
    appendFileSync(LEDGER_PATH, `${JSON.stringify(summary)}\n`);
    console.log(`\nledger appended: ${LEDGER_PATH}`);
  } catch (error) {
    console.log(`\nledger NOT written (${(error as Error).message})`);
  }

  console.log(
    `\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`} · ` +
      `${rows.length} ledgered calls · ${acceptedCalls} accepted bounded generations · spend $0.00`,
  );
  if (flags.has("json")) console.log(JSON.stringify(summary, null, 2));
  process.exitCode = failures === 0 ? 0 : 1;
}

await main();
