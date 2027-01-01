// Uses the staging connector over the internet, as any Discord user. Nobody signs in with Discord: a local copy of the
// connector makes a sign-in for that person, and its record is copied into staging's storage. It lasts an hour.
import assert from "node:assert/strict";
import type { Discord } from "../src/discord.ts";
import { FAILURES } from "../src/failures.ts";
import { build, removeBuild, startLocal } from "./local.ts";

/** What each tool returns, by the name of the method behind it. */
export type Tools = Pick<
  Discord,
  "listServers" | "listChannels" | "readMessages" | "listPins" | "listArchivedThreads" | "searchMessages"
>;

/** Calls Cloudflare's API with the staging account's token. */
async function cloudflare<T>(path: string, init?: RequestInit): Promise<T> {
  const { CLOUDFLARE_API_BASE_URL, CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN } = process.env;
  const base = CLOUDFLARE_API_BASE_URL ?? "https://api.cloudflare.com/client/v4";
  const response = await fetch(`${base}/accounts/${CLOUDFLARE_ACCOUNT_ID}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${CLOUDFLARE_API_TOKEN}`, "content-type": "application/json" },
  });
  assert.ok(response.ok, `Cloudflare returned an error (${response.status}).`);
  return ((await response.json()) as { result: T }).result;
}

interface LogRecord {
  $metadata: { message?: string };
}

/** Everything in staging's logs since this time. */
export async function readRecords(from: number): Promise<LogRecord[]> {
  const { events } = await cloudflare<{ events?: { events?: LogRecord[] } }>("/workers/observability/telemetry/query", {
    method: "POST",
    body: JSON.stringify({
      queryId: "staging-logs",
      timeframe: { from, to: Date.now() },
      view: "events",
      limit: 100,
      dry: true,
      parameters: {},
    }),
  });
  return events?.events ?? [];
}

/** Refuses a record that isn't one of the connector's phrases, or that holds any of these values. */
export function checkRecords(records: LogRecord[], secrets: string[]) {
  for (const record of records) {
    assert.ok((record.$metadata.message ?? "") in FAILURES, "The logs hold something other than a fixed phrase.");
    const text = JSON.stringify(record);
    assert.ok(!secrets.some((secret) => text.includes(secret)), "The logs hold something about a request or a person.");
  }
}

const callTool = (address: string, token: string, name: string, args: object) =>
  fetch(new URL("/mcp", address), {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    signal: AbortSignal.timeout(30_000),
  });

/** Makes a sign-in for each person, and returns the connector's tools as that person sees them. */
export async function openStaging(address: string, viewerIds: string[]): Promise<Tools[]> {
  const folder = build();
  const settings = ["DISCORD_BOT_TOKEN", "DISCORD_CLIENT_ID", "DISCORD_SERVER_ID", "DISCORD_CHANNEL_IDS"];
  const local = startLocal({
    folder,
    origin: new URL(address).origin,
    // The local copy never uses these, because it only makes sign-ins.
    bindings: Object.fromEntries(settings.map((name) => [name, "unused"])),
  });
  const tokens: string[] = [];
  try {
    for (const id of viewerIds) tokens.push((await local.signIn(id)).access_token);
    const storage = await local.storage();
    const { keys } = await storage.list({ prefix: "token:" });
    const records = await Promise.all(
      keys.map(async ({ name, expiration }) => ({ key: name, value: await storage.get(name), expiration })),
    );
    assert.ok(records.length === viewerIds.length && records.every(({ expiration }) => expiration));

    const { bindings } = await cloudflare<{ bindings: { name: string; namespace_id?: string }[] }>(
      "/workers/scripts/discord-claude-connector/settings",
    );
    const id = bindings.find(({ name }) => name === "OAUTH_KV")?.namespace_id;
    assert.ok(id, "Staging has no sign-in storage.");
    await cloudflare(`/storage/kv/namespaces/${id}/bulk`, { method: "PUT", body: JSON.stringify(records) });
  } finally {
    await local.stop();
    removeBuild(folder);
  }
  return Promise.all(tokens.map((token) => toolsFor(address, token)));
}

async function toolsFor(address: string, token: string): Promise<Tools> {
  // A new record can take up to a minute to reach every Cloudflare location.
  for (let attempt = 1; (await callTool(address, token, "list_servers", {})).status === 401; attempt++) {
    assert.ok(attempt < 10, "Staging does not accept the test sign-in.");
    await new Promise((resolve) => setTimeout(resolve, 10_000));
  }
  const use = async (name: string, args: object = {}, attempt = 1) => {
    const response = await callTool(address, token, name, args);
    assert.equal(response.status, 200, `Staging returned an error (${response.status}).`);
    const body = await response.text();
    const { result } = JSON.parse(body.startsWith("{") ? body : (body.match(/^data: (\{.*)$/m)?.[1] ?? ""));
    const { text } = result.content[0];
    // Discord limits quick bursts of searches, and prepares a server the first time it is searched.
    if (result.isError && attempt < 12 && /rate limiting|still preparing/.test(text)) {
      await new Promise((resolve) => setTimeout(resolve, 10_000));
      return use(name, args, attempt + 1);
    }
    // The connector's own words, which are the same as when its code is called directly.
    if (result.isError) throw new Error(text);
    return JSON.parse(text);
  };
  return {
    listServers: () => use("list_servers"),
    listChannels: (server_id) => use("list_channels", { server_id }),
    readMessages: (channel_id, options) => use("read_messages", { channel_id, ...options }),
    listPins: (channel_id, before) => use("list_pins", { channel_id, before }),
    listArchivedThreads: (channel_id, before) => use("list_archived_threads", { channel_id, before }),
    searchMessages: (server_id, query, { channelId, ...options }) =>
      use("search_messages", { server_id, query, channel_id: channelId, ...options }),
  };
}
