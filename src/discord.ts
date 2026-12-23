// A minimal Discord client. It can only send GET requests, so it cannot change anything.

import { canRead, type Guild, type GuildChannel, type Member } from "./permissions.ts";

const API = "https://discord.com/api/v10";
const DISCORD_EPOCH = 1420070400000n;
const MAX_RETRY_SECONDS = 5;

const PRIVATE_THREAD = 12;
const CHANNEL_TYPES: Record<number, string> = {
  0: "text",
  2: "voice",
  5: "announcement",
  10: "thread",
  11: "thread",
  12: "private thread",
  13: "stage",
};

/** Messages that a person or app wrote: default, reply, slash command and context menu command. */
const WRITTEN_TYPES = [0, 19, 20, 23];

/** Discord posts these itself, usually with no text. */
const SYSTEM_EVENTS: Record<number, string> = {
  4: "changed the channel name",
  6: "pinned a message",
  7: "joined the server",
  8: "boosted the server",
  9: "boosted the server to level 1",
  10: "boosted the server to level 2",
  11: "boosted the server to level 3",
  12: "followed an announcement channel",
  18: "started a thread",
  21: "first message of this thread, which is in the parent channel",
  24: "AutoMod acted on a message",
  27: "started a stage",
  28: "ended a stage",
  46: "poll ended",
};

/** An empty list allows nothing. */
export type Ids = string[] | "all";

export interface Config {
  token: string;
  /** "all" means every server the bot is in. */
  serverIds: Ids;
  /** Channels from any of the servers. "all" means every channel that the bot can see in them. */
  channelIds: Ids;
  /**
   * The Discord user to read as. They get only what they can read in Discord themselves, checked on every call.
   * null skips that check and gives the bot's full access, so use it only on the bot owner's own computer.
   */
  viewerId: string | null;
}

interface Channel extends GuildChannel {
  id: string;
  name?: string;
  topic?: string | null;
  guild_id?: string;
  parent_id?: string | null;
}

interface User {
  id: string;
  username: string;
  global_name?: string | null;
}

interface Message {
  id: string;
  type: number;
  timestamp: string;
  author: User;
  content: string;
  mentions: User[];
  attachments: { filename: string }[];
  embeds: { title?: string; description?: string; url?: string }[];
  message_reference?: { message_id?: string };
  message_snapshots?: { message: { content: string } }[];
}

export interface ReadOptions {
  limit: number;
  /** A message ID or an ISO 8601 time. */
  before?: string;
  after?: string;
}

/** Reads a comma-separated list of IDs, or the word "all". */
export function parseIds(value = ""): Ids {
  if (value.trim().toLowerCase() === "all") return "all";
  return value.split(",").map((id) => id.trim()).filter(Boolean);
}

const includes = (ids: Ids, id: string) => ids === "all" || ids.includes(id);

/** Discord IDs contain their creation time, so a time can stand in for a message ID. */
export function toMessageId(value: string): string {
  if (/^\d{17,20}$/.test(value)) return value;
  const time = Date.parse(value);
  if (Number.isNaN(time) || BigInt(time) < DISCORD_EPOCH) {
    throw new Error(`"${value}" is not a message ID or an ISO 8601 time.`);
  }
  return String((BigInt(time) - DISCORD_EPOCH) << 22n);
}

const isThread = (type: number) => type >= 10 && type <= 12;

const displayName = (user: User) => user.global_name ?? user.username;

function formatMessage(message: Message) {
  let content = message.content || message.message_snapshots?.[0]?.message.content || "";
  for (const user of message.mentions) {
    content = content.replace(new RegExp(`<@!?${user.id}>`, "g"), () => `@${displayName(user)}`);
  }
  return {
    id: message.id,
    time: message.timestamp,
    author: displayName(message.author),
    system_event: WRITTEN_TYPES.includes(message.type)
      ? undefined
      : (SYSTEM_EVENTS[message.type] ?? `Discord system message (type ${message.type})`),
    content,
    reply_to: message.message_reference?.message_id,
    // File names only: a link would open for anyone it was passed to until it expired.
    attachments: message.attachments.map(({ filename }) => filename),
    embeds: message.embeds.map(({ title, description, url }) => ({ title, description, url })),
  };
}

class DiscordError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Turns "forbidden" and "not found" into undefined. Other errors still stop the request. */
function ifAvailable<T>(request: Promise<T>): Promise<T | undefined> {
  return request.catch((error: unknown) => {
    if (error instanceof DiscordError && (error.status === 403 || error.status === 404)) return undefined;
    throw error;
  });
}

export class Discord {
  readonly #config: Config;
  readonly #fetch: typeof fetch;

  constructor(config: Config, fetchImpl: typeof fetch = fetch) {
    this.#config = config;
    // Cloudflare refuses to run fetch as a method of another object, so call it on its own.
    this.#fetch = (input, init) => fetchImpl(input, init);
  }

  /** The connected servers, or with a viewer, only the ones that person is in. */
  async listServers() {
    const servers = await this.#get<{ id: string; name: string }[]>("/users/@me/guilds");
    const connected = servers.filter(({ id }) => includes(this.#config.serverIds, id));
    const members = await Promise.all(connected.map(({ id }) => this.#getMember(id)));
    return connected.filter((_, i) => members[i]).map(({ id, name }) => ({ id, name }));
  }

  async listChannels(serverId: string) {
    const access = await this.#getAccess(serverId);
    // The same error whether the server isn't connected or the person isn't in it.
    if (!access) throw new Error("That server does not exist, or is not available through this connector.");

    const { threads } = await this.#get<{ threads: Channel[] }>(`/guilds/${serverId}/threads/active`);
    const names = new Map(access.channels.map((channel) => [channel.id, channel.name]));
    return [...access.channels, ...threads]
      .filter((channel) => channel.type in CHANNEL_TYPES && this.#isAllowed(channel) && access.canRead(channel))
      .map((channel) => ({
        id: channel.id,
        name: channel.name,
        type: CHANNEL_TYPES[channel.type],
        parent: channel.parent_id ? names.get(channel.parent_id) : undefined,
        topic: channel.topic ?? undefined,
      }));
  }

  /** Returns messages oldest first. */
  async readMessages(channelId: string, { limit, before, after }: ReadOptions) {
    if (before && after) throw new Error("Use before or after, not both.");
    const query = new URLSearchParams({ limit: String(limit) });
    if (before) query.set("before", toMessageId(before));
    if (after) query.set("after", toMessageId(after));

    // Access is checked in the server that Discord says the channel belongs to.
    const channel = await ifAvailable(this.#get<Channel>(`/channels/${channelId}`));
    const access = channel?.guild_id && this.#isAllowed(channel) ? await this.#getAccess(channel.guild_id) : undefined;
    // One error for every refusal, so it doesn't reveal whether a hidden channel exists.
    if (!channel || !access?.canRead(channel)) {
      throw new Error("That channel does not exist, or is not available through this connector.");
    }
    const messages = await this.#get<Message[]>(`/channels/${channelId}/messages?${query}`);
    return {
      channel: channel.name,
      messages: messages
        .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1))
        .map(formatMessage),
    };
  }

  /** A thread is allowed when its parent channel is. */
  #isAllowed({ id, parent_id, type }: Channel): boolean {
    const { channelIds } = this.#config;
    return includes(channelIds, id) || (isThread(type) && !!parent_id && includes(channelIds, parent_id));
  }

  /** The viewer's current membership, or undefined if they aren't in the server. */
  async #getMember(serverId: string): Promise<Member | undefined> {
    const { viewerId } = this.#config;
    if (viewerId === null) return { roles: [] };
    return ifAvailable(this.#get<Member>(`/guilds/${serverId}/members/${viewerId}`));
  }

  /**
   * Loads what is needed to check access in one server, or undefined if there is none.
   * Nothing is cached, so a lost role or membership counts at once.
   */
  async #getAccess(serverId: string) {
    const { serverIds, viewerId } = this.#config;
    if (!includes(serverIds, serverId)) return undefined;
    const member = await this.#getMember(serverId);
    if (!member) return undefined;

    const [channels, guild] = await Promise.all([
      this.#get<Channel[]>(`/guilds/${serverId}/channels`),
      viewerId === null ? undefined : this.#get<Guild>(`/guilds/${serverId}`),
    ]);
    const viewerCanRead = ({ id, type, parent_id }: Channel) => {
      if (viewerId === null) return true;
      if (!guild || type === PRIVATE_THREAD) return false;
      // A thread takes its permissions from its parent channel.
      const source = channels.find((channel) => channel.id === (isThread(type) ? parent_id : id));
      return !!source && canRead(viewerId, member, guild, source);
    };
    return { channels, canRead: viewerCanRead };
  }

  async #get<T>(path: string, retry = true): Promise<T> {
    const response = await this.#fetch(API + path, {
      headers: { Authorization: `Bot ${this.#config.token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (response.ok) return (await response.json()) as T;

    if (response.status === 429) {
      const seconds = Number(response.headers.get("retry-after") ?? Infinity);
      if (retry && seconds <= MAX_RETRY_SECONDS) {
        await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
        return this.#get<T>(path, false);
      }
      throw new Error("Discord is rate limiting the bot. Try again shortly.");
    }
    if (response.status === 401) throw new DiscordError(response.status, "Discord rejected the bot token.");
    if (response.status === 403) throw new DiscordError(response.status, "The bot does not have permission to read that.");
    if (response.status === 404) throw new DiscordError(response.status, "Discord could not find that server or channel.");
    throw new DiscordError(response.status, `Discord returned an error (${response.status}).`);
  }
}
