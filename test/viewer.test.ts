import assert from "node:assert/strict";
import { test } from "node:test";
import { Discord } from "../src/discord.ts";
import { canRead } from "../src/permissions.ts";

const SERVER = "100000000000000001";
const OPEN = "200000000000000001";
const STAFF = "200000000000000002";
const UNLISTED = "200000000000000003";
const OPEN_THREAD = "300000000000000001";
const STAFF_THREAD = "300000000000000002";
const PRIVATE_THREAD = "300000000000000003";
const OWNER = "500000000000000001";
const VIEWER = "500000000000000002";
const STAFF_ROLE = "700000000000000001";
const MUTED_ROLE = "700000000000000002";
const ADMIN_ROLE = "700000000000000003";

const VIEW = 1n << 10n;
const HISTORY = 1n << 16n;
const CONNECT = 1n << 20n;
const READ = VIEW | HISTORY;

const guild = (everyone = READ) => ({
  id: SERVER,
  owner_id: OWNER,
  roles: [
    { id: SERVER, name: "a role", permissions: String(everyone) },
    { id: STAFF_ROLE, name: "a role", permissions: "0" },
    { id: MUTED_ROLE, name: "a role", permissions: "0" },
    { id: ADMIN_ROLE, name: "a role", permissions: "8" },
  ],
});
const overwrite = (id: string, allow: bigint, deny: bigint) => ({ id, allow: String(allow), deny: String(deny) });
const check = (
  roles: string[],
  overwrites: ReturnType<typeof overwrite>[],
  { user = VIEWER, everyone = READ, type = 0 } = {},
) => canRead(user, { roles }, guild(everyone), { type, permission_overwrites: overwrites });

test("needs both View Channel and Read Message History", () => {
  assert.equal(check([], []), true);
  assert.equal(check([], [], { everyone: VIEW }), false);
  assert.equal(check([], [], { everyone: HISTORY }), false);
});

test("voice and stage chat also need Connect", () => {
  for (const type of [2, 13]) {
    assert.equal(check([], [], { type }), false);
    assert.equal(check([], [], { type, everyone: READ | CONNECT }), true);
  }
});

test("applies channel settings in order: everyone, roles, then the person", () => {
  const hidden = overwrite(SERVER, 0n, VIEW);
  const staffOnly = [hidden, overwrite(STAFF_ROLE, VIEW, 0n)];
  assert.equal(check([], staffOnly), false);
  assert.equal(check([STAFF_ROLE], staffOnly), true);
  // Between roles, an allow beats a deny.
  assert.equal(check([STAFF_ROLE, MUTED_ROLE], [...staffOnly, overwrite(MUTED_ROLE, 0n, VIEW)]), true);
  assert.equal(check([STAFF_ROLE], [overwrite(VIEWER, 0n, VIEW), ...staffOnly]), false);
  assert.equal(check([], [overwrite(VIEWER, VIEW, 0n), hidden]), true);
  assert.equal(check([], [hidden, overwrite(OWNER, VIEW, 0n)]), false);
});

test("the owner and administrators can read everything", () => {
  const hidden = [overwrite(SERVER, 0n, VIEW)];
  assert.equal(check([], hidden, { user: OWNER, everyone: 0n }), true);
  assert.equal(check([ADMIN_ROLE], hidden, { everyone: 0n }), true);
});

const allChannels = [
  { id: OPEN, type: 0, name: "open", guild_id: SERVER },
  {
    id: STAFF,
    type: 0,
    name: "staff",
    guild_id: SERVER,
    permission_overwrites: [overwrite(SERVER, 0n, VIEW), overwrite(STAFF_ROLE, VIEW, 0n)],
  },
  { id: UNLISTED, type: 0, name: "unlisted", guild_id: SERVER },
];
const threads = [
  { id: OPEN_THREAD, type: 11, name: "open thread", guild_id: SERVER, parent_id: OPEN },
  { id: STAFF_THREAD, type: 11, name: "staff thread", guild_id: SERVER, parent_id: STAFF },
  { id: PRIVATE_THREAD, type: 12, name: "private thread", guild_id: SERVER, parent_id: OPEN },
];

function setUp({
  roles = [] as string[] | null,
  channelIds = [OPEN, STAFF],
  failing = "",
  messages = [] as object[],
  ageRestricted = "",
} = {}) {
  const channels = allChannels.map((channel) => ({ ...channel, nsfw: channel.id === ageRestricted }));
  const state = { roles };
  const paths: string[] = [];
  const discord = new Discord({ token: "t", serverIds: [SERVER], channelIds, viewerId: VIEWER }, async (input) => {
    const path = new URL(String(input)).pathname.replace("/api/v10", "");
    paths.push(path);
    if (failing && path.endsWith(failing)) return new Response(null, { status: 500 });
    const routes: Record<string, unknown> = {
      [`/guilds/${SERVER}`]: guild(),
      [`/guilds/${SERVER}/members/${VIEWER}`]: state.roles && { roles: state.roles },
      [`/guilds/${SERVER}/channels`]: channels,
      [`/guilds/${SERVER}/threads/active`]: { threads },
    };
    for (const channel of [...channels, ...threads]) {
      routes[`/channels/${channel.id}`] = channel;
      routes[`/channels/${channel.id}/messages`] = messages;
      routes[`/channels/${channel.id}/messages/pins`] = { items: [], has_more: false };
      routes[`/channels/${channel.id}/threads/archived/public`] = {
        threads: threads.filter(({ parent_id }) => parent_id === channel.id),
        has_more: false,
      };
    }
    return routes[path] ? Response.json(routes[path]) : new Response(null, { status: 404 });
  });
  const names = async () => (await discord.listChannels(SERVER)).map(({ name }) => name);
  const read = (id: string) => discord.readMessages(id, { limit: 1 });
  const archived = async (id: string) => (await discord.listArchivedThreads(id)).threads.map(({ name }) => name);
  const readAny = () => paths.some((path) => /\/(messages|archived)/.test(path));
  const pins = (id: string) => discord.listPins(id);
  return { state, names, read, archived, pins, readAny };
}

test("lists only what the person can read in Discord", async () => {
  assert.deepEqual(await setUp().names(), ["open", "open thread"]);
  assert.deepEqual(await setUp({ roles: [STAFF_ROLE] }).names(), ["open", "staff", "open thread", "staff thread"]);
});

test("gives hidden, unlisted, private and missing channels the same error, without reading them", async () => {
  const { read, pins, readAny } = setUp();
  const errors = new Set<string>();
  for (const id of [STAFF, STAFF_THREAD, UNLISTED, PRIVATE_THREAD, "299999999999999999"]) {
    for (const request of [read, pins]) {
      await assert.rejects(request(id), (error: Error) => !!errors.add(error.message));
    }
  }
  assert.equal(errors.size, 1);
  assert.equal(readAny(), false);
  await read(OPEN);
  await read(OPEN_THREAD);
  await pins(OPEN);
});

test("names mentioned channels only if the person can read them", async () => {
  const messages = [
    {
      id: "600000000000000001",
      channel_id: OPEN,
      type: 0,
      timestamp: "2026-12-23T12:00:00Z",
      content: `<#${OPEN}> <#${STAFF}> <#${UNLISTED}>`,
      author: { id: OWNER, username: "owner" },
      mentions: [],
      attachments: [],
      embeds: [],
    },
  ];
  const content = async (roles: string[]) => (await setUp({ roles, messages }).read(OPEN)).messages[0].content;
  assert.equal(await content([]), `#open <#${STAFF}> <#${UNLISTED}>`);
  assert.equal(await content([STAFF_ROLE]), `#open #staff <#${UNLISTED}>`);
});

test("lists archived threads only in channels the person can read, without private ones", async () => {
  const { state, archived, readAny } = setUp();
  const errors = new Set<string>();
  for (const id of [STAFF, UNLISTED, PRIVATE_THREAD, "299999999999999999"]) {
    await assert.rejects(archived(id), (error: Error) => !!errors.add(error.message));
  }
  assert.equal(errors.size, 1);
  assert.equal(readAny(), false);
  assert.deepEqual(await archived(OPEN), ["open thread"]);
  state.roles = [STAFF_ROLE];
  assert.deepEqual(await archived(STAFF), ["staff thread"]);
});

test("leaves age-restricted channels and their threads out of every tool, even for the owner", async () => {
  const restricted = { type: 0, nsfw: true };
  assert.equal(canRead(OWNER, { roles: [] }, guild(), restricted), false);
  assert.equal(canRead(VIEWER, { roles: [ADMIN_ROLE] }, guild(), restricted), false);

  const { names, read, pins, archived, readAny } = setUp({ roles: [STAFF_ROLE], ageRestricted: OPEN });
  assert.deepEqual(await names(), ["staff", "staff thread"]);
  for (const request of [read, pins, archived]) await assert.rejects(request(OPEN), /not available/);
  for (const request of [read, pins]) await assert.rejects(request(OPEN_THREAD), /not available/);
  assert.equal(readAny(), false);
});

test("a lost role or membership counts on the next request", async () => {
  const { state, names, read } = setUp({ roles: [STAFF_ROLE] });
  await read(STAFF);
  state.roles = [];
  await assert.rejects(read(STAFF));
  state.roles = null;
  await assert.rejects(read(OPEN), /not available/);
  await assert.rejects(names(), /not available/);
});

test("an empty channel list means no channels", async () => {
  const { names, read } = setUp({ channelIds: [] });
  assert.deepEqual(await names(), []);
  await assert.rejects(read(OPEN));
});

test("reads nothing when a check fails to load", async () => {
  for (const failing of [`/guilds/${SERVER}`, `/members/${VIEWER}`, `/guilds/${SERVER}/channels`]) {
    const { read, readAny } = setUp({ failing });
    await assert.rejects(read(OPEN));
    assert.equal(readAny(), false);
  }
});
