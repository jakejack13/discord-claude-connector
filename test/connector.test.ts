import assert from "node:assert/strict";
import { test } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { Discord, type Ids, parseIds, toMessageId } from "../src/discord.ts";
import { createServer } from "../src/server.ts";

const SERVER = "100000000000000001";
const GENERAL = "200000000000000001";
const SECRET = "200000000000000002";
const THREAD = "300000000000000001";
const ELSEWHERE = "400000000000000001";

const channels = [
  { id: GENERAL, type: 0, name: "general", guild_id: SERVER },
  { id: SECRET, type: 0, name: "secret", guild_id: SERVER },
  { id: "200000000000000003", type: 4, name: "A category", guild_id: SERVER },
];
const thread = { id: THREAD, type: 11, name: "ideas", guild_id: SERVER, parent_id: GENERAL };
const ada = { id: "500000000000000001", username: "ada", global_name: "Ada" };
const message = (id: string, content: string, type = 0) => ({
  id, type, content, timestamp: "2026-12-23T12:00:00Z", author: ada, mentions: [ada], attachments: [], embeds: [],
});

const routes: Record<string, unknown> = {
  "/users/@me/guilds": [{ id: SERVER, name: "Test server" }, { id: "999999999999999999", name: "Not connected" }],
  [`/guilds/${SERVER}/channels`]: channels,
  [`/guilds/${SERVER}/threads/active`]: { threads: [thread] },
  [`/channels/${GENERAL}`]: channels[0],
  [`/channels/${SECRET}`]: channels[1],
  [`/channels/${THREAD}`]: thread,
  [`/channels/${ELSEWHERE}`]: { id: ELSEWHERE, type: 0, name: "other", guild_id: "999999999999999999" },
  [`/channels/${GENERAL}/messages`]: [
    message("600000000000000002", `second <@${ada.id}>`),
    message("600000000000000001", "first"),
  ],
  [`/channels/${THREAD}/messages`]: [],
};

async function connect(channelIds: Ids = "all", override?: (url: URL) => Response | undefined) {
  const requests: { url: URL; init?: RequestInit }[] = [];
  const fakeFetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    requests.push({ url, init });
    const body = routes[url.pathname.replace("/api/v10", "")];
    return override?.(url) ?? (body ? Response.json(body) : new Response(null, { status: 404 }));
  };
  const discord = new Discord({ token: "secret-token", serverIds: [SERVER], channelIds, viewerId: null }, fakeFetch);
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([createServer(discord).connect(a), client.connect(b)]);

  const call = async (name: string, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[])[0].text;
    return { isError: result.isError ?? false, text, data: result.isError ? undefined : JSON.parse(text) };
  };
  return { client, call, requests };
}

test("offers only read-only tools", async () => {
  const { tools } = await (await connect()).client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name), ["list_servers", "list_channels", "read_messages"]);
  assert.ok(tools.every((tool) => tool.annotations?.readOnlyHint));
});

test("lists only connected servers", async () => {
  const { data } = await (await connect()).call("list_servers");
  assert.deepEqual(data, [{ id: SERVER, name: "Test server" }]);
});

test("lists channels and threads, without categories", async () => {
  const { data } = await (await connect()).call("list_channels", { server_id: SERVER });
  assert.deepEqual(data.map((c: { name: string }) => c.name), ["general", "secret", "ideas"]);
  assert.equal(data[2].parent, "general");
});

test("reads messages oldest first, with names for mentions, using only GET", async () => {
  const { call, requests } = await connect();
  const { data } = await call("read_messages", { channel_id: GENERAL });
  assert.deepEqual(data.messages.map((m: { content: string }) => m.content), ["first", "second @Ada"]);
  assert.ok(requests.every(({ init }) => (init?.method ?? "GET") === "GET"));
  assert.equal(requests.at(-1)?.url.searchParams.get("limit"), "50");
});

test("names attachments without linking to them", async () => {
  const attachment = { filename: "plan.pdf", url: "https://cdn.discordapp.com/attachments/1/2/plan.pdf?ex=1" };
  const { call } = await connect("all", (url) =>
    url.pathname.endsWith("/messages")
      ? Response.json([{ ...message("600000000000000001", "see file"), attachments: [attachment] }])
      : undefined,
  );
  const { data, text } = await call("read_messages", { channel_id: GENERAL });
  assert.deepEqual(data.messages[0].attachments, ["plan.pdf"]);
  assert.doesNotMatch(text, /cdn\.discordapp/);
});

test("labels Discord's own notices, and only those", async () => {
  const { call } = await connect("all", (url) =>
    url.pathname.endsWith("/messages")
      ? Response.json([
          message("600000000000000004", "", 99),
          message("600000000000000003", "", 7),
          message("600000000000000002", "a reply", 19),
          message("600000000000000001", "hello"),
        ])
      : undefined,
  );
  const { data } = await call("read_messages", { channel_id: GENERAL });
  assert.deepEqual(
    data.messages.map((m: { system_event?: string }) => m.system_event),
    [undefined, undefined, "joined the server", "Discord system message (type 99)"],
  );
});

test("the channel list limits both tools and includes threads", async () => {
  const { call, requests } = await connect([GENERAL]);
  const { data } = await call("list_channels", { server_id: SERVER });
  assert.deepEqual(data.map((c: { name: string }) => c.name), ["general", "ideas"]);
  assert.equal((await call("read_messages", { channel_id: THREAD })).isError, false);
  assert.equal((await call("read_messages", { channel_id: SECRET })).isError, true);
  assert.ok(!requests.some(({ url }) => url.pathname.endsWith(`${SECRET}/messages`)));
});

test("refuses channels in other servers", async () => {
  const { call, requests } = await connect();
  assert.equal((await call("read_messages", { channel_id: ELSEWHERE })).isError, true);
  assert.ok(!requests.some(({ url }) => url.pathname.endsWith("/messages")));
});

test("reads the settings as a list or the word all, and blank as nothing", () => {
  assert.deepEqual(parseIds(` ${GENERAL}, ${SECRET},`), [GENERAL, SECRET]);
  assert.equal(parseIds(" All "), "all");
  for (const blank of [undefined, "", " ", ","]) assert.deepEqual(parseIds(blank), []);
  assert.deepEqual(parseIds(`all,${GENERAL}`), ["all", GENERAL]);
});

test("accepts a time or a message ID as a position", async () => {
  // The example from Discord's documentation of its ID format.
  assert.equal(BigInt(toMessageId("2016-04-30T11:18:25.796Z")) >> 22n, 175928847299117063n >> 22n);
  assert.equal(toMessageId(GENERAL), GENERAL);
  assert.throws(() => toMessageId("yesterday"));
  const { call } = await connect();
  assert.equal((await call("read_messages", { channel_id: GENERAL, before: GENERAL, after: GENERAL })).isError, true);
});

test("retries once after a short rate limit", async () => {
  let limited = false;
  const { call } = await connect("all", () => {
    if (limited) return undefined;
    limited = true;
    return new Response(null, { status: 429, headers: { "retry-after": "0.01" } });
  });
  assert.equal((await call("read_messages", { channel_id: GENERAL })).isError, false);
});

test("explains Discord errors without revealing the token", async () => {
  const { call } = await connect("all", () => new Response(null, { status: 401 }));
  const result = await call("list_channels", { server_id: SERVER });
  assert.equal(result.isError, true);
  assert.match(result.text, /rejected the bot token/);
  assert.doesNotMatch(result.text, /secret-token/);
});
