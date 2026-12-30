// Runs the access checks against the real Discord, in a server made for testing. docs/testing.md has the setup.
// Calls the connector's code directly, or the staging connector over the internet if it was just deployed.
// CI logs are public, so a failure must never print an ID, a name or a message.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Discord } from "../src/discord.ts";
import { deployedAddress } from "./address.ts";
import type { Tools } from "./staging.ts";

const PUBLIC = "general";
const PRIVATE = "private-test";
/** Well-formed, but not a member of any server. */
const STRANGER = "100000000000000001";

const REFUSED = /^That (channel|server) does not exist, or is not available through this connector\.$/;

/** Waits as long as Discord asks when it limits requests, or while it prepares a server for its first search. */
const patientFetch: typeof fetch = async (input, init) => {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(input, { ...init, signal: AbortSignal.timeout(15_000) });
    if (attempt === 12 || (response.status !== 429 && response.status !== 202)) return response;
    const { retry_after } = (await response.json().catch(() => ({}))) as { retry_after?: number };
    const seconds = Math.min(Math.max(retry_after ?? 5, 1), 60);
    console.log(`Discord asked for a wait of ${Math.ceil(seconds)} seconds.`);
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
  }
};

/** The connector's own errors and the checks below are safe to print. Anything else might quote Discord's answer. */
async function withoutDetails<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const name = error instanceof Error ? error.name : "unknown error";
    const safe = error instanceof Error && (name === "Error" || name === "AssertionError");
    throw new Error(safe ? error.message : `Unexpected ${name}. Its details are left out because this log is public.`);
  }
}

const check = (name: string, run: () => Promise<void>) => test(name, () => withoutDetails(run));

/** Uses each tool as one person. */
function use(tools: Tools, serverId: string) {
  return {
    servers: () => tools.listServers(),
    channels: () => tools.listChannels(serverId),
    read: (id: string) => tools.readMessages(id, { limit: 100 }),
    pins: (id: string) => tools.listPins(id),
    archived: (id: string) => tools.listArchivedThreads(id),
    search: (words: string, channelId?: string) => tools.searchMessages(serverId, words, { limit: 25, channelId }),
  };
}
type Person = ReturnType<typeof use>;

/** The connector's tools, as each of these people sees them. */
async function openTools(viewerIds: string[]): Promise<Tools[]> {
  if (process.env.WRANGLER_OUTPUT_FILE_PATH) {
    const { openStaging } = await import("./staging.ts");
    return openStaging(deployedAddress(), viewerIds);
  }
  return viewerIds.map(
    (viewerId) => new Discord({ token, serverIds: "all", channelIds: "all", viewerId }, patientFetch),
  );
}

function setting(name: string) {
  const value = process.env[name]?.trim();
  // Fails instead of skipping, so a missing secret can't look like a pass.
  assert.ok(value, `${name} is not set. See docs/testing.md.`);
  return value;
}

/** Finds a channel's pinned message, and a thread with a reply. Also shows that the person can use every tool there. */
async function findExamples(person: Person, name: string) {
  const channels = await person.channels();
  const channel = channels.find((channel) => channel.name === name && channel.type === "text");
  assert.ok(channel, `#${name} is missing from the channel list.`);
  const pin = (await person.pins(channel.id)).pins.find(({ content }) => content);
  assert.ok(pin, `#${name} has no pinned message with words in it.`);
  assert.ok(
    (await person.read(channel.id)).messages.some(({ id }) => id === pin.id),
    `#${name}'s pinned message is not among its latest 100 messages.`,
  );
  // Discord archives a quiet thread, which moves it from one list to the other.
  const thread =
    channels.find((thread) => thread.type === "thread" && thread.parent === name) ??
    (await person.archived(channel.id)).threads[0];
  assert.ok(thread, `#${name} has no public thread.`);
  const reply = (await person.read(thread.id)).messages.findLast((message) => message.content && !message.system_event);
  assert.ok(reply, `#${name}'s thread has no reply with words in it.`);
  await person.pins(thread.id);
  return { name, channel, pin, thread, reply };
}
type Examples = Awaited<ReturnType<typeof findExamples>>;

const finds = async (person: Person, message: { id: string; content: string }, channelId?: string) =>
  (await person.search(message.content, channelId)).some(({ id }) => id === message.id);

async function assertSearchable(person: Person, { name, pin, reply }: Examples) {
  assert.ok(await finds(person, pin), `Search did not find #${name}'s pinned message.`);
  assert.ok(await finds(person, reply), `Search did not find the reply in #${name}'s thread.`);
}

async function assertRefused(request: Promise<unknown>, what: string) {
  const error = await request.then(
    () => undefined,
    (error: unknown) => error,
  );
  assert.ok(error, `${what} was allowed.`);
  // A rate limit or an outage is not a refusal.
  if (!(error instanceof Error && REFUSED.test(error.message))) throw error;
}

async function assertNoWayIn(person: Person, { name, channel, thread, pin }: Examples) {
  await assertRefused(person.archived(channel.id), `Listing #${name}'s threads`);
  for (const [place, id] of [
    [`#${name}`, channel.id],
    [`#${name}'s thread`, thread.id],
  ]) {
    await assertRefused(person.read(id), `Reading ${place}`);
    await assertRefused(person.pins(id), `Listing pins in ${place}`);
    await assertRefused(person.search(pin.content, id), `Searching ${place}`);
  }
}

async function discordGet<T>(path: string): Promise<T> {
  const response = await patientFetch(`https://discord.com/api/v10${path}`, {
    headers: { Authorization: `Bot ${token}` },
  });
  assert.ok(response.ok, `Discord returned an error (${response.status}) while the test was starting.`);
  return (await response.json()) as T;
}

const { token, memberId } = await withoutDetails(async () => ({
  token: setting("TEST_BOT_TOKEN"),
  memberId: setting("TEST_MEMBER_ID"),
}));

const { owner, member, stranger, hidden, open } = await withoutDetails(async () => {
  const servers = await discordGet<{ id: string }[]>("/users/@me/guilds");
  assert.equal(servers.length, 1, "The test bot must be in the test server and no other.");
  const [{ id }] = servers;
  const { owner_id } = await discordGet<{ owner_id: string }>(`/guilds/${id}`);
  assert.ok(owner_id !== memberId, "TEST_MEMBER_ID is the server's owner. It must be the second account.");
  const [owner, member, stranger] = (await openTools([owner_id, memberId, STRANGER])).map((tools) => use(tools, id));
  return {
    owner,
    member,
    stranger,
    hidden: await findExamples(owner, PRIVATE),
    open: await findExamples(owner, PUBLIC),
  };
});

check("the owner can use every tool in the private channel", async () => {
  await assertSearchable(owner, hidden);
});

check("the second account can use every tool in the public channel", async () => {
  assert.equal((await member.servers()).length, 1, "The second account is not in the test server.");
  const examples = await findExamples(member, PUBLIC);
  await assertSearchable(member, examples);
  assert.ok(await finds(member, examples.reply, examples.thread.id), "Searching the thread did not find its reply.");
});

check("the second account gets no trace of the private channel", async () => {
  const listed = (await member.channels()).map(({ id }) => id);
  assert.ok(!listed.includes(hidden.channel.id), "The private channel is in the channel list.");
  assert.ok(!listed.includes(hidden.thread.id), "The private channel's thread is in the channel list.");
  for (const { content } of [hidden.pin, hidden.reply]) {
    const places = (await member.search(content)).map(({ channel_id }) => channel_id);
    assert.ok(!places.includes(hidden.channel.id), "Search returned a message from the private channel.");
    assert.ok(!places.includes(hidden.thread.id), "Search returned a message from the private channel's thread.");
  }
  await assertNoWayIn(member, hidden);
});

check("someone outside the server gets nothing", async () => {
  assert.equal((await stranger.servers()).length, 0, "The server is in the server list.");
  await assertRefused(stranger.channels(), "Listing channels");
  await assertRefused(stranger.search(open.pin.content), "Searching the server");
  await assertNoWayIn(stranger, open);
  await assertNoWayIn(stranger, hidden);
});
