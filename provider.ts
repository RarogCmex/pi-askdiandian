/**
 * Provider assembly.
 *
 * Split out from `index.ts` so it loads under plain Node (and `node --test`):
 * everything here resolves through pi-ai's core entrypoint. The one symbol that
 * does not — `openAICompletionsApi`, which pi's loader serves from the compat
 * entrypoint — is injected by `index.ts` instead of imported here.
 */

import {
  createProvider,
  envApiKeyAuth,
  type ApiKeyAuth,
  type Provider,
  type ProviderStreams,
} from "@earendil-works/pi-ai";
import { fetchAskdiandianModels } from "./discovery.ts";
import { noteActiveKey } from "./transport.ts";
import {
  API_KEYS_URL,
  buildModels,
  DEFAULT_BASE_URL,
  PROVIDER_ID,
  type GatewayApi,
} from "./models.ts";

export { API_KEYS_URL };
export const API_KEY_AUTH_NAME = "askdiandian (Dots) API key";
export const API_KEY_ENV_VAR = "ASKDIANDIAN_API_KEY";
export const BASE_URL_ENV_VAR = "ASKDIANDIAN_BASE_URL";

type EnvReader = (name: string) => string | undefined;

const processEnv: EnvReader = (name) =>
  typeof process !== "undefined" ? process.env?.[name] : undefined;

/** Endpoint override for a proxy or a mirror. */
export function resolveBaseUrl(env: EnvReader = processEnv): string {
  const trimmed = env(BASE_URL_ENV_VAR)?.trim().replace(/\/+$/, "");
  return trimmed ? trimmed : DEFAULT_BASE_URL;
}

/** An id that cannot exist; a valid key gets a pre-inference 400, a dead key 401/403. */
export const PROBE_MODEL_ID = "__pi_askdiandian_probe_nonexistent__";

export interface ProbeResult {
  /** True when the gateway rejected the impossible id (key accepted). */
  accepted: boolean;
  /** True when the gateway rejected the credential itself (401/403). */
  rejected: boolean;
  status: number;
  detail: string;
}

/**
 * Interpret the impossible-model response. Pure so the table is unit-testable
 * without a network. Measured 2026-11-26:
 *
 *   k04  400 {"error_type":"gateway.model_not_configured"}            -> key accepted
 *   k01  400 {"error_type":"provider.client_bad_request"}             -> valid key, bad body
 *   k02  403 {"error_type":"governance.dots_platform_key_not_allowed"}  -> key rejected
 *   k03  401 {"error_type":"governance.missing_api_key"}              -> no credential
 *
 * What this probe is **not**: k08 showed a Bearer-only request with the
 * impossible id also answers 400 `model_not_configured`, because model lookup
 * short-circuits before credential handling. So "accepted" means "this body is
 * a well-formed request for an unknown model", not "this key authenticates on its
 * own" — the README says so next to the `/login` section.
 */
export function classifyProbeResponse(status: number, body: string): ProbeResult {
  const detail = body.trim().slice(0, 300);
  if (status === 400 && /model_not_configured/i.test(body)) {
    return { accepted: true, rejected: false, status, detail };
  }
  if (status === 401 || status === 403) {
    return { accepted: false, rejected: true, status, detail };
  }
  return { accepted: false, rejected: false, status, detail };
}

/**
 * Send the impossible-model probe with the credential in `api-key` and **no**
 * `Authorization` header. Never throws: a network failure or an unexpected status
 * leaves the key usable rather than blocking login.
 */
export async function probeKey(
  baseUrl: string,
  key: string,
  fetchImpl: typeof fetch = globalThis.fetch,
  timeoutMs = 8_000,
): Promise<ProbeResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(`${baseUrl.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "api-key": key.trim(),
      },
      body: JSON.stringify({
        model: PROBE_MODEL_ID,
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 1,
      }),
      signal: controller.signal,
    });
    return classifyProbeResponse(response.status, await response.text());
  } catch {
    return { accepted: false, rejected: false, status: 0, detail: "network/timeout during probe" };
  } finally {
    clearTimeout(timer);
  }
}

export interface AuthDeps {
  fetchImpl?: typeof fetch;
}

/**
 * Standard stored-key-then-env resolution with three Dots touches: whitespace
 * trimming on both paths (a key pasted with a trailing newline is a different
 * key), the docs link during `/login`, and a zero-inference impossible-model probe
 * that rejects a key the gateway already refuses before it is saved.
 */
export function askdiandianApiKeyAuth(deps: AuthDeps = {}): ApiKeyAuth {
  const base = envApiKeyAuth(API_KEY_AUTH_NAME, [API_KEY_ENV_VAR]);
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  return {
    ...base,

    async login(interaction) {
      interaction.signal.throwIfAborted();
      interaction.notify({
        type: "info",
        message:
          "Create or copy an askdiandian (Dots) API key — it looks like ak_… . " +
          "The key console is behind the developer-platform login:",
        links: [{ url: API_KEYS_URL, label: "Dots platform docs" }],
      });
      const entered = await interaction.prompt({
        type: "secret",
        message: API_KEY_AUTH_NAME,
        placeholder: "ak_…",
      });
      interaction.signal.throwIfAborted();
      const key = entered.trim();
      if (!key) throw new Error("No API key entered.");
      if (!key.startsWith("ak_")) {
        // Accept it anyway — rejecting on shape would lock users out the moment
        // the platform changes its key format.
        interaction.notify({
          type: "info",
          message: "That does not look like a Dots key (expected ak_…). Saving it regardless.",
        });
      }

      const probe = await probeKey(resolveBaseUrl(), key, fetchImpl);
      if (probe.rejected) {
        throw new Error(
          `askdiandian rejected this key (HTTP ${probe.status}: ${probe.detail}). ` +
            "Check the key in the Dots platform console and try again.",
        );
      }
      if (!probe.accepted) {
        interaction.notify({
          type: "info",
          message:
            `Could not verify the key online (HTTP ${probe.status}: ${probe.detail}). ` +
            "Saving it anyway — remove it with /logout if requests fail.",
        });
      }
      return { type: "api_key", key };
    },

    async resolve(input) {
      const resolved = await base.resolve(input);
      const key = resolved?.auth.apiKey?.trim();
      if (!resolved || !key) return undefined;
      // Record the key so the header seam recognises our own request
      // (`before_provider_headers` carries no model to gate on).
      noteActiveKey(key);
      return { ...resolved, auth: { ...resolved.auth, apiKey: key } };
    },
  };
}

/**
 * Build the `askdiandian` provider.
 *
 * `models` is the curated baseline, always present and never network-dependent.
 * `fetchModels` layers live discovery on top: pi merges the overlay per id, so an
 * id the account gains shows up without a catalog edit while a failed listing
 * degrades to the baseline.
 *
 * Only the chat-completions surface is registered. `/v1/responses` answers but is
 * undocumented and unmeasured, and `/v1/messages` (Anthropic Messages) exists as a
 * route yet rejects every well-formed body — registering either would ship a
 * surface no probe has shown to work (README § Surfaces). A model whose `api` has
 * no entry in this map fails closed instead of silently using the wrong surface.
 *
 * Auth: the key is resolved by the auth method below (stored credential first, then
 * `ASKDIANDIAN_API_KEY`) and reaches the wire as `api-key`, never as
 * `Authorization: Bearer` — the OpenAI SDK's default Bearer header is not read by
 * this host, and sending it next to a valid key fails the request (k09). The
 * rename happens in `before_provider_headers` (index.ts + headers.ts), because a
 * native `Provider` has no `headers` field and a model-header value would be built
 * before auth resolves.
 */
export function buildAskdiandianProvider(
  api: ProviderStreams,
  baseUrl: string = resolveBaseUrl(),
  authDeps: AuthDeps = {},
): Provider<GatewayApi> {
  return createProvider<GatewayApi>({
    id: PROVIDER_ID,
    name: "askdiandian (Dots Studio)",
    baseUrl,
    auth: { apiKey: askdiandianApiKeyAuth(authDeps) },
    models: buildModels(baseUrl),
    fetchModels: (context) => fetchAskdiandianModels(baseUrl, context),
    api: { "openai-completions": api },
  });
}
