#!/usr/bin/env node
/**
 * Regenerate the model table in README.md from catalog.ts.
 *
 * The README never hand-maintains counts: `npm run readme:check` fails when the
 * marker region differs from the catalog, so a catalog edit cannot ship with a
 * stale table.
 *
 *   node scripts/sync-readme-model-table.mjs          # rewrite the region
 *   node scripts/sync-readme-model-table.mjs --check  # exit 1 when stale
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PKG_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const README = join(PKG_ROOT, "README.md");
const BEGIN = "<!-- MODELS:BEGIN -->";
const END = "<!-- MODELS:END -->";

const { CATALOG, MAX_TOKENS_RESERVE } = await import(join(PKG_ROOT, "catalog.ts"));

function render() {
  const header =
    "| id | context | max out | list price (USD/1M in/out) | published to pi | notes |\n" +
    "|---|---|---|---|---|---|";
  const rows = CATALOG.map((entry) => {
    // The window is documented, not enforced-measured (cap oracle dead); the
    // output number is a reserve of the shared window, not an advertised cap.
    const context = `${entry.contextWindow.toLocaleString("en-US")} †`;
    const maxOut = `${entry.maxTokens.toLocaleString("en-US")} §`;
    const list = `$${entry.usd.input.toFixed(2)} / $${entry.usd.output.toFixed(2)}`;
    const published = "$0 / $0 (free trial)";
    const notes = "reserve of the shared 512K window, not a measured cap";
    return `| \`${entry.id}\` | ${context} | ${maxOut} | ${list} | ${published} | ${notes} |`;
  });
  return [header, ...rows].join("\n");
}

const current = readFileSync(README, "utf8");
const beginAt = current.indexOf(BEGIN);
const endAt = current.indexOf(END);
if (beginAt === -1 || endAt === -1 || endAt < beginAt) {
  console.error("sync-readme: MODELS markers not found in README.md");
  process.exit(1);
}

const next = `${BEGIN}\n${render()}\n${END}`;
const updated = current.slice(0, beginAt) + next + current.slice(endAt + END.length);

if (process.argv.includes("--check")) {
  if (updated === current) {
    console.log(`readme: model table is in sync with catalog.ts (maxTokens reserve ${MAX_TOKENS_RESERVE.toLocaleString("en-US")})`);
    process.exit(0);
  }
  console.error("readme: model table is STALE — run `node scripts/sync-readme-model-table.mjs`");
  process.exit(1);
}

writeFileSync(README, updated);
console.log(`readme: wrote ${CATALOG.length} model rows`);
