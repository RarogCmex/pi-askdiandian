# pi-askdiandian

askdiandian (Dots Studio / 点点, Xiaohongshu) provider plugin for
[pi](https://github.com/earendil-works/pi). It registers **`askdiandian`** as a
first-class provider for the one public model the gateway serves,
**`dots3-note-prev`** (512K documented window, text+image in, text out,
Apache-2.0 open weights), over the OpenAI-Chat-completions surface at
`https://note3-prev-api.askdiandian.com/v1`.

pi ships no built-in `askdiandian`/`dots` provider (`KnownProvider`, checked
against pi-ai 1.6.1), so this is a native `createProvider` plugin — no
collision, no shadow/fork.

The one non-standard thing about the host is **auth**: it reads a custom
`api-key` header, never `Authorization: Bearer`. Measured 2026-11-26: a valid
key sent only as Bearer answers a 404 "Invalid provider request" envelope
(a01, 2/2), and a valid key sent *next to* a Bearer header fails 403 (k09).
The plugin therefore keeps the key in pi's credential store / env var and
renames the composed `Authorization: Bearer …` header to `api-key` in a
`before_provider_headers` hook (wire-format tests prove the raw SDK output
carries Bearer; entry tests drive the hook).

## Install

```bash
node scripts/link-pi.mjs     # one-time: symlinks pi's own packages for typecheck/tests
pi install git:github.com/RarogCmex/pi-askdiandian@main
export ASKDIANDIAN_API_KEY=… # or /login askdiandian
```

Optional overrides: `ASKDIANDIAN_BASE_URL` (proxy/mirror). `/login askdiandian`
stores the key in pi's auth store, trims it, links the Dots docs, and runs a
zero-inference impossible-model probe before saving (a refused key is rejected
at login; an unreachable gateway saves anyway).

## Models

Prices are **list prices per 1M tokens**; pi is published **$0/$0** while the
free trial holds — the shipped docs bundle says the trial is not billed yet
("当前免费体验，暂不收费。恢复收费前将通过官网及 API 页面提前告知"), so a billing start will be announced.

<!-- MODELS:BEGIN -->
| id | context | max out | list price (USD/1M in/out) | published to pi | notes |
|---|---|---|---|---|---|
| `dots3-note-prev` | 524,288 † | 486,400 § | $0.14 / $0.28 | $0 / $0 (free trial) | reserve of the shared 512K window, not a measured cap |
<!-- MODELS:END -->

Legend (all rows dated 2026-11-26):

- **† documented** — 512K = 524,288 from the official docs bundle
  (`input + max_tokens ≤ 524,288`). **Not enforced-measured**: the cap oracle
  is dead on this host (absurd `max_tokens` gets a generic 400 naming no
  ceiling, c01/r06–r08), so the enforced window is unmeasurable for free.
- **§ reserve** — `maxTokens` is published as the documented window minus a
  37,888-token margin (486,400), not as an advertised output cap. The docs
  couple input and output through one shared budget, so the user-visible
  prompt budget shrinks as the model spends output; pi compacts at
  `contextWindow − reserveTokens` long before this number binds.

### Deliberately not registered

| surface | state (2026-11-26) | reason |
|---|---|---|
| `POST /v1/responses` | exists, deliberately not added | answers 200 (x01) but is undocumented and unmeasured (no thinking-off switch, no image shape, no tool round trip probed); the chat surface covers it |
| `POST /v1/messages` (Anthropic) | route exists, **broken live** | every well-formed body rejected with 400 `provider.client_bad_request` (r02/r04/r08/r10/r12/a02–a06); 403 `key_model_not_bound` on the backend id (k11/a04) |
| `/v1/completions`, `/v1/embeddings`, `/v1/images/generations`, `/v1/audio/transcriptions`, `/v1/rerank` | exist (405 on GET), not added | undocumented, no concrete need |
| `POST /v1/moderations` | **checked and absent** | JSON `gateway.route_not_found` (p15) |
| video/audio input | exists per docs, deliberately not added | outside pi's chat input vocabulary (text/image only) |
| non-text output | **absent** | the model outputs text only (model card) |

## Auth and headers

- Credential: `api-key: <key>` only. The plugin's `before_provider_headers`
  hook renames pi-ai's composed `Authorization: Bearer <key>` to `api-key` and
  drops the bearer header (a native `Provider` has no `headers` field, and a
  model-level header value is built before auth resolves).
- `GET /v1/models` is **unauthenticated** (200 for no key, garbage key, fake
  Bearer alike — g01–g07): a catalog oracle, **not** a key oracle. The `/login`
  probe therefore uses the impossible-model POST instead (400
  `gateway.model_not_configured` = key accepted, 403 = refused).
- Key × model matrix (2026-11-26): KEY1–KEY3 all alive on chat, one shared
  catalog, indistinguishable; there is no account/quota endpoint, so
  per-key scoping/rotation benefit is unknown. Single-key auth.

## Thinking

A **toggle world**: the gateway's switch is
`chat_template_kwargs.enable_thinking` (default ON), expressed through pi's
`chat-template` compat as `enable_thinking: { $var: "thinking.enabled" }`.

- `off` → `enable_thinking: false`; every other level → `true`. The docs state
  only the `max` tier exists, and the live readout showed
  `reasoning_effort:"low"` accepted but inert (r05 — `reasoning_content`
  still present), so `supportsReasoningEffort:false` is set from behaviour,
  not acceptance.
- `thinkingLevelMap.off` maps to the literal `"off"` (an unsupported value),
  so `off` stays selectable and no level name ever reaches the wire; the
  wire-format test asserts the exact `chat_template_kwargs` bytes across all
  seven levels.
- Reasoning shares `max_tokens`: with thinking on and `max_tokens:8`, the whole
  budget went to reasoning (`finish_reason:"length"`, no content — r01/r09/
  r11/m01). Keep `maxTokens` requests sane.

## Errors

Two dialects, both measured 2026-11-26: governed routes answer a JSON
envelope `{title,status,detail,traceId,error_type}`; other routes answer
plain text (`405` for GET on POST routes).

- **403 `governance.dots_platform_key_not_allowed`** → rewritten to name the
  real cause (key refused — not context, model or rate), `/login`, the env var
  and the docs page. The rewrite keeps the status token and raw body so pi's
  classifiers still see them, and never becomes retryable or an overflow
  trigger (asserted against pi-ai's real `isRetryableAssistantError` /
  `isContextOverflow` in `test/errors.test.ts`).
- **404 + `provider.client_bad_request` JSON envelope** → the Bearer-only
  signature (a01): "not authenticated — Dots reads `api-key` only". The same
  envelope also covers malformed bodies and the rejected `stream:true`, so
  the sentence describes the header convention instead of asserting the cause;
  it cannot be told apart from those by text alone.
- **401 `governance.missing_api_key`** → same layer, "no API key was sent".
- A locally refused request (no credential resolved) is pi-ai's own
  `No API key for provider: askdiandian …`; `index.ts` recognises it by its
  opening words and the message names `/login` and `ASKDIANDIAN_API_KEY`.
- **No overflow rewrite**: the oversized-`max_tokens` rejections (r06/r07)
  answer the *same* generic 400 as a malformed body (k01/c01), naming no token
  count — tagging it would compact every session that ever sent a bad body.
  Overflow wording was never captured (the oversized-prompt probe was
  deliberately not run), so pi's silent usage-vs-window detector is what
  remains. Persistent TUI help entries are deduped per turn and suppressed in
  print mode so `pi -p` still prints the error.

## Discovery

`GET /v1/models` (no credential) is layered on the curated baseline as an
**additive, unknowns-only** overlay: known ids keep curated windows/prices,
a failed or empty listing returns `[]` so the baseline survives, and an unseen
id gets conservative defaults (32K window / 4K cap / no thinking control /
zero price — an unmeasured id's switch is not guessed, pitfalls T27).

There is deliberately **no `before_provider_request` hook**: the toggle lives
in `compat.chatTemplateKwargs` and the gateway accepts pi's message shapes
(content array, image parts, plain tools). `test/entry.test.ts` asserts the
absence, and `test/wire-format.test.ts` proves pi's current shapes against the
measured-accepted set, so adding one later is a deliberate act.

## Quirks and risks (measured 2026-11-26 unless noted)

- **Inline images are unreliable**: public-URL images answer correctly (v03:
  "Pink" on the docs' own cartoon asset, 290 prompt tokens = real image
  tokens), but pi sends base64 `data:` URLs — 4×4 inline red/blue both answered
  "White" (m03/w01) and ≥16×16 inline payloads were rejected 404
  (w02/v01/v02/m05). Vision is advertised because the model is multimodal;
  through pi it is broken/misleading. Do not rely on image input.
- **`stream:true` is rejected** on chat (st01, 2/2 → 404 envelope) despite
  documented SSE; the plugin keeps `stream:true` (pi handles both) but the
  rejection is recorded here.
- **Intermittent 404 `provider.client_bad_request`** on first attempt of some
  calls (r06/r07/r11/x01/w01), recovering on a 30 s retry — retryable noise;
  pi's own 404 handling may retry it.
- **High latency variance** on accepted calls: 1.8–113 s for 8-token outputs
  (r01 1.8s … r05 113.4s). Expect slow agent loops.
- **TPM budget**: ~20 requests at 10 s pacing tripped 13× 429
  `governance.tpm_limit_exceeded`; at 60–90 s pacing, none. Documented limits
  60 RPM / 1,500,000 TPM per key. Note: an absurd requested `max_tokens`
  (99,999,999) appears to consume the TPM budget — relevant if pi ever sends
  large output limits.
- **Echo drift**: live responses echo `model:"dots3_note"`, not the requested
  `dots3-note-prev`. Do not hard-validate the echoed id.
- **Free-trial expiry is undated**; prices are published as 0 with this note.
  Never enable cache warming (no cache fields observed; billing effect
  unknown).
- **Privacy/retention not investigated** — Chinese-host cloud API; no
  `store:false` semantics are claimed.

## Verification log

- **Offline (this build):** `npm run typecheck` exit 0 against pi-ai 1.6.1
  (symlinked types); `npm test` green — 97 tests across 35 suites: wire
  format (catalog × 7 thinking levels through pi's real adapter), catalog
  invariants, recorded-body error tests against pi's real classifiers,
  discovery, auth/login/probe, transport header rename, fake-pi entry. The
  suite is offline by construction (`test/no-network.ts` makes any dial-out
  throw; `test/no-network.test.ts` proves it).
- **Live research lane (2026-11-26):** 74 recorded probes in
  `research/providers/askdiandian/raw/ledger.json` — key matrix, surface
  matrix, thinking readout, vision, error dialects; 12 accepted generations
  bounded to `max_tokens≤8` (539 input / 61 output tokens), published spend
  **$0.00** under the free-trial note (derived list-price upper bound
  $0.0000925). Key fingerprints sha256/12: KEY1 `0fb2d41810ab`, KEY2
  `26c5c898824f`, KEY3 `c29da7302cf7`.
- **Live harness for this plugin:** `npm run live` (gated on a real key,
  never part of `npm test`) — key oracle per key, auth negative controls,
  unauthenticated listing parity, one bounded generation, thinking on/off
  readout, stream-rejection pin; ledger appended to
  `research/providers/askdiandian/raw/build-ledger.json` with sha256/12
  fingerprints. Not re-run during this build session (offline gate only);
  the research lane above already measured the same ladder.

### Not verified

- Enforced context window and max output (cap oracle dead; oversized-prompt
  probe deliberately not run) — the catalog publishes documented hypotheses.
- Overflow wording → pi `isContextOverflow` classification end-to-end.
- Streaming SSE event sequence (`stream:true` rejected at probe time).
- Tool-call round trip (would exceed the `max_tokens≤8` bound).
- Video/audio input; `/v1/responses` full schema; per-key quota/rotation;
  cache accounting; retention/privacy policy.
- Real-pi pass (`pi install`, `--list-models`, print-mode error path, agent
  run with tools) — not run in this session.

## Development

```bash
node scripts/link-pi.mjs   # link pi's packages (machine-specific, gitignored)
npm run typecheck          # tsc against the linked pi types
npm test                   # offline suite (no network)
npm run live               # live checks, gated on keys, $0 design
npm run readme:check       # model table in sync with catalog.ts
```

`secret.env` and `*.env` are gitignored from the first commit. `node_modules`
contains machine-specific symlinks — never commit them.
