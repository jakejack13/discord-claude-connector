// Checks that the privacy policy tells members when it last changed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("the privacy policy starts with the date it was last updated", () => {
  const policy = readFileSync(new URL("../PRIVACY.md", import.meta.url), "utf8");
  const date = policy.match(/^# Privacy\n\nLast updated: (\d{1,2} [A-Z][a-z]+ \d{4})\n/)?.[1];
  assert.ok(date && !Number.isNaN(Date.parse(date)));
});
