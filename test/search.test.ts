// Discord searches with the bot's access, so these check that nothing hidden comes back.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Discord, type Ids } from "../src/discord.ts";

const SERVER = "100000000000000001";
const OTHER_SERVER = "100000000000000002";
const OPEN = "200000000000000001";
const STAFF = "200000000000000002";
const FORUM = "200000000000000003";
const CATEGORY = "200000000000000004";
const POST = "300000000000000001";
const STAFF_THREAD = "300000000000000002";
const PRIVATE_THREAD = "300000000000000003";
const VIEWER = "500000000000000001";
const STAFF_ROLE = "700000000000000001";
const READ = String((1n << 10n) | (1n << 16n));

const channels = [
  { id: CATEGORY, type: 4, name: "Category", guild_id: SERVER },
  { id: OPEN, type: 0, name: "open", guild_id: SERVER },
  {
    id: STAFF,
    type: 0,
    name: "staff",
    guild_id: SERVER,
    permission_overwrites: [
      { id: SERVER, allow: "0", deny: READ },
      { id: STAFF_ROLE, allow: READ, deny: "0" },
    ],
  },
  { id: FORUM, type: 15, name: "forum", guild_id: SERVER },
];
const threads = [
  { id: POST, type: 11, name: "post", guild_id: SERVER, parent_id: FORUM },
  { id: STAFF_THREAD, type: 11, name: "staff thread", guild_id: SERVER, parent_id: STAFF },
  { id: PRIVATE_THREAD, type: 12, name: "private thread", guild_id: SERVER, parent_id: OPEN },
];

/** Newer messages have a higher number. */
const message = (number: number, channel_id: string) => ({
  id: String(600000000000000000n + BigInt(number)),
  channel_id,
  type: 0,
  content: `message ${number}`,
  timestamp: "2026-12-23T12:00:00Z",
  author: { id: VIEWER, username: "ada" },
  mentions: [],
  attachments: [],
  embeds: [],
});

/** With ignoreFilter, Discord returns matches from every channel, whatever the search asked for. */
function setUp(
  messages: ReturnType<typeof message>[],
  { roles = [] as string[] | null, channelIds = "all" as Ids, ignoreFilter = false } = {},
) {
  const searches: URLSearchParams[] = [];
  const discord = new Discord({ token: "t", serverIds: [SERVER], channelIds, viewerId: VIEWER }, async (input) => {
    const { pathname, searchParams } = new URL(String(input));
    const path = pathname.replace("/api/v10", "");
    if (path === `/guilds/${SERVER}/messages/search`) {
      searches.push(searchParams);
      const wanted = searchParams.getAll("channel_id");
      const maxId = BigInt(searchParams.get("max_id") ?? 10n ** 19n);
      const matches = messages.filter(({ id, channel_id }) => {
        const parent = threads.find((thread) => thread.id === channel_id)?.parent_id ?? "";
        return BigInt(id) < maxId && (ignoreFilter || wanted.includes(channel_id) || wanted.includes(parent));
      });
      const page = matches.sort((a, b) => (a.id < b.id ? 1 : -1)).slice(0, Number(searchParams.get("limit")));
      return Response.json({ total_results: matches.length, messages: page.map((match) => [match]), threads });
    }
    const channel = [...channels, ...threads].find(({ id }) => path === `/channels/${id}`);
    const body =
      channel ??
      {
        [`/guilds/${SERVER}`]: {
          id: SERVER,
          owner_id: "1",
          roles: [
            { id: SERVER, name: "@everyone", permissions: READ },
            { id: STAFF_ROLE, name: "Staff", permissions: "0" },
          ],
        },
        [`/guilds/${SERVER}/members/${VIEWER}`]: roles && { roles },
        [`/guilds/${SERVER}/channels`]: channels,
      }[path];
    return body ? Response.json(body) : new Response(null, { status: 404 });
  });
  const search = async (options: { channelId?: string; limit?: number; before?: string } = {}, server = SERVER) =>
    (await discord.searchMessages(server, "message", { limit: 25, ...options })).map(({ content }) => content);
  return { discord, search, searches };
}

const everywhere = [
  message(5, OPEN),
  message(4, STAFF),
  message(3, POST),
  message(2, STAFF_THREAD),
  message(1, PRIVATE_THREAD),
];

test("searches only the channels the person can read, and their public threads", async () => {
  const { discord, search, searches } = setUp(everywhere);
  assert.deepEqual(await search(), ["message 5", "message 3"]);
  assert.deepEqual(searches[0].getAll("channel_id"), [OPEN, FORUM]);
  const [, post] = await discord.searchMessages(SERVER, "message", { limit: 25 });
  assert.deepEqual([post.channel, post.thread, post.channel_id], ["forum", "post", POST]);
  assert.deepEqual(await setUp(everywhere, { roles: [STAFF_ROLE] }).search(), [
    "message 5",
    "message 4",
    "message 3",
    "message 2",
  ]);
});

test("checks each result again, even if Discord returns more than was asked for", async () => {
  const unknown = message(6, "299999999999999999");
  assert.deepEqual(await setUp([...everywhere, unknown], { ignoreFilter: true }).search(), ["message 5", "message 3"]);
  assert.deepEqual(await setUp(everywhere, { ignoreFilter: true }).search({ channelId: FORUM }), ["message 3"]);
  assert.deepEqual(await setUp(everywhere, { ignoreFilter: true, channelIds: [FORUM] }).search(), ["message 3"]);
});

test("never searches without naming channels", async () => {
  const { search, searches } = setUp(everywhere, { channelIds: [], ignoreFilter: true });
  assert.deepEqual(await search(), []);
  assert.equal(searches.length, 0);
});

test("searches one channel or thread, and refuses hidden ones without searching", async () => {
  const { search, searches } = setUp(everywhere);
  assert.deepEqual(await search({ channelId: OPEN }), ["message 5"]);
  assert.deepEqual(await search({ channelId: POST }), ["message 3"]);
  searches.length = 0;
  const errors = new Set<string>();
  for (const channelId of [STAFF, STAFF_THREAD, PRIVATE_THREAD, "299999999999999999"]) {
    await assert.rejects(search({ channelId }), (error: Error) => !!errors.add(error.message));
  }
  await assert.rejects(search({ channelId: OPEN }, OTHER_SERVER), (error: Error) => !!errors.add(error.message));
  assert.equal(errors.size, 1);
  assert.equal(searches.length, 0);
});

test("refuses servers the person isn't in, and ones that aren't connected", async () => {
  await assert.rejects(setUp(everywhere, { roles: null }).search(), /server does not exist/);
  await assert.rejects(setUp(everywhere).search({}, OTHER_SERVER), /server does not exist/);
});

test("fills the page past hidden matches, with a limited number of calls", async () => {
  const hidden = (count: number) => Array.from({ length: count }, (_, i) => message(100 + i, PRIVATE_THREAD));
  const visible = [message(3, OPEN), message(2, OPEN), message(1, OPEN)];
  assert.deepEqual(await setUp([...hidden(3), ...visible]).search({ limit: 2 }), ["message 3", "message 2"]);
  const { search, searches } = setUp(hidden(100));
  assert.deepEqual(await search({ limit: 2 }), []);
  assert.equal(searches.length, 3);
});

test("pages back from a message", async () => {
  const { search } = setUp([message(3, OPEN), message(2, OPEN), message(1, OPEN)]);
  assert.deepEqual(await search({ limit: 2 }), ["message 3", "message 2"]);
  assert.deepEqual(await search({ limit: 2, before: message(2, OPEN).id }), ["message 1"]);
});
