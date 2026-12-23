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
const guild = { id: SERVER, owner_id: "1", roles: [{ id: "700000000000000001", name: "Crew", permissions: "0" }] };
const ada = { id: "500000000000000001", username: "ada", global_name: "Ada" };
const message = (id: string, content: string, type = 0) => ({
  id,
  type,
  content,
  channel_id: GENERAL,
  timestamp: "2026-12-23T12:00:00Z",
  author: ada,
  mentions: [ada],
  attachments: [],
  embeds: [],
});

const routes: Record<string, unknown> = {
  "/users/@me/guilds": [
    { id: SERVER, name: "Test server" },
    { id: "999999999999999999", name: "Not connected" },
  ],
  [`/guilds/${SERVER}`]: guild,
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
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ["list_servers", "list_channels", "list_archived_threads", "list_pins", "read_messages", "search_messages"],
  );
  assert.ok(tools.every((tool) => tool.annotations?.readOnlyHint));
});

test("lists only connected servers", async () => {
  const { data } = await (await connect()).call("list_servers");
  assert.deepEqual(data, [{ id: SERVER, name: "Test server" }]);
});

test("lists channels and threads, without categories", async () => {
  const { data } = await (await connect()).call("list_channels", { server_id: SERVER });
  assert.deepEqual(
    data.map((c: { name: string }) => c.name),
    ["general", "secret", "ideas"],
  );
  assert.equal(data[2].parent, "general");
});

test("reads messages oldest first, with names for mentions, using only GET", async () => {
  const { call, requests } = await connect();
  const { data } = await call("read_messages", { channel_id: GENERAL });
  assert.deepEqual(
    data.messages.map((m: { content: string }) => m.content),
    ["first", "second @Ada"],
  );
  assert.ok(requests.every(({ init }) => (init?.method ?? "GET") === "GET"));
  assert.equal(requests.at(-1)?.url.searchParams.get("limit"), "50");
});

/** Reads one message made from these fields. */
async function readOne(fields: object) {
  const { call } = await connect("all", (url) =>
    url.pathname.endsWith("/messages")
      ? Response.json([{ ...message("600000000000000001", ""), ...fields }])
      : undefined,
  );
  return (await call("read_messages", { channel_id: GENERAL })).data.messages[0];
}

const FORUM = "200000000000000004";
const OLD_POST = "300000000000000002";
const archivedAt = "2026-11-01T12:00:00.123456+00:00";

/** A server whose only channel is a forum with one archived post. */
const forumServer = (url: URL) => {
  const forum = { id: FORUM, type: 15, name: "help", guild_id: SERVER };
  const post = {
    id: OLD_POST,
    type: 11,
    name: "Old post",
    guild_id: SERVER,
    parent_id: FORUM,
    thread_metadata: { archived: true, archive_timestamp: archivedAt },
  };
  const body = {
    [`/guilds/${SERVER}/channels`]: [forum],
    [`/guilds/${SERVER}/threads/active`]: { threads: [] },
    [`/channels/${FORUM}`]: forum,
    [`/channels/${OLD_POST}`]: post,
    [`/channels/${OLD_POST}/messages`]: [message("600000000000000001", "the answer")],
    [`/channels/${FORUM}/threads/archived/public`]: { threads: [post], members: [], has_more: true },
  }[url.pathname.replace("/api/v10", "")];
  return body && Response.json(body);
};

test("lists forums and their archived posts, which can then be read", async () => {
  const { call, requests } = await connect("all", forumServer);
  assert.equal((await call("list_channels", { server_id: SERVER })).data[0].type, "forum");
  const { data } = await call("list_archived_threads", { channel_id: FORUM });
  assert.deepEqual(data, {
    channel: "help",
    threads: [{ id: OLD_POST, name: "Old post", archived: archivedAt }],
    has_more: true,
  });
  await call("list_archived_threads", { channel_id: FORUM, before: archivedAt });
  assert.equal(requests.at(-1)?.url.searchParams.get("before"), archivedAt);
  assert.equal((await call("read_messages", { channel_id: OLD_POST })).data.messages[0].content, "the answer");
});

test("explains how to read a forum, and that a thread has no threads", async () => {
  const { call } = await connect("all", forumServer);
  assert.match((await call("read_messages", { channel_id: FORUM })).text, /list_archived_threads/);
  assert.match((await call("list_archived_threads", { channel_id: OLD_POST })).text, /can't have threads/);
});

test("lists pinned messages with when they were pinned", async () => {
  const pinned_at = "2026-12-20T12:00:00.123456+00:00";
  const { call, requests } = await connect("all", (url) =>
    url.pathname.endsWith(`/${GENERAL}/messages/pins`)
      ? Response.json({ items: [{ pinned_at, message: message("600000000000000001", "rules") }], has_more: false })
      : undefined,
  );
  const { data } = await call("list_pins", { channel_id: GENERAL, before: pinned_at });
  assert.equal(data.channel, "general");
  assert.equal(data.has_more, false);
  assert.deepEqual([data.pins[0].pinned_at, data.pins[0].content], [pinned_at, "rules"]);
  assert.equal(requests.at(-1)?.url.searchParams.get("before"), pinned_at);
});

test("searches, waiting briefly if Discord is still indexing", async () => {
  let waits = 1;
  const { call, requests } = await connect("all", (url) => {
    if (!url.pathname.endsWith("/messages/search")) return undefined;
    if (waits-- > 0) return Response.json({ code: 110000, retry_after: 0.01 }, { status: 202 });
    return Response.json({ messages: [[message("600000000000000001", "the plan")]], total_results: 71 });
  });
  const search = { server_id: SERVER, query: "plan", after: "2026-12-01T00:00:00Z" };
  const { data, text } = await call("search_messages", search);
  assert.deepEqual([data[0].channel, data[0].channel_id, data[0].content], ["general", GENERAL, "the plan"]);
  assert.doesNotMatch(text, /71/);
  const { searchParams } = requests.at(-1)!.url;
  assert.equal(searchParams.get("content"), "plan");
  assert.equal(searchParams.get("min_id"), toMessageId(search.after));
  waits = 2;
  assert.match((await call("search_messages", search)).text, /still preparing/);
});

test("links to each message", async () => {
  assert.equal((await readOne({})).link, `https://discord.com/channels/${SERVER}/${GENERAL}/600000000000000001`);
});

test("marks edits and messages from bots and webhooks", async () => {
  const plain = await readOne({ edited_timestamp: null });
  assert.equal("edited" in plain || "bot" in plain, false);
  const edited = "2026-12-23T13:00:00Z";
  assert.equal((await readOne({ edited_timestamp: edited })).edited, edited);
  assert.equal((await readOne({ author: { ...ada, bot: true } })).bot, true);
  assert.equal((await readOne({ webhook_id: "800000000000000001" })).bot, true);
});

test("names mentioned channels and roles, and leaves unknown ones alone", async () => {
  const { content } = await readOne({ content: `<#${GENERAL}> <@&700000000000000001> <#1> <@&1> <@1>` });
  assert.equal(content, "#general @Crew <#1> <@&1> <@1>");
});

test("doesn't look for mentions inside names", async () => {
  const { content } = await readOne({
    content: `<@${ada.id}>`,
    mentions: [{ ...ada, global_name: `<#${GENERAL}>` }],
  });
  assert.equal(content, `@<#${GENERAL}>`);
});

test("counts reactions without saying who reacted", async () => {
  const { reactions } = await readOne({ reactions: [{ emoji: { id: null, name: "🔥" }, count: 2, me: true }] });
  assert.deepEqual(reactions, [{ emoji: "🔥", count: 2 }]);
});

test("shows polls, and unknown results as missing", async () => {
  const poll = {
    question: { text: "Lunch?" },
    expiry: "2026-12-24T12:00:00Z",
    allow_multiselect: false,
    answers: [
      { answer_id: 1, poll_media: { text: "Pizza", emoji: { name: "🍕" } } },
      { answer_id: 2, poll_media: { text: "Soup" } },
    ],
  };
  const results = { is_finalized: true, answer_counts: [{ id: 1, count: 3, me_voted: false }] };
  assert.deepEqual((await readOne({ poll: { ...poll, results } })).poll, {
    question: "Lunch?",
    multiple_choice: false,
    ends: poll.expiry,
    final: true,
    answers: [
      { text: "🍕 Pizza", votes: 3 },
      { text: "Soup", votes: 0 },
    ],
  });
  assert.deepEqual((await readOne({ poll })).poll.answers, [{ text: "🍕 Pizza" }, { text: "Soup" }]);
});

test("shows a forwarded message without pointing to its source", async () => {
  const forward = await readOne({
    message_reference: { type: 1, message_id: "600000000000000009", channel_id: SECRET },
    message_snapshots: [{ message: { content: "forwarded words" } }],
  });
  assert.equal(forward.content, "forwarded words");
  assert.equal(forward.forwarded, true);
  assert.doesNotMatch(JSON.stringify(forward), new RegExp(`600000000000000009|${SECRET}`));
  assert.equal(
    (await readOne({ type: 19, message_reference: { message_id: "600000000000000009" } })).reply_to,
    "600000000000000009",
  );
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
  assert.deepEqual(
    data.map((c: { name: string }) => c.name),
    ["general", "ideas"],
  );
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
