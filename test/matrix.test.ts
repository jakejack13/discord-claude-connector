// Tries every mix of permission settings, and every tool against every kind of channel.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Discord } from "../src/discord.ts";
import { canRead } from "../src/permissions.ts";

const SERVER = "100000000000000001";
const OPEN = "200000000000000001";
const TARGET = "200000000000000002";
const THREAD = "300000000000000001";
const PRIVATE_THREAD = "300000000000000002";
const OWNER = "500000000000000001";
const VIEWER = "500000000000000002";
const ROLE = "700000000000000001";
const OTHER_ROLE = "700000000000000002";
const ADMIN_ROLE = "700000000000000003";

const VIEW = 1n << 10n;
const HISTORY = 1n << 16n;
const CONNECT = 1n << 20n;
const ALL = VIEW | HISTORY | CONNECT;

const TEXT = 0;
const VOICE = 2;
const ANNOUNCEMENT = 5;
const STAGE = 13;
const FORUM = 15;
const MEDIA = 16;

/** What a channel can say about a permission for a role or person. */
const SETTINGS = ["unset", "allow", "deny"] as const;
type Setting = (typeof SETTINGS)[number];

const overwrite = (id: string, setting: Setting, bit: bigint) => ({
  id,
  allow: String(setting === "allow" ? bit : 0n),
  deny: String(setting === "deny" ? bit : 0n),
});

test("follows Discord's order of precedence for every mix of settings", () => {
  const yesNo = [true, false];
  let checked = 0;
  for (const bit of [VIEW, HISTORY, CONNECT])
    for (const everyoneHas of yesNo)
      for (const roleHas of yesNo)
        for (const held of [[], [ROLE], [OTHER_ROLE], [ROLE, OTHER_ROLE]])
          for (const everyone of SETTINGS)
            for (const role of SETTINGS)
              for (const other of SETTINGS)
                for (const person of SETTINGS) {
                  // The most specific setting wins, and between roles an allow wins.
                  const roles = [held.includes(ROLE) && role, held.includes(OTHER_ROLE) && other];
                  const fromRoles = roles.includes("allow") ? "allow" : roles.includes("deny") ? "deny" : "unset";
                  const decided = [person, fromRoles, everyone].find((setting) => setting !== "unset");
                  const expected = decided ? decided === "allow" : everyoneHas || (roleHas && held.includes(ROLE));

                  const guild = {
                    id: SERVER,
                    owner_id: OWNER,
                    roles: [
                      { id: SERVER, name: "@everyone", permissions: String(everyoneHas ? ALL : ALL & ~bit) },
                      { id: ROLE, name: "role", permissions: String(roleHas ? bit : 0n) },
                      { id: OTHER_ROLE, name: "other role", permissions: "0" },
                    ],
                  };
                  const channel = {
                    type: VOICE,
                    permission_overwrites: [
                      overwrite(VIEWER, person, bit),
                      overwrite(OTHER_ROLE, other, bit),
                      overwrite(ROLE, role, bit),
                      overwrite(SERVER, everyone, bit),
                    ],
                  };
                  const mix = JSON.stringify({
                    bit: String(bit),
                    everyoneHas,
                    roleHas,
                    held,
                    everyone,
                    role,
                    other,
                    person,
                  });
                  assert.equal(canRead(VIEWER, { roles: held }, guild, channel), expected, mix);
                  checked++;
                }
  assert.equal(checked, 3 * 2 * 2 * 4 * 3 ** 4);
});

interface Case {
  type: number;
  overwrites?: ReturnType<typeof overwrite>[];
  viewerId?: string;
  /** null means not in the server. */
  roles?: string[] | null;
  nsfw?: boolean;
}

/** Runs every tool against one channel, and returns what each gave back. */
async function useEveryTool({ type, overwrites = [], viewerId = VIEWER, roles = [], nsfw = false }: Case) {
  const base = { guild_id: SERVER, permission_overwrites: [] };
  const target = { ...base, id: TARGET, type, name: "target-name", topic: "target-topic", nsfw };
  const channels = [
    { ...base, id: OPEN, type: TEXT, name: "open" },
    { ...target, permission_overwrites: overwrites },
  ];
  const threads = [
    { id: THREAD, type: 11, name: "target-thread", guild_id: SERVER, parent_id: TARGET },
    { id: PRIVATE_THREAD, type: 12, name: "invite-only", guild_id: SERVER, parent_id: TARGET },
  ];
  const message = (channel_id: string, content: string) => ({
    id: `6${channel_id.slice(1)}`,
    channel_id,
    type: 0,
    content,
    timestamp: "2026-12-23T12:00:00Z",
    author: { id: OWNER, username: "ada" },
    mentions: [],
    attachments: [],
    embeds: [],
  });
  const messages = [
    message(OPEN, `see <#${TARGET}>`),
    message(TARGET, "target-words"),
    message(THREAD, "target-thread-words"),
    message(PRIVATE_THREAD, "invite-only-words"),
  ];
  const routes: Record<string, unknown> = {
    [`/guilds/${SERVER}`]: {
      id: SERVER,
      owner_id: OWNER,
      roles: [
        { id: SERVER, name: "@everyone", permissions: String(ALL) },
        { id: ROLE, name: "role", permissions: "0" },
        { id: ADMIN_ROLE, name: "admin", permissions: "8" },
      ],
    },
    [`/guilds/${SERVER}/members/${viewerId}`]: roles && { roles },
    [`/guilds/${SERVER}/channels`]: channels,
    [`/guilds/${SERVER}/threads/active`]: { threads },
    // Returns everything, whatever the search asked for.
    [`/guilds/${SERVER}/messages/search`]: { messages: messages.map((match) => [match]), threads },
  };
  for (const channel of [...channels, ...threads]) {
    const own = messages.filter(({ channel_id }) => channel_id === channel.id);
    routes[`/channels/${channel.id}`] = channel;
    routes[`/channels/${channel.id}/messages`] = own;
    routes[`/channels/${channel.id}/messages/pins`] = {
      items: own.map((message) => ({ pinned_at: "2026-12-23T12:00:00Z", message })),
      has_more: false,
    };
    routes[`/channels/${channel.id}/threads/archived/public`] = {
      threads: threads.filter(({ parent_id }) => parent_id === channel.id),
      has_more: false,
    };
  }
  const discord = new Discord({ token: "t", serverIds: "all", channelIds: "all", viewerId }, async (input) => {
    const body = routes[new URL(String(input)).pathname.replace("/api/v10", "")];
    return body ? Response.json(body) : new Response(null, { status: 404 });
  });

  const outcome = (request: Promise<unknown>) =>
    request.then(
      (value) => JSON.stringify(value),
      (error: Error) => `refused: ${error.message}`,
    );
  const search = (channelId?: string) => outcome(discord.searchMessages(SERVER, "words", { limit: 25, channelId }));
  const read = (id: string) => outcome(discord.readMessages(id, { limit: 50 }));
  return {
    list: await outcome(discord.listChannels(SERVER)),
    search: await search(),
    readOpen: await read(OPEN),
    read: await read(TARGET),
    pins: await outcome(discord.listPins(TARGET)),
    archived: await outcome(discord.listArchivedThreads(TARGET)),
    searchChannel: await search(TARGET),
    readThread: await read(THREAD),
    pinsInThread: await outcome(discord.listPins(THREAD)),
    searchThread: await search(THREAD),
    privateThread: [await read(PRIVATE_THREAD), await outcome(discord.listPins(PRIVATE_THREAD))].join(),
  };
}

const NOT_AVAILABLE = "refused: That channel does not exist, or is not available through this connector.";

async function assertHidden(name: string, options: Case) {
  const { list, search, readOpen, ...direct } = await useEveryTool(options);
  const inServer = options.roles !== null;
  for (const [tool, result] of Object.entries({ list, search, readOpen })) {
    assert.equal(result.startsWith("refused"), !inServer, `${name}: ${tool}`);
    assert.doesNotMatch(result, /target-|invite-only/, `${name}: ${tool}`);
  }
  const { privateThread, ...others } = direct;
  for (const [tool, result] of Object.entries(others)) assert.equal(result, NOT_AVAILABLE, `${name}: ${tool}`);
  assert.equal(privateThread, `${NOT_AVAILABLE},${NOT_AVAILABLE}`, name);
}

async function assertVisible(name: string, options: Case) {
  const { privateThread, archived, read, ...results } = await useEveryTool(options);
  const forum = [FORUM, MEDIA].includes(options.type);
  const canHaveThreads = ![VOICE, STAGE].includes(options.type);
  assert.match(read, forum ? /^refused: A forum has posts/ : /target-words/, `${name}: read`);
  assert.match(archived, canHaveThreads ? /target-thread/ : /^refused: That channel can't/, `${name}: archived`);
  for (const [tool, result] of Object.entries(results)) assert.match(result, /target-/, `${name}: ${tool}`);
  // Private threads have their own invite list, so nobody gets them.
  assert.doesNotMatch(JSON.stringify([archived, read, results]), /invite-only/, name);
  assert.equal(privateThread, `${NOT_AVAILABLE},${NOT_AVAILABLE}`, name);
}

for (const [kind, type] of Object.entries({ TEXT, VOICE, ANNOUNCEMENT, STAGE, FORUM, MEDIA })) {
  test(`every tool agrees on who can read a channel: ${kind.toLowerCase()}`, async () => {
    const bits = { VIEW, HISTORY, ...([VOICE, STAGE].includes(type) && { CONNECT }) };
    await assertVisible("no settings", { type });
    for (const [bitName, bit] of Object.entries(bits)) {
      const hidden = overwrite(SERVER, "deny", bit);
      const roleOnly = [hidden, overwrite(ROLE, "allow", bit)];
      const notThem = [...roleOnly, overwrite(VIEWER, "deny", bit)];
      const roles = [ROLE];
      const named = (name: string) => `${bitName}, ${name}`;

      await assertHidden(named("denied to everyone"), { type, overwrites: [hidden] });
      await assertHidden(named("allowed for a role they lack"), { type, overwrites: roleOnly });
      await assertVisible(named("allowed for their role"), { type, overwrites: roleOnly, roles });
      await assertHidden(named("denied to them"), { type, overwrites: notThem, roles });
      await assertVisible(named("allowed for them"), { type, overwrites: [hidden, overwrite(VIEWER, "allow", bit)] });
      await assertVisible(named("administrator"), { type, overwrites: notThem, roles: [ADMIN_ROLE] });
      await assertVisible(named("server owner"), { type, overwrites: [hidden], viewerId: OWNER });
    }
    await assertHidden("not in the server", { type, roles: null });
    await assertHidden("age-restricted, for an administrator", { type, nsfw: true, roles: [ADMIN_ROLE] });
    await assertHidden("age-restricted, for the owner", { type, nsfw: true, viewerId: OWNER });
  });
}
