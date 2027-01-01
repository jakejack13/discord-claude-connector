// Checks a connector after a deploy, live or staging, and the live one every hour: it answers, and it refuses anyone who
// isn't signed in.
import assert from "node:assert/strict";
import { test } from "node:test";
import { deployedAddress } from "./address.ts";

const address = deployedAddress();

/** A new version can take a moment to answer, so this retries outages. It never retries an answer it dislikes. */
async function send(path: string, init?: RequestInit): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    const signal = AbortSignal.timeout(10_000);
    const response = await fetch(new URL(path, address), { ...init, signal }).catch(() => undefined);
    if (response && response.status < 500) return response;
    if (attempt === 6) throw new Error(`The connector is not answering (${response?.status ?? "no response"}).`);
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
}

const callTool = (headers = {}) =>
  send("/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "list_servers", arguments: {} },
    }),
  });

test("tells Claude where to sign in", async () => {
  const response = await send("/.well-known/oauth-authorization-server");
  assert.equal(response.status, 200);
  const { authorization_endpoint } = (await response.json()) as { authorization_endpoint?: string };
  assert.equal(authorization_endpoint, new URL("/authorize", address).href);
});

test("refuses anyone who isn't signed in", async () => {
  assert.equal((await callTool()).status, 401);
  assert.equal((await callTool({ authorization: "Bearer made-up" })).status, 401);
});
