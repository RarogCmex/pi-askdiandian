/**
 * Curated askdiandian catalog — Dots Studio (点点 / 小红书), host
 * `note3-prev-api.askdiandian.com`.
 *
 * Provenance — every number below comes from a dated measurement recorded in
 * `research/providers/askdiandian/report.md`, `raw/probe-results.json` and
 * `raw/ledger.json` (51 live records, 2026-11-26). Nothing here is guessed from
 * memory; where the docs bundle and a live probe disagreed, the probe is marked
 * as the authority and the docs number as a hypothesis.
 *
 *   id                     `GET /v1/models` (unauthenticated, 200) returns exactly
 *                          [{"id":"dots3-note-prev","owned_by":"system"}] (p01–p04,
 *                          g01–g07). Three keys, one catalog, no account scoping.
 *   contextWindow          524_288 = 512K — docs bundle (dots.ai/platform/docs),
 *                          measured 2026-11-26 as *documented*, NOT enforced: the
 *                          cap oracle is dead (c01/c02, r06–r08 all answer a
 *                          generic `provider.client_bad_request` that names no
 *                          ceiling, so the enforced window is not measurable for
 *                          free). The documented rule also couples input and
 *                          output (`input + max_tokens <= 524_288`), so the
 *                          user-visible prompt budget is below this number and
 *                          shrinks by the output the model spends; see
 *                          README caveats.
 *   maxTokens              not measured and not documented as a separate cap.
 *                          Published as a *reserve* of the shared window, not as
 *                          an advertised output limit (see MAX_TOKENS_RESERVE).
 *   input / output         text and image in, text out. Public-URL images answered
 *                          correctly (v03: "Pink" on the docs' cartoon asset,
 *                          290 prompt tokens = real image tokens); inline base64
 *                          before the answer was unreliable (4x4 red/blue both
 *                          "White", m03/w01; 16x16 and 64x64 inline rejected HTTP
 *                          404, w02/v01/v02/m05). pi sends base64 data URLs, so
 *                          "image" is advertised because the model is multimodal,
 *                          with the caveat in the README rather than a silent drop.
 *   cost                   0/0/0/0 with a priceNote — list price $0.14 / $0.28 per 1M
 *                          (in/out) is documented, and the page's free-trial
 *                          wording ("当前免费体验，暂不收费" — verbatim in the shipped
 *                          docs bundle) says it is not billed yet. Never publish a
 *                          future rate as today's cost: a billing start would make
 *                          pi's footer wrong by 14% silently; a 0 with a note the
 *                          user can read is wrong by nothing, openly.
 *   thinking               chat_template_kwargs.enable_thinking, default ON (live
 *                          readout, 2026-11-26). Every accepted call is one pi
 *                          surface (openai-completions).
 *
 * Deliberately NOT registered:
 *   - `/v1/responses` — answers 200 (x01), undocumented, and no surface flip was
 *     measured (no thinking-off switch, no image wire shape, no tool round trip
 *     on it). The chat surface covers it; see README "Surfaces".
 *   - `/v1/messages` (Anthropic Messages) — the route exists (GET -> 405) and the
 *     docs use it, but every well-formed body was rejected live with 400
 *     `provider.client_bad_request` (r02/r04/r08/r10/r12/a02/a03/a05/a06),
 *     403 `key_model_not_bound` on the backend id (k11/a04) and 500 on an empty
 *     body (k10). Registering it would ship an illusion: that surface is dead
 *     on this host as of 2026-11-26.
 */

import type { ThinkingLevelMap } from "@earendil-works/pi-ai";

/** The gateway speaks the OpenAI chat-completions shape on `/v1`. */
export type GatewayApi = "openai-completions";

/**
 * How the model exposes reasoning. One shape only: the vLLM/SGLang-style
 * `chat_template_kwargs.enable_thinking` boolean, reasoning ON by default
 * (measured 2026-11-26: with no field sent, `reasoning_content` appears and
 * `finish_reason` is "length" at max_tokens 8 — the whole budget went to reasoning,
 * r01/r09/r11/m01).
 */
export interface ThinkingControl {
  kind: "chat-template";
  levels: ThinkingLevelMap;
}

export interface CatalogEntry {
  /** Exact gateway id — case-sensitive. An unknown id answers a pre-inference 400. */
  id: string;
  name: string;
  /**
   * Documented total window (512K). Documentation-derived, not enforced-measured:
   * the cap oracle is dead on this gateway. See the header and README.
   */
  contextWindow: number;
  /** Documented-window reserve published as pi's clamp ceiling; not the model's cap. */
  maxTokens: number;
  input: ("text" | "image")[];
  thinking: ThinkingControl;
  /** USD per million tokens — list rate; currently waived (free trial). */
  usd: { input: number; output: number };
  /** Free-text caveat surfaced in the README; pi's Model has no notes field. */
  priceNote: string;
}

/**
 * The configured window is 512K, but the gateway also meters **requested**
 * `max_tokens` against its per-key TPM budget: a request asking for 486 400 tokens
 * is refused outright (measured 2026-11-27: `max_tokens: 486400` → 400
 * `Invalid provider request`; the same key then served `max_tokens: 32768` → 200).
 * So the published reserve is a value the gateway accepts, not the window itself.
 *
 * 32 768 is the largest value probed and accepted (two keys, 2026-11-27); the true
 * ceiling was not bisected because every oversized probe burns the key's TPM
 * budget. It is a **reserve**, not a measured output cap: pi treats `maxTokens` as
 * a clamp ceiling and a UI figure, and compacts long before it.
 */
export const MAX_TOKENS_RESERVE = 32_768;

/**
 * pi's thinking levels for this model. `enable_thinking` is a boolean that
 * cannot express intensity: the docs state only the `max` tier exists and
 * `reasoning_effort` may be omitted, and the live readout showed
 * `reasoning_effort:"low"` accepted but inert (r05 — `reasoning_content` still
 * present, same shape as the default). So every non-off level is "thinking on":
 * mapping them all to `true` keeps the wire honest and keeps pi from printing
 * "low" while the gateway reasons at full strength. Nothing but `true` is ever
 * substituted for the raw level name — the wire test asserts no internal level
 * ships — so a compat flag is unnecessary here.
 *
 * `off` maps to the literal `"off"` — an unsupported value, not `false`. A
 * `false` here would be inlined as `enable_thinking:false` on *every* level and
 * make `minimal`/`low`/… silently mean "thinking off"; a string in `false`'s
 * place cannot be. Only the absent `reasoningEffort` (pi's `off`) turns thinking
 * off: `$var:"thinking.enabled"` resolves to `false` there and `true` everywhere
 * else, `chatTemplateKwargs` is serialized without `omitWhenOff` so the field is
 * always present and pins the default instead of inheriting it, and `"off"` can
 * never reach the wire because it is only read when the level is set.
 */
export const CHAT_TEMPLATE_THINKING: ThinkingLevelMap = {
  off: "off",
  minimal: "true",
  low: "true",
  medium: "true",
  high: "true",
  xhigh: "true",
  max: "true",
};

export const CATALOG: readonly CatalogEntry[] = [
  {
    id: "dots3-note-prev",
    name: "Dots3 Note (preview)",
    contextWindow: 524_288,
    maxTokens: MAX_TOKENS_RESERVE,
    input: ["text", "image"],
    thinking: { kind: "chat-template", levels: CHAT_TEMPLATE_THINKING },
    usd: { input: 0.14, output: 0.28 },
    priceNote:
      "published as 0: the docs bundle lists $0.14/$0.28 per 1M in/out but also " +
      "says the free-trial period is not billed (\"暂不收费\"); a billing start " +
      "will be announced on the site and the API page",
  },
];

export const CATALOG_BY_ID: ReadonlyMap<string, CatalogEntry> = new Map(
  CATALOG.map((entry) => [entry.id, entry]),
);
