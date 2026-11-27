/**
 * askdiandian (Dots Studio) provider for pi.
 *
 * Registers `askdiandian` as a first-class pi-ai provider: the one chat model the
 * live host serves (`dots3-note-prev` — 512K documented window, text+image in),
 * thinking control mapped onto the gateway's
 * `chat_template_kwargs.enable_thinking` switch, `/login`, an unauthenticated
 * `GET /v1/models` overlay, and an auth-error rewrite that names the real cause
 * (the key was refused, or a generic OpenAI client sent it as `Authorization:
 * Bearer`, which this host does not read).
 *
 * pi 1.6.1 boundaries, checked against the installed `dist` sources:
 *
 *   - `createProvider` + `pi.registerProvider(provider)` (native provider). A
 *     native `Provider` has no `headers` field, so the credential is pinned by the
 *     `before_provider_headers` hook instead;
 *   - `before_provider_headers` receives the **composed** header set (mutate in
 *     place; returns are ignored — `core/extensions/runner.js:1109-113`, wired
 *     from `core/sdk.js:206`), together with `ctx.model`;
 *   - `message_end` rewrites `errorMessage` on the stored message
 *     (`core/extensions/runner.js:879-909`), which is what pi's classifier reads;
 *   - `turn_end` appends a persistent `custom_message` — TUI only, because an
 *     entry appended after the errored assistant message makes `pi -p` print
 *     nothing at all (print mode reads the last message and wants
 *     `role === "assistant"`).
 *
 * The one pi-runtime-only import is below. pi's extension loader aliases the bare
 * "@earendil-works/pi-ai" specifier to pi-ai's compat entrypoint (a strict superset
 * of the core one that re-exports `openAICompletionsApi`); plain Node resolves the
 * same specifier to `dist/index`, which does not. `tsconfig.json` mirrors the
 * loader's alias so typecheck sees what pi sees, and `test/no-network.test.ts`
 * registers the same alias for the offline suite. Everything else loads under
 * bare Node.
 */
import { openAICompletionsApi } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { clarifyAuthError, shouldClarifyAuth } from "./errors.ts";
import { withKeyHeaderFetch } from "./transport.ts";
import { hoistSystemMessages, isOwnPayload } from "./payload.ts";
import { CATALOG } from "./catalog.ts";
import { isCredentialRefusal, NO_KEY_MESSAGE, PROVIDER_ID } from "./models.ts";
import { buildAskdiandianProvider } from "./provider.ts";

const AUTH_HELP_TYPE = "askdiandian-auth-help";

/** Ids this provider serves — the guard for provider-agnostic hooks. */
const OWN_MODEL_IDS: ReadonlySet<string> = new Set(CATALOG.map((entry) => entry.id));

interface ErrorStopMessage {
  role: string;
  stopReason?: string;
  provider?: string;
  errorMessage?: string;
}

/** The rewrite for one errored message, or undefined when it is not ours to touch. */
export function rewriteFor(
  message: ErrorStopMessage,
  options: { rejected?: boolean } = {},
): string | undefined {
  const text = message.errorMessage ?? "";
  if (!shouldClarifyAuth(message) && options.rejected !== true) return undefined;
  return clarifyAuthError(text, options);
}

/**
 * Install the `api-key` transport on pi-ai's chat-completions adapter.
 *
 * The adapter hands `options.fetch` to the OpenAI SDK client, so a fetch wrapper is
 * the one seam that sees the finished header map (see `withKeyHeaderFetch`). Both
 * entry points are wrapped: `stream`/`streamSimple` are what pi calls.
 */
function wrapAdapter<T extends { stream: Function; streamSimple: Function }>(api: T): T {
  const withFetch = (fn: Function) => (model: unknown, context: unknown, options?: any) =>
    fn(model, context, { ...(options ?? {}), fetch: withKeyHeaderFetch(options?.fetch) });
  return { ...api, stream: withFetch(api.stream), streamSimple: withFetch(api.streamSimple) } as T;
}

export default function (pi: ExtensionAPI) {
  // 1. Header seam lives on the transport, not on `before_provider_headers`.
  //    Measured on pi 1.6.1: that hook receives an EMPTY header set
  //    (`hooks in: {}` while the request still carried Bearer), because the OpenAI
  //    SDK composes `Authorization` after pi's `transformHeaders`. The one seam
  //    that sees the real outgoing headers is `options.fetch`, which pi-ai threads
  //    into the SDK client — `wrapAdapter` installs it (see transport.ts).

  // 2. Request shape: the gateway 404s on `role: "system"` (measured 2026-11-27),
  //    so the system prompt is hoisted onto its top-level `system` field.
  pi.on("before_provider_request", (event) => {
    const payload = event.payload as Record<string, unknown>;
    if (!isOwnPayload(payload, OWN_MODEL_IDS)) return undefined;
    return hoistSystemMessages(payload);
  });

  // 2. Transient rewrite: pi's classifiers act on `errorMessage`.
  pi.on("message_end", (event) => {
    const message = event.message as unknown as ErrorStopMessage;
    const errorMessage = rewriteFor(message);
    if (errorMessage === undefined) return;
    if (errorMessage === message.errorMessage) return;
    return { message: { ...event.message, errorMessage } };
  });

  // 3. Persistent help: TUI only (the print-mode trap), deduped per turn.
  pi.on("turn_end", (event, ctx) => {
    if (!ctx.hasUI) return;
    if (event.outcome !== "error") return;
    const message = event.message as unknown as ErrorStopMessage;
    const errorMessage = rewriteFor(message);
    if (errorMessage === undefined) return;
    if (event.entries.some((entry) => (entry as { customType?: string }).customType === AUTH_HELP_TYPE)) {
      return;
    }
    return {
      entries: [
        ...event.entries,
        {
          type: "custom_message",
          customType: AUTH_HELP_TYPE,
          content:
            errorMessage +
            "\n\nWhen wiring a client by hand, send the key as `headers: { \"api-key\": <key> }` " +
            "and drop `apiKey`/`Authorization` entirely (headers.ts).",
          display: true,
        },
      ],
    };
  });

  pi.registerProvider(buildAskdiandianProvider(wrapAdapter(openAICompletionsApi())));
}
