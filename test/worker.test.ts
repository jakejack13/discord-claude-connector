// Runs the built Worker in Cloudflare's local runtime, with Discord and Claude's client document simulated.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { Response } from "miniflare";
import { build, form, removeBuild, startLocal } from "../live/local.ts";

const ORIGIN = "https://connector.example.workers.dev";
const SERVER = "100000000000000001";
const OPEN = "200000000000000001";
const STAFF = "200000000000000002";
const MEMBER = "500000000000000001";
const STAFF_MEMBER = "500000000000000002";
const STRANGER = "500000000000000003";
const STAFF_ROLE = "700000000000000001";
const READ = String((1n << 10n) | (1n << 16n));
const VIEW = String(1n << 10n);

const channels = [
  { id: OPEN, type: 0, name: "open", guild_id: SERVER },
  {
    id: STAFF,
    type: 0,
    name: "staff",
    guild_id: SERVER,
    permission_overwrites: [
      { id: SERVER, allow: "0", deny: VIEW },
      { id: STAFF_ROLE, allow: VIEW, deny: "0" },
    ],
  },
];
const discordApi: Record<string, unknown> = {
  "/users/@me/guilds": [{ id: SERVER, name: "Test server" }],
  [`/guilds/${SERVER}`]: {
    id: SERVER,
    owner_id: "1",
    roles: [
      { id: SERVER, permissions: READ },
      { id: STAFF_ROLE, permissions: "0" },
    ],
  },
  [`/guilds/${SERVER}/members/${MEMBER}`]: { roles: [] },
  [`/guilds/${SERVER}/members/${STAFF_MEMBER}`]: { roles: [STAFF_ROLE] },
  [`/guilds/${SERVER}/channels`]: channels,
  [`/guilds/${SERVER}/threads/active`]: { threads: [] },
  [`/channels/${OPEN}`]: channels[0],
  [`/channels/${STAFF}`]: channels[1],
  [`/channels/${STAFF}/messages`]: [
    {
      id: "600000000000000001",
      type: 0,
      content: "private words",
      timestamp: "2026-12-23T12:00:00Z",
      author: { id: MEMBER, username: "ada-name" },
      mentions: [],
      attachments: [],
      embeds: [],
    },
  ],
};

/** When set, Discord answers the bot with this status. */
let outage = 0;

/** Answers the bot, and nobody else. */
function discord(path: string, request: Request) {
  if (outage) return new Response("private words", { status: outage });
  if (request.headers.get("authorization") !== "Bot bot-token") return new Response(null, { status: 401 });
  return discordApi[path] ? Response.json(discordApi[path]) : new Response(null, { status: 404 });
}

const settings = {
  DISCORD_BOT_TOKEN: "bot-token",
  DISCORD_CLIENT_ID: "1",
  DISCORD_SERVER_ID: SERVER,
  DISCORD_CHANNEL_IDS: `${OPEN},${STAFF}`,
};
const folder = build();
const local = startLocal({ folder, origin: ORIGIN, bindings: settings, discord });
const { send, authorizePath, approve, signIn } = local;
after(async () => {
  await local.stop();
  removeBuild(folder);
});

async function callTool(token: string, name: string, args = {}) {
  const response = await send("/mcp", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  assert.equal(response.status, 200);
  const body = await response.text();
  const json = body.startsWith("{") ? body : body.match(/^data: (\{.*)$/m)![1];
  const { result } = JSON.parse(json);
  return { isError: result.isError ?? false, text: result.content[0].text as string };
}

test("requires sign-in, and tells Claude where to do it", async () => {
  const response = await send("/mcp", { method: "POST" });
  assert.equal(response.status, 401);
  assert.match(response.headers.get("www-authenticate")!, /resource_metadata=/);
  assert.equal((await send("/mcp", { method: "POST", headers: { authorization: "Bearer made-up" } })).status, 401);
  const metadata = (await (await send("/.well-known/oauth-authorization-server")).json()) as Record<string, unknown>;
  assert.equal(metadata.client_id_metadata_document_supported, true);
  assert.equal(metadata.registration_endpoint, undefined);
});

test("asks for consent, then asks Discord only for the person's identity", async () => {
  const { html, discordUrl } = await approve();
  assert.match(html, /claude\.ai/);
  assert.doesNotMatch(html, /<test>/);
  assert.equal(discordUrl.origin + discordUrl.pathname, "https://discord.com/oauth2/authorize");
  assert.equal(discordUrl.searchParams.get("scope"), "identify");
  assert.equal(discordUrl.searchParams.get("redirect_uri"), `${ORIGIN}/callback`);
});

test("refuses apps other than Claude", async () => {
  for (const host of ["evil.example", "claude.ai.evil.example"]) {
    assert.equal((await send(authorizePath(`https://${host}/client`))).status, 403);
  }
});

test("each person gets only the channels they can read in Discord", async () => {
  const member = (await signIn(MEMBER)).access_token;
  const staff = (await signIn(STAFF_MEMBER)).access_token;
  const names = async (token: string) =>
    JSON.parse((await callTool(token, "list_channels", { server_id: SERVER })).text).map(
      (channel: { name: string }) => channel.name,
    );
  assert.deepEqual(JSON.parse((await callTool(member, "list_servers")).text), [{ id: SERVER, name: "Test server" }]);
  assert.deepEqual(await names(member), ["open"]);
  assert.deepEqual(await names(staff), ["open", "staff"]);
  assert.match((await callTool(member, "read_messages", { channel_id: STAFF })).text, /not available/);
  assert.equal((await callTool(staff, "read_messages", { channel_id: STAFF })).isError, false);
});

test("someone outside the server can sign in but gets nothing", async () => {
  const { access_token } = await signIn(STRANGER);
  assert.equal((await callTool(access_token, "list_servers")).text, "[]");
  assert.match((await callTool(access_token, "list_channels", { server_id: SERVER })).text, /not available/);
  assert.match((await callTool(access_token, "read_messages", { channel_id: OPEN })).text, /not available/);
});

test("refuses a callback from a different browser, a changed state or a reused one", async () => {
  const { state, cookie } = await approve();
  const callback = (values: Record<string, string>, headers = {}) =>
    send(`/callback?${new URLSearchParams({ code: STAFF_MEMBER, ...values })}`, { headers });
  assert.equal((await callback({ state })).status, 400);
  assert.equal((await callback({ state: `${state}x` }, { cookie })).status, 400);
  assert.equal((await callback({ state }, { cookie })).status, 302);
  assert.equal((await callback({ state }, { cookie })).status, 400);
});

test("sends the person back to Claude if they decline in Discord", async () => {
  const { state, cookie } = await approve();
  const back = await send(`/callback?${new URLSearchParams({ error: "access_denied", state })}`, {
    headers: { cookie },
  });
  assert.match(back.headers.get("location")!, /^https:\/\/claude\.ai\/.*error=access_denied/);
});

test("a refreshed sign-in stays the same person", async () => {
  const { refresh_token } = await signIn(MEMBER);
  const response = await send("/token", form({ grant_type: "refresh_token", refresh_token, client_id: local.CLIENT }));
  const { access_token } = (await response.json()) as { access_token: string };
  assert.deepEqual(
    JSON.parse((await callTool(access_token, "list_channels", { server_id: SERVER })).text).map(
      ({ id }: { id: string }) => id,
    ),
    [OPEN],
  );
});

test("keeps the account ID for 30 days, and nothing else about the person or what they read", async () => {
  const { access_token } = await signIn(STAFF_MEMBER);
  assert.match((await callTool(access_token, "read_messages", { channel_id: STAFF })).text, /private words/);
  await send("/callback?code=1&state=wrong");

  const store = await local.storage();
  const { keys } = await store.list();
  const values = await Promise.all(keys.map(({ name }) => store.get(name)));
  const kept = JSON.stringify([keys, values, local.logs]);
  for (const secret of ["private words", "ada-name", "staff", "discord-token", "bot-token"]) {
    assert.ok(!kept.includes(secret), secret);
  }
  const withAccount = keys.filter(({ name }, i) => `${name} ${values[i]}`.includes(STAFF_MEMBER));
  assert.ok(withAccount.length > 0);
  const limit = Date.now() / 1000 + 30 * 24 * 60 * 60 + 60;
  assert.ok(withAccount.every(({ expiration }) => expiration && expiration <= limit));
});

test("logs one fixed phrase for each failure, and nothing when someone is refused", async () => {
  const { access_token } = await signIn(MEMBER);
  const logged = async (run: () => Promise<unknown>) => {
    local.logs.length = 0;
    await run();
    return [...local.logs];
  };
  const withStatus = (status: number) =>
    logged(async () => {
      outage = status;
      try {
        assert.equal((await callTool(access_token, "list_servers")).isError, true);
      } finally {
        outage = 0;
      }
    });
  assert.deepEqual(await withStatus(401), ["Bot token rejected"]);
  assert.deepEqual(await withStatus(429), ["Discord unavailable"]);
  assert.deepEqual(await withStatus(500), ["Discord unavailable"]);
  assert.deepEqual(await withStatus(400), ["Unexpected error"]);
  // An answer that can't be read, which the error's own text would quote.
  assert.deepEqual(await withStatus(200), ["Unexpected error"]);

  const { state, cookie } = await approve();
  const wrongForm = { method: "POST", headers: { "content-type": "text/plain" }, body: "private words" };
  assert.deepEqual(await logged(() => send("/authorize", wrongForm)), ["Sign-in failed"]);
  const refusals = async () => {
    await callTool(access_token, "read_messages", { channel_id: STAFF });
    await callTool(access_token, "read_messages", { channel_id: OPEN, before: "private words" });
    await callTool("made-up", "list_servers").catch(() => {});
    await send(`/callback?${new URLSearchParams({ error: "access_denied", state })}`, { headers: { cookie } });
    await send("/authorize?client_id=private-words");
    await send("/token", { method: "POST", body: "private words" });
  };
  assert.deepEqual(await logged(refusals), []);
});

test("does nothing until every setting is filled in", async () => {
  const unfinished = startLocal({ folder, origin: ORIGIN, bindings: { ...settings, DISCORD_CHANNEL_IDS: " " } });
  try {
    const response = await unfinished.send("/mcp");
    assert.equal(response.status, 503);
    assert.match(await response.text(), /DISCORD_CHANNEL_IDS/);
  } finally {
    await unfinished.stop();
  }
});
