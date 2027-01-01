// Finds out where the connector is.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/** LIVE_ADDRESS if it is given. After a deploy, Wrangler says instead: it writes one JSON object per line to a file. */
export function deployedAddress(): string {
  const { LIVE_ADDRESS, WRANGLER_OUTPUT_FILE_PATH: output } = process.env;
  if (LIVE_ADDRESS) return LIVE_ADDRESS;
  assert.ok(output, "Neither LIVE_ADDRESS nor WRANGLER_OUTPUT_FILE_PATH is set.");
  const deploy = readFileSync(output, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { type: string; targets?: string[] })
    .find(({ type }) => type === "deploy");
  const address = deploy?.targets?.[0];
  assert.ok(address, "Wrangler did not say where it deployed the connector.");
  return address;
}
