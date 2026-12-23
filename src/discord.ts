// A minimal Discord client. It can only send GET requests, so it cannot change anything.

const API = "https://discord.com/api/v10";
const DISCORD_EPOCH = 1420070400000n;
const MAX_RETRY_SECONDS = 5;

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

export interface Config {
  token: string;
  serverId: string;
  /** Empty means every channel in the server that the bot can see. */
  channelIds: string[];
}

interface Channel {
  id: string;
  type: number;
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
  attachments: { filename: string; url: string }[];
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

/** Discord IDs contain their creation time, so a time can stand in for a message ID. */
export function toMessageId(value: string): string {
  if (/^\d{17,20}$/.test(value)) return value;
  const time = Date.parse(value);
  if (Number.isNaN(time) || BigInt(time) < DISCORD_EPOCH) {
    throw new Error(`"${value}" is not a message ID or an ISO 8601 time.`);
  }
  return String((BigInt(time) - DISCORD_EPOCH) << 22n);
}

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
    attachments: message.attachments.map(({ filename, url }) => ({ filename, url })),
    embeds: message.embeds.map(({ title, description, url }) => ({ title, description, url })),
  };
}

export class Discord {
  readonly #config: Config;
  readonly #fetch: typeof fetch;

  constructor(config: Config, fetchImpl: typeof fetch = fetch) {
    this.#config = config;
    this.#fetch = fetchImpl;
  }

  async listChannels() {
    const [channels, active] = await Promise.all([
      this.#get<Channel[]>(`/guilds/${this.#config.serverId}/channels`),
      this.#get<{ threads: Channel[] }>(`/guilds/${this.#config.serverId}/threads/active`),
    ]);
    const names = new Map(channels.map((channel) => [channel.id, channel.name]));
    return [...channels, ...active.threads]
      .filter((channel) => channel.type in CHANNEL_TYPES && this.#isAllowed(channel))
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

    const channel = await this.#get<Channel>(`/channels/${channelId}`);
    if (channel.guild_id !== this.#config.serverId || !this.#isAllowed(channel)) {
      throw new Error("This connector is not set up to read that channel.");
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
    const isThread = type >= 10 && type <= 12;
    return (
      channelIds.length === 0 ||
      channelIds.includes(id) ||
      (isThread && !!parent_id && channelIds.includes(parent_id))
    );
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
    if (response.status === 401) throw new Error("Discord rejected the bot token.");
    if (response.status === 403) throw new Error("The bot does not have permission to read that.");
    if (response.status === 404) throw new Error("Discord could not find that server or channel.");
    throw new Error(`Discord returned an error (${response.status}).`);
  }
}
