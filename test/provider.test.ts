/**
 * Provider assembly: base-url resolution, the zero-inference login probe,
 * auth resolution/trimming, catalog wiring and the injected adapter seam.
 * Everything here loads under plain Node — no pi runtime — which is the
 * property that makes the offline suite possible.
 */

import assert from "node:assert/strict";
import test, { describe, afterEach } from "node:test";
import type {
  AuthContext,
  ProviderAuthInteraction,
  ProviderStreams,
} from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai";
import { RECORDED_BODIES } from "./fixtures.ts";
import { DEFAULT_BASE_URL, PROVIDER_ID } from "../models.ts";
import {
  API_KEY_AUTH_NAME,
  API_KEY_ENV_VAR,
  askdiandianApiKeyAuth,
  BASE_URL_ENV_VAR,
  buildAskdiandianProvider,
  classifyProbeResponse,
  probeKey,
  PROBE_MODEL_ID,
  resolveBaseUrl,
} from "../provider.ts";

const unused: ProviderStreams = {
  stream: () => {
    throw new Error("not used");
  },
  streamSimple: () => {
    throw new Error("not used");
  },
};

function authContext(env: Record<string, string>): AuthContext {
  return {
    env: async (name: string) => env[name],
    fileExists: async () => false,
  };
}

function interaction(entered: string) {
  const notifications: { message: string; links?: readonly { url: string; label?: string }[] }[] = [];
  const ui: ProviderAuthInteraction & { notifications: typeof notifications } = {
    signal: new AbortController().signal,
    notifications,
    notify: (event) => {
      if (event.type === "info") notifications.push({ message: event.message, links: event.links });
    },
    prompt: async () => entered,
  };
  return ui;
}

describe("identity constants", () => {
  test("the provider id, env vars and auth name are distinct and stable", () => {
    assert.equal(PROVIDER_ID, "askdiandian");
    assert.equal(API_KEY_ENV_VAR, "ASKDIANDIAN_API_KEY");
    assert.equal(BASE_URL_ENV_VAR, "ASKDIANDIAN_BASE_URL");
    assert.equal(API_KEY_AUTH_NAME, "askdiandian (Dots) API key");
    assert.equal(DEFAULT_BASE_URL, "https://note3-prev-api.askdiandian.com/v1");
    assert.match(PROBE_MODEL_ID, /^__pi_askdiandian_probe_/);
  });
});

describe("resolveBaseUrl", () => {
  const real = process.env[BASE_URL_ENV_VAR];
  afterEach(() => {
    if (real === undefined) delete process.env[BASE_URL_ENV_VAR];
    else process.env[BASE_URL_ENV_VAR] = real;
  });

  test("defaults to the documented gateway endpoint", () => {
    assert.equal(resolveBaseUrl(() => undefined), DEFAULT_BASE_URL);
  });

  test("honours an override, trimmed and without trailing slashes", () => {
    assert.equal(
      resolveBaseUrl((n) => (n === BASE_URL_ENV_VAR ? "  https://mirror.example/v1///  " : undefined)),
      "https://mirror.example/v1",
    );
    assert.equal(resolveBaseUrl(() => "   "), DEFAULT_BASE_URL);
  });
});

describe("classifyProbeResponse — the impossible-model table, measured 2026-11-26", () => {
  test("400 model_not_configured means the key was accepted (k04/k06–k08)", () => {
    const r = classifyProbeResponse(400, RECORDED_BODIES.MODEL_NOT_CONFIGURED);
    assert.deepEqual(r, {
      accepted: true,
      rejected: false,
      status: 400,
      detail: RECORDED_BODIES.MODEL_NOT_CONFIGURED.slice(0, 300),
    });
  });

  test("401/403 mean the credential itself was refused (k02/k03/k05/k09)", () => {
    assert.deepEqual(classifyProbeResponse(403, RECORDED_BODIES.KEY_NOT_ALLOWED).rejected, true);
    assert.deepEqual(classifyProbeResponse(401, RECORDED_BODIES.MISSING_KEY).rejected, true);
    assert.deepEqual(classifyProbeResponse(403, RECORDED_BODIES.KEY_NOT_ALLOWED).accepted, false);
  });

  test("anything else is inconclusive, never a rejection", () => {
    const r = classifyProbeResponse(500, RECORDED_BODIES.UNKNOWN_500);
    assert.equal(r.accepted, false);
    assert.equal(r.rejected, false);
    assert.equal(r.status, 500);
  });
});

describe("probeKey", () => {
  test("sends only the api-key header — never Authorization — to the impossible id", async () => {
    let seen: { url: string; headers: Record<string, string>; body: any } | undefined;
    const fetchImpl = (async (url: any, init: any) => {
      seen = {
        url: String(url),
        headers: init?.headers ?? {},
        body: JSON.parse(init?.body),
      };
      return new Response(RECORDED_BODIES.MODEL_NOT_CONFIGURED, { status: 400 });
    }) as unknown as typeof fetch;

    const result = await probeKey(DEFAULT_BASE_URL, "  ak_test  ", fetchImpl);
    assert.equal(result.accepted, true);
    assert.equal(seen?.url, "https://note3-prev-api.askdiandian.com/v1/chat/completions");
    assert.equal(seen?.headers["api-key"], "ak_test", "key trimmed into api-key");
    assert.equal(seen?.headers["Authorization"], undefined, "no Bearer may be sent");
    assert.equal(seen?.body.model, PROBE_MODEL_ID);
    assert.equal(seen?.body.max_tokens, 1, "bounded: never a generatable probe");
  });

  test("a refused key is reported, and a network failure never throws", async () => {
    const refused = (async () => new Response(RECORDED_BODIES.KEY_NOT_ALLOWED, { status: 403 })) as unknown as typeof fetch;
    assert.equal((await probeKey(DEFAULT_BASE_URL, "ak_bad", refused)).rejected, true);

    const down = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const r = await probeKey(DEFAULT_BASE_URL, "ak_x", down);
    assert.equal(r.accepted, false);
    assert.equal(r.rejected, false);
    assert.equal(r.status, 0);
  });
});

describe("api key auth", () => {
  test("login trims the pasted key, links the docs and probes before saving", async () => {
    const seen: { headers: Record<string, string> }[] = [];
    const fetchImpl = (async (_url: any, init: any) => {
      seen.push({ headers: init?.headers ?? {} });
      return new Response(RECORDED_BODIES.MODEL_NOT_CONFIGURED, { status: 400 });
    }) as unknown as typeof fetch;

    const ui = interaction("  ak_new\n");
    const credential = await askdiandianApiKeyAuth({ fetchImpl }).login!(ui);
    assert.deepEqual(credential, { type: "api_key", key: "ak_new" });
    assert.equal(ui.notifications.length, 1);
    assert.equal(ui.notifications[0].links?.[0]?.url, "https://dots.ai/platform/docs");
    assert.equal(seen[0].headers["api-key"], "ak_new");
    assert.equal(seen[0].headers["Authorization"], undefined);
  });

  test("login rejects a refused key with the gateway's own detail", async () => {
    const fetchImpl = (async () => new Response(RECORDED_BODIES.KEY_NOT_ALLOWED, { status: 403 })) as unknown as typeof fetch;
    await assert.rejects(
      () => askdiandianApiKeyAuth({ fetchImpl }).login!(interaction("ak_bad")),
      /askdiandian rejected this key \(HTTP 403/,
    );
  });

  test("login saves the key when the probe is inconclusive (offline)", async () => {
    const fetchImpl = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    const ui = interaction("ak_x");
    const credential = await askdiandianApiKeyAuth({ fetchImpl }).login!(ui);
    assert.deepEqual(credential, { type: "api_key", key: "ak_x" });
    assert.ok(ui.notifications.some((n) => /Could not verify the key online/.test(n.message)));
  });

  test("login refuses an empty key and warns on a non-ak_ shape but saves anyway", async () => {
    const fetchImpl = (async () => new Response(RECORDED_BODIES.MODEL_NOT_CONFIGURED, { status: 400 })) as unknown as typeof fetch;
    await assert.rejects(
      () => askdiandianApiKeyAuth({ fetchImpl }).login!(interaction("   \n")),
      /No API key entered/,
    );
    const ui = interaction("sk_weird");
    await askdiandianApiKeyAuth({ fetchImpl }).login!(ui);
    assert.ok(ui.notifications.some((n) => /does not look like a Dots key/.test(n.message)));
  });

  test("resolve prefers the stored credential and trims it", async () => {
    const result = await askdiandianApiKeyAuth().resolve({
      ctx: authContext({ [API_KEY_ENV_VAR]: "sk_env" }),
      credential: { type: "api_key", key: "  ak_stored \n" },
      signal: new AbortController().signal,
    });
    assert.equal(result?.auth.apiKey, "ak_stored");
  });

  test("resolve falls back to the env var and names it", async () => {
    const result = await askdiandianApiKeyAuth().resolve({
      ctx: authContext({ [API_KEY_ENV_VAR]: "  ak_env\n" }),
      signal: new AbortController().signal,
    });
    assert.equal(result?.auth.apiKey, "ak_env");
    assert.equal(result?.source, API_KEY_ENV_VAR);
  });

  test("reports unconfigured when neither source has a key", async () => {
    const auth = askdiandianApiKeyAuth();
    assert.equal(await auth.resolve({ ctx: authContext({}), signal: new AbortController().signal }), undefined);
    assert.equal(
      await auth.resolve({
        ctx: authContext({}),
        credential: { type: "api_key", key: "   " },
        signal: new AbortController().signal,
      }),
      undefined,
    );
  });
});

describe("buildAskdiandianProvider", () => {
  test("registers its own identity, catalog and completions adapter", () => {
    const provider = buildAskdiandianProvider(unused);
    assert.equal(provider.id, PROVIDER_ID);
    assert.equal(provider.name, "askdiandian (Dots Studio)");
    assert.equal(provider.baseUrl, DEFAULT_BASE_URL);
    assert.ok(provider.auth.apiKey, "api-key auth must be present");
    assert.equal(provider.auth.oauth, undefined);
    assert.equal(typeof provider.auth.apiKey!.login, "function");
    assert.equal(typeof provider.auth.apiKey!.resolve, "function");

    const models = provider.getModels();
    assert.equal(models.length, 1);
    for (const model of models) {
      assert.equal(model.provider, PROVIDER_ID);
      assert.equal(model.api, "openai-completions");
      assert.equal(model.baseUrl, DEFAULT_BASE_URL);
    }
    assert.equal(typeof provider.refreshModels, "function");
  });

  test("propagates a custom base url to the provider and every model", () => {
    const provider = buildAskdiandianProvider(unused, "https://proxy.example/v1");
    assert.equal(provider.baseUrl, "https://proxy.example/v1");
    for (const model of provider.getModels()) {
      assert.equal(model.baseUrl, "https://proxy.example/v1");
    }
  });

  test("streams chat models through the injected completions adapter", () => {
    let calls = 0;
    const counting: ProviderStreams = {
      stream: () => {
        calls++;
        throw new Error("completions");
      },
      streamSimple: unused.streamSimple,
    };
    const provider = buildAskdiandianProvider(counting);
    const model = provider.getModels()[0];
    assert.throws(() => provider.stream(model, normalizeContext({ messages: [] })), /completions/);
    assert.equal(calls, 1);
  });
});
