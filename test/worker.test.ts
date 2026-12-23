// Runs the built Worker in Cloudflare's local runtime, with Discord and Claude's client document simulated.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { convertV4MiniflareOptions, Miniflare, Response } from "miniflare";

const ORIGIN = "https://connector.example.workers.dev";
const CLIENT = "https://claude.ai/oauth/test-client";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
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

const sha256 = (value: string) => createHash("sha256").update(value).digest("base64url");

// Set when the browser is sent to Discord, and checked when the Worker exchanges the code.
let discordChallenge = "";

/** Every request the Worker makes. The sign-in code is simply the user's ID, and the token contains it. */
async function outbound(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.hostname !== "discord.com") {
    return Response.json({
      client_id: url.href,
      client_name: "Claude <test>",
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
    });
  }
  const path = url.pathname.replace("/api/v10", "");
  const authorization = request.headers.get("authorization");
  if (path === "/oauth2/token") {
    const form = new URLSearchParams(await request.text());
    if (sha256(form.get("code_verifier") ?? "") !== discordChallenge) return new Response(null, { status: 400 });
    return Response.json({ access_token: `discord-token-${form.get("code")}` });
  }
  if (path === "/users/@me") return Response.json({ id: authorization?.replace("Bearer discord-token-", "") });
  if (authorization !== "Bot bot-token") return new Response(null, { status: 401 });
  return discordApi[path] ? Response.json(discordApi[path]) : new Response(null, { status: 404 });
}

let folder: string;
let worker: Miniflare;
const logs: string[] = [];
const options = (bindings: Record<string, string>) =>
  convertV4MiniflareOptions({
    modules: true,
    modulesRoot: folder,
    scriptPath: join(folder, "worker.js"),
    compatibilityDate: "2026-12-01",
    compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
    kvNamespaces: ["OAUTH_KV"],
    bindings,
    outboundService: outbound as never,
    handleStructuredLogs: ({ message }) => logs.push(message),
  });
const settings = {
  DISCORD_BOT_TOKEN: "bot-token",
  DISCORD_CLIENT_ID: "1",
  DISCORD_SERVER_ID: SERVER,
  DISCORD_CHANNEL_IDS: `${OPEN},${STAFF}`,
};

before(() => {
  folder = mkdtempSync(join(tmpdir(), "worker-"));
  execFileSync("pnpm", ["exec", "wrangler", "deploy", "--dry-run", "--outdir", folder], {
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
    stdio: "pipe",
  });
  worker = new Miniflare(options(settings));
});
after(async () => {
  await worker.dispose();
  rmSync(folder, { recursive: true });
});

const send = (path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
  worker.dispatchFetch(ORIGIN + path, { redirect: "manual", ...init });
const form = (values: Record<string, string>) => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: String(new URLSearchParams(values)),
});
const cookies = (response: { headers: { getSetCookie(): string[] } }) =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");

const verifier = "v".repeat(64);
const authorizePath = (clientId = CLIENT) =>
  `/authorize?${new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT,
    response_type: "code",
    state: "s",
    resource: `${ORIGIN}/mcp`,
    code_challenge: sha256(verifier),
    code_challenge_method: "S256",
  })}`;

/** Opens the consent page and approves it. Returns where Discord would send the person back to, and their cookies. */
async function approve() {
  const page = await send(authorizePath());
  const html = await page.text();
  assert.equal(page.status, 200, html);
  const handle = html.match(/name="handle" value="([^"]+)"/)![1];
  const post = form({ handle, decision: "approve" });
  const redirect = await send("/authorize", { ...post, headers: { ...post.headers, cookie: cookies(page) } });
  const discordUrl = new URL(redirect.headers.get("location")!);
  discordChallenge = discordUrl.searchParams.get("code_challenge")!;
  return { html, discordUrl, state: discordUrl.searchParams.get("state")!, cookie: cookies(redirect) };
}

async function signIn(userId: string) {
  const { state, cookie } = await approve();
  const back = await send(`/callback?${new URLSearchParams({ code: userId, state })}`, { headers: { cookie } });
  const location = new URL(back.headers.get("location")!);
  assert.equal(location.origin + location.pathname, REDIRECT);
  const token = await send(
    "/token",
    form({
      grant_type: "authorization_code",
      code: location.searchParams.get("code")!,
      redirect_uri: REDIRECT,
      client_id: CLIENT,
      code_verifier: verifier,
    }),
  );
  return (await token.json()) as { access_token: string; refresh_token: string };
}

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
  const response = await send("/token", form({ grant_type: "refresh_token", refresh_token, client_id: CLIENT }));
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

  const store = await worker.getKVNamespace("OAUTH_KV");
  const { keys } = await store.list();
  const values = await Promise.all(keys.map(({ name }) => store.get(name)));
  const kept = JSON.stringify([keys, values, logs]);
  for (const secret of ["private words", "ada-name", "staff", "discord-token", "bot-token"]) {
    assert.ok(!kept.includes(secret), secret);
  }
  const withAccount = keys.filter(({ name }, i) => `${name} ${values[i]}`.includes(STAFF_MEMBER));
  assert.ok(withAccount.length > 0);
  const limit = Date.now() / 1000 + 30 * 24 * 60 * 60 + 60;
  assert.ok(withAccount.every(({ expiration }) => expiration && expiration <= limit));
});

test("does nothing until every setting is filled in", async () => {
  const unfinished = new Miniflare(options({ ...settings, DISCORD_CHANNEL_IDS: " " }));
  try {
    const response = await unfinished.dispatchFetch(`${ORIGIN}/mcp`);
    assert.equal(response.status, 503);
    assert.match(await response.text(), /DISCORD_CHANNEL_IDS/);
  } finally {
    await unfinished.dispose();
  }
});
