// Several servers behind one bot: access to one must never open another.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Discord, type Ids } from "../src/discord.ts";

const VIEWER = "500000000000000001";
const ADMIN_ROLE = "700000000000000001";
const READ = String((1n << 10n) | (1n << 16n));
const HOME = "100000000000000001";
const WORK = "100000000000000002";
const PRIVATE = "100000000000000003";
const NOT_CONNECTED = "100000000000000004";
const BOT_MISSING = "100000000000000005";
/** Each server has one channel anyone in it can read, and one hidden channel. */
const open = (server: string) => server.replace("1", "2");
const hidden = (server: string) => server.replace("1", "3");

const names: Record<string, string> = {
  [HOME]: "Home",
  [WORK]: "Work",
  [PRIVATE]: "Private",
  [NOT_CONNECTED]: "Not connected",
};
const ALL = Object.keys(names);
const CONNECTED = [HOME, WORK, PRIVATE, BOT_MISSING];

/** The viewer is an administrator in Home, an ordinary member of Work and Not connected, and not in Private. */
const memberships: Record<string, string[]> = { [HOME]: [ADMIN_ROLE], [WORK]: [], [NOT_CONNECTED]: [] };

function setUp({
  channelIds = ALL.flatMap((id) => [open(id), hidden(id)]) as Ids,
  servers = ALL,
  serverIds = (servers === ALL ? CONNECTED : servers) as Ids,
} = {}) {
  const routes: Record<string, unknown> = {
    "/users/@me/guilds": servers.map((id) => ({ id, name: names[id] ?? id })),
  };
  for (const id of servers) {
    const channels = [
      { id: open(id), type: 0, name: "open", guild_id: id },
      {
        id: hidden(id),
        type: 0,
        name: "hidden",
        guild_id: id,
        permission_overwrites: [{ id, allow: "0", deny: READ }],
      },
    ];
    routes[`/guilds/${id}`] = {
      id,
      owner_id: "1",
      roles: [
        { id, permissions: READ },
        { id: ADMIN_ROLE, permissions: id === HOME ? "8" : "0" },
      ],
    };
    routes[`/guilds/${id}/channels`] = channels;
    routes[`/guilds/${id}/threads/active`] = { threads: [] };
    routes[`/guilds/${id}/members/${VIEWER}`] = memberships[id]
      ? { roles: memberships[id] }
      : servers !== ALL
        ? { roles: [] }
        : undefined;
    for (const channel of channels) {
      routes[`/channels/${channel.id}`] = channel;
      routes[`/channels/${channel.id}/messages`] = [];
    }
  }
  const paths: string[] = [];
  const discord = new Discord({ token: "t", serverIds, channelIds, viewerId: VIEWER }, async (input) => {
    const path = new URL(String(input)).pathname.replace("/api/v10", "");
    paths.push(path);
    return routes[path] ? Response.json(routes[path]) : new Response(null, { status: 404 });
  });
  const channelNames = async (id: string) => (await discord.listChannels(id)).map(({ name }) => name);
  const read = (id: string) => discord.readMessages(id, { limit: 1 });
  return { discord, channelNames, read, paths };
}

test("lists only connected servers the person is in", async () => {
  assert.deepEqual(await setUp().discord.listServers(), [
    { id: HOME, name: "Home" },
    { id: WORK, name: "Work" },
  ]);
});

test("a role in one server gives nothing in another", async () => {
  const { channelNames, read } = setUp();
  assert.deepEqual(await channelNames(HOME), ["open", "hidden"]);
  assert.deepEqual(await channelNames(WORK), ["open"]);
  await read(hidden(HOME));
  await read(open(WORK));
  await assert.rejects(read(hidden(WORK)), /not available/);
});

test("refuses other servers and their channels with the same errors as ones that don't exist", async () => {
  const { discord, read, paths } = setUp();
  const errors = new Set<string>();
  const refuse = (request: Promise<unknown>) => assert.rejects(request, (error: Error) => !!errors.add(error.message));
  for (const id of [PRIVATE, NOT_CONNECTED, BOT_MISSING, "199999999999999999"]) await refuse(discord.listChannels(id));
  assert.equal(errors.size, 1);
  errors.clear();
  for (const id of [open(PRIVATE), hidden(PRIVATE), open(NOT_CONNECTED), "299999999999999999"]) await refuse(read(id));
  assert.equal(errors.size, 1);
  assert.ok(!paths.some((path) => path.endsWith("/messages")));
});

test("a server's channels stay off until they are listed", async () => {
  const { channelNames, read } = setUp({ channelIds: [open(HOME)] });
  assert.deepEqual(await channelNames(HOME), ["open"]);
  assert.deepEqual(await channelNames(WORK), []);
  await assert.rejects(read(open(WORK)), /not available/);
});

test("all covers every server the bot is in, with the same checks on the person", async () => {
  const { discord, channelNames, read } = setUp({ serverIds: "all", channelIds: "all" });
  assert.deepEqual(
    (await discord.listServers()).map(({ name }) => name),
    ["Home", "Work", "Not connected"],
  );
  assert.deepEqual(await channelNames(HOME), ["open", "hidden"]);
  assert.deepEqual(await channelNames(WORK), ["open"]);
  await read(open(NOT_CONNECTED));
  await assert.rejects(read(hidden(WORK)), /not available/);
  await assert.rejects(read(open(PRIVATE)), /not available/);
  for (const id of [PRIVATE, BOT_MISSING]) await assert.rejects(discord.listChannels(id), /not available/);
});

test("an empty server list means no servers", async () => {
  const { discord, read } = setUp({ serverIds: [], channelIds: "all" });
  assert.deepEqual(await discord.listServers(), []);
  await assert.rejects(discord.listChannels(HOME), /not available/);
  await assert.rejects(read(open(HOME)), /not available/);
});

test("stays within Cloudflare's free limit of 50 calls per request with 49 servers", async () => {
  const servers = Array.from({ length: 49 }, (_, i) => `1000000000000001${String(i).padStart(2, "0")}`);
  const { discord, paths } = setUp({ servers });
  assert.equal((await discord.listServers()).length, 49);
  assert.equal(paths.length, 50);
});
