// Finds out where a deploy put the connector.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/** Wrangler writes what it deployed to this file, one JSON object per line. */
export function deployedAddress(): string {
  const output = process.env.WRANGLER_OUTPUT_FILE_PATH;
  assert.ok(output, "WRANGLER_OUTPUT_FILE_PATH is not set.");
  const deploy = readFileSync(output, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { type: string; targets?: string[] })
    .find(({ type }) => type === "deploy");
  const address = deploy?.targets?.[0];
  assert.ok(address, "Wrangler did not say where it deployed the connector.");
  return address;
}
