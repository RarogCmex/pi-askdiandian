/**
 * Catalog → pi `Model` conversion.
 *
 * Two things pi cannot infer for askdiandian, both pinned deliberately:
 *
 *  1. The compat table. `note3-prev-api.askdiandian.com` matches none of pi's
 *     URL auto-detect branches (`detectCompat`, pi-ai 1.6.1), so it gets the
 *     vanilla-OpenAI profile — which is wrong here in four places (`store`,
 *     `developer`, `max_completion_tokens`, cache retention). Every flag below
 *     is backed by a dated measurement in README § "Compat flags".
 *
 *  2. The thinking wire shape. The gateway reads
 *     `chat_template_kwargs.enable_thinking`, not `reasoning_effort`:
 *     `reasoning_effort:"low"` was accepted and inert (r05), while
 *     `enable_thinking:false` visibly removed `reasoning_content` and
 *     finish_reason moved from `length` to `stop` (r03/m03/m04/m06/w01).
 *     `thinkingFormat:"chat-template"` + `chatTemplateKwargs` expresses that,
 *     and folds the choice into pi's normal thinking levels instead of a
 *     payload hook that would have to guess the level from the request.
 *
 * Key material: `authHeader:false` + an injected `api-key` header. pi's SDK
 * injects `Authorization: Bearer <key>` by default; this gateway answers
 * `Invalid provider request` when it sees a Bearer header at all — with a
 * valid `api-key` alongside it (403 key_not_allowed, k09) and with a valid key
 * sent only as Bearer (404 on a real model, a01). See README § Auth.
 */

import type {
  Model,
  ModelCost,
  OpenAICompletionsCompat,
  ThinkingLevelMap,
} from "@earendil-works/pi-ai";
import { CATALOG, type CatalogEntry, type GatewayApi } from "./catalog.ts";

export type { GatewayApi } from "./catalog.ts";

export const PROVIDER_ID = "askdiandian";
export const DEFAULT_BASE_URL = "https://note3-prev-api.askdiandian.com/v1";

/** Where keys are issued (the developer platform's console, login-gated). */
export const API_KEYS_URL = "https://dots.ai/platform/docs";
export const MODEL_URL = "https://dots.ai/platform/docs";

/**
 * Prefix of the sentence pi shows when the request has no credential at all —
 * pi-ai refuses `apiKey: undefined` in its own synchronous body
 * (`api/openai-completions.js:519`), before `before_provider_headers` could have
 * renamed anything they qualify again. `index.ts` recognises it by its opening
 * words so the user gets `/login` and the env var instead of a bare exception.
 */
export const NO_KEY_MESSAGE_PREFIX = "No API key for provider";

export const NO_KEY_MESSAGE =
  `${NO_KEY_MESSAGE_PREFIX}: ${PROVIDER_ID} — no stored credential and ASKDIANDIAN_API_KEY is unset. ` +
  "Run `/login askdiandian` or export ASKDIANDIAN_API_KEY. Dots reads the key from the " +
  "custom `api-key` header only; `Authorization: Bearer` is not accepted.";

/** True for pi-ai's own pre-flight refusal, not for any gateway body. */
export function isCredentialRefusal(message: string | undefined): boolean {
  return typeof message === "string" && message.startsWith(NO_KEY_MESSAGE_PREFIX);
}

/**
 * Compatibility flags for the askdiandian chat-completions gateway.
 *
 *  - maxTokensField        "max_tokens". The documented param is `max_tokens`;
 *                          `max_completion_tokens` does not appear in the docs.
 *                          (Auto-detect would pick max_completion_tokens for an
 *                          unknown host — the wrong field here.)
 *  - thinkingFormat        "chat-template": the gateway's switch is
 *                          `chat_template_kwargs.enable_thinking`, live-verified
 *                          (r03/m03/m04/m06/w01). A bare top-level
 *                          `enable_thinking` would be the `qwen` format — this
 *                          host wants it nested, and `reasoning_effort` is
 *                          accepted-but-inert (r05).
 *  - supportsReasoningEffort
 *                          false — behavioural, not acceptance: `low` produced
 *                          `reasoning_content` identically to the default, and the
 *                          docs say only the `max` tier exists. Sending an effort
 *                          that means nothing would be a lie on the wire.
 *  - supportsDeveloperRole false — the docs and samples describe system+user;
 *                          there is no evidence the OpenAI-hosted `developer` role
 *                          is understood, and `system` is certain.
 *  - supportsStore         false — `store` is not a chat-completions field on this
 *                          host (it appears only in the Responses body, x01); an
 *                          unknown key in a body this gateway validates with a
 *                          generic 400 is not worth sending.
 *  - supportsLongCacheRetention false — no cache documentation, no cache usage
 *                          fields, no cache pricing. Never claim a TTL.
 *  - supportsStrictMode    false — tool schemas are not documented as strict JSON
 *                          schema; `tools`/`tool_choice` accept OpenAI shapes, but
 *                          `strict` is unverified, so keep it off the tool defs.
 *  - supportsUsageInStreaming / supportsFinishReason
 *                          left true: the gateway documents SSE streaming with usage,
 *                          and completion responses carry `finish_reason`
 *                          ("length"/"stop" observed). Stream *acceptance* is
 *                          unverified (st01 got a 404 envelope), so this is a
 *                          documentation claim, not a measurement.
 */
export const CHAT_COMPAT: OpenAICompletionsCompat = {
  maxTokensField: "max_tokens",
  thinkingFormat: "chat-template",
  supportsReasoningEffort: false,
  supportsDeveloperRole: false,
  supportsStore: false,
  supportsLongCacheRetention: false,
  supportsStrictMode: false,
  supportsUsageInStreaming: true,
  supportsFinishReason: true,
  requiresToolResultName: false,
  requiresAssistantAfterToolResult: false,
  requiresThinkingAsText: false,
  supportsOpenAIGrammarTools: false,

  // Unset `preserve_thinking` on purpose: the docs never describe it for this
  // host, and its default is unknown. Only `enable_thinking` is sent.
  chatTemplateKwargs: {
    enable_thinking: { $var: "thinking.enabled" },
  },
};

/** Published prices: 0 while the free trial holds. pi's ModelCost is USD/1M. */
export const PUBLISHED_COST: ModelCost = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
};

export type AskdiandianModel = Model<GatewayApi>;

export function entryToModel(entry: CatalogEntry, baseUrl: string): AskdiandianModel {
  const model: Model<"openai-completions"> = {
    id: entry.id,
    name: entry.name,
    api: "openai-completions",
    provider: PROVIDER_ID,
    baseUrl,
    reasoning: true,
    thinkingLevelMap: entry.thinking.levels,
    input: entry.input,
    cost: { ...PUBLISHED_COST },
    contextWindow: entry.contextWindow,
    maxTokens: entry.maxTokens,
    compat: { ...CHAT_COMPAT },
  };
  return model;
}

export function buildModels(baseUrl: string): AskdiandianModel[] {
  return CATALOG.map((entry) => entryToModel(entry, baseUrl));
}

/**
 * Conservative shape for a model id this build has never seen (the listing is
 * currently one id, but a preview host can add one without notice). Zeros so no
 * price is invented, a small window so compaction fires early, and **no thinking
 * control**: an unmeasured id's switch has not been probed, and `reasoning:true`
 * next to a guessed map is the silent-failure shape (pitfalls T27).
 */
export const UNKNOWN_MODEL_DEFAULTS = {
  contextWindow: 32_768,
  maxTokens: 4_096,
} as const;

export function unknownModelToModel(id: string, baseUrl: string): AskdiandianModel {
  const model: Model<"openai-completions"> = {
    id,
    name: id,
    api: "openai-completions",
    provider: PROVIDER_ID,
    baseUrl,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: UNKNOWN_MODEL_DEFAULTS.contextWindow,
    maxTokens: UNKNOWN_MODEL_DEFAULTS.maxTokens,
    compat: { ...CHAT_COMPAT },
  };
  return model;
}

/** Kept so `errors.ts`/tests can name the level map without importing catalog. */
export type { ThinkingLevelMap };
