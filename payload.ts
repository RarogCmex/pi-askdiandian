/**
 * Request-shape fix for the Dots gateway: `role: "system"` is rejected.
 *
 * Measured live (2026-11-27, key `ak_…` on `note3-prev-api.askdiandian.com`):
 *
 * | body                                             | status |
 * |--------------------------------------------------|--------|
 * | `messages: [system, user]`                       | 404 `Invalid provider request` |
 * | `system: "…"` + `messages: [user]`               | 200 |
 * | `messages: [user("…\n\nok")]` (system folded in)  | 200 |
 *
 * pi always sends its system prompt as a `system` message, so without this fix
 * every real agent turn died with a 404 whose text ("Invalid provider request")
 * reads like a routing problem. The gateway's own `system` field is the closest
 * equivalent, so the transform hoists the system runs there; multiple runs are
 * joined with a blank line, and an existing `system` value stays first.
 *
 * Pure, so it unit-tests offline; `index.ts` registers it behind
 * `before_provider_request` and gates it on our own model ids.
 */

type Payload = Record<string, unknown>;

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((part): part is { type?: string; text?: string } => typeof part === "object" && part !== null)
      .filter((part) => part.type === "text" && typeof part.text === "string")
      .map((part) => part.text as string)
      .join("\n");
  }
  return "";
}

/**
 * Move every `role: "system"` message onto the payload's top-level `system` field.
 *
 * Returns `undefined` when there is nothing to change (no system message), which is
 * what pi's `before_provider_request` contract expects for "leave the payload alone".
 */
export function hoistSystemMessages(payload: Payload): Payload | undefined {
  const messages = payload?.messages;
  if (!Array.isArray(messages)) return undefined;

  const systemRuns: string[] = [];
  const kept: unknown[] = [];
  for (const message of messages) {
    const role = (message as { role?: unknown })?.role;
    if (role === "system") {
      const text = textOf((message as { content?: unknown }).content).trim();
      if (text) systemRuns.push(text);
      continue;
    }
    kept.push(message);
  }
  if (systemRuns.length === 0) return undefined;

  const existing = typeof payload.system === "string" && payload.system.trim() ? payload.system.trim() : undefined;
  const system = [existing, ...systemRuns].filter(Boolean).join("\n\n");
  return { ...payload, system, messages: kept };
}

/**
 * True when a payload names one of our ids. `before_provider_request` sees every
 * provider's payload and its context may not carry a model, so the id is the guard.
 */
export function isOwnPayload(payload: Payload, ids: ReadonlySet<string>): boolean {
  const model = (payload as { model?: unknown }).model;
  return typeof model === "string" && ids.has(model);
}
