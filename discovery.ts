/**
 * Live model discovery — the dynamic half of a semi-dynamic catalog.
 *
 * `GET /v1/models` answers **without any credential** (200, measured 2026-11-26,
 * p01–p04) and currently lists exactly one id:
 * `{"data":[{"id":"dots3-note-prev","owned_by":"system"}]}`. Rows carry no other
 * fields, so no window, modality or price can be taken from the listing — those
 * stay curated.
 *
 * Two consequences:
 *   - the listing is **not a key oracle**: it returns the full catalog for no
 *     key, a garbage key, a fake Bearer and a good key alike (g01–g07). A
 *     successful overlay therefore proves nothing about the credential.
 *   - the overlay is deliberately **additive** and **unknowns-only**: a known id
 *     keeps its curated window/prices, and a failed or empty listing leaves the
 *     baseline untouched instead of emptying the picker.
 */

import type { RefreshModelsContext } from "@earendil-works/pi-ai";
import { CATALOG_BY_ID } from "./catalog.ts";
import { unknownModelToModel, type AskdiandianModel } from "./models.ts";

/** One `GET /v1/models` row (live shape, 2026-11-26). */
export interface DiscoveredModel {
  id: string;
  ownedBy?: string;
}

interface ModelsResponse {
  data?: unknown[];
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** Pull the useful fields out of a `/v1/models` body. Pure, so it is testable offline. */
export function parseListing(payload: unknown): DiscoveredModel[] {
  if (typeof payload !== "object" || payload === null) return [];
  const data = (payload as ModelsResponse).data;
  if (!Array.isArray(data)) return [];
  const out: DiscoveredModel[] = [];
  for (const raw of data) {
    if (typeof raw !== "object" || raw === null) continue;
    const row = raw as Record<string, unknown>;
    const id = stringField(row.id);
    if (!id) continue;
    out.push({ id, ownedBy: stringField(row.owned_by) });
  }
  return out;
}

/**
 * "Known" means decided: a catalog id whose windows and prices are curated. The
 * host lists one id and publishes nothing about it beyond the name, so there is
 * no exclusion set to consult — an id this build does not know is simply unknown
 * and gets the conservative defaults from `unknownModelToModel`.
 */
export function isKnownId(id: string): boolean {
  return CATALOG_BY_ID.has(id.trim());
}

/** Unknown ids only: a known id keeps whatever the catalog says about it. */
export function selectOverlayIds(rows: readonly DiscoveredModel[]): DiscoveredModel[] {
  const seen = new Set<string>();
  const out: DiscoveredModel[] = [];
  for (const row of rows) {
    const id = row.id.trim();
    if (!id || seen.has(id) || isKnownId(id)) continue;
    seen.add(id);
    out.push({ ...row, id });
  }
  return out;
}

export function buildOverlay(
  rows: readonly DiscoveredModel[],
  baseUrl: string,
): AskdiandianModel[] {
  return selectOverlayIds(rows).map((row) => unknownModelToModel(row.id, baseUrl));
}

/**
 * `fetchModels` implementation. Never throws: returning `[]` leaves the curated
 * baseline (and any previously persisted overlay) untouched, so an offline start
 * degrades to "static catalog" instead of "broken provider". The listing takes
 * no credential, which is why this layer has none to read.
 */
export async function fetchAskdiandianModels(
  baseUrl: string,
  context: RefreshModelsContext,
  timeoutMs = 8_000,
): Promise<AskdiandianModel[]> {
  if (!context.allowNetwork || context.signal.aborted) return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  context.signal.addEventListener("abort", onAbort, { once: true });

  try {
    const url = `${baseUrl.replace(/\/+$/, "")}/models`;
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) return [];
    return buildOverlay(parseListing(await response.json()), baseUrl);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
    context.signal.removeEventListener("abort", onAbort);
  }
}
