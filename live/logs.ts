// Causes an error in the staging connector, then checks everything Cloudflare kept about the last few minutes.
// CI logs are public, so this prints the names of the fields that Cloudflare keeps, but never their values.
import assert from "node:assert/strict";
import { test } from "node:test";
import { deployedAddress } from "./address.ts";
import { checkRecords, readRecords } from "./staging.ts";

test("the logs hold only fixed phrases, and nothing about a request or a person", async () => {
  const { TEST_MEMBER_ID } = process.env;
  assert.ok(TEST_MEMBER_ID, "TEST_MEMBER_ID is not set.");
  // The address this runs from, as Cloudflare sees it.
  const trace = await (await fetch("https://cloudflare.com/cdn-cgi/trace")).text();
  const ip = trace.match(/^ip=(.+)$/m)?.[1];
  assert.ok(ip, "Cloudflare did not say which address this runs from.");

  // A form that can't be read makes the sign-in fail. The marker shows whether any of the request is kept.
  const marker = crypto.randomUUID();
  const url = new URL(`/authorize?code=${marker}`, deployedAddress());
  const headers = { "content-type": "text/plain", "user-agent": marker, "x-test": marker };
  assert.equal((await fetch(url, { method: "POST", headers, body: marker })).status, 502);

  for (let attempt = 1; ; attempt++) {
    // The access checks ran just before this, so their requests are covered too.
    const records = await readRecords(Date.now() - 15 * 60_000);
    checkRecords(records, [marker, ip, TEST_MEMBER_ID]);
    if (records.some(({ $metadata }) => $metadata.message === "Sign-in failed")) {
      const names = new Set<string>();
      JSON.stringify(records, (key, value) => {
        if (key && !/^\d+$/.test(key)) names.add(key);
        return value;
      });
      console.log(`Cloudflare keeps: ${[...names].sort().join(", ")}`);
      return;
    }
    assert.ok(attempt < 12, "The error never reached the logs.");
    await new Promise((resolve) => setTimeout(resolve, 10_000));
  }
});
