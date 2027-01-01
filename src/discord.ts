// A minimal Discord client. It can only send GET requests, so it cannot change anything.

import { canRead, type Guild, type GuildChannel, type Member } from "./permissions.ts";

const API = "https://discord.com/api/v10";
const DISCORD_EPOCH = 1420070400000n;
const MAX_RETRY_SECONDS = 5;
const MAX_SEARCH_PAGES = 3;

const PRIVATE_THREAD = 12;
const CHANNEL_TYPES: Record<number, string> = {
  0: "text",
  2: "voice",
  5: "announcement",
  10: "thread",
  11: "thread",
  12: "private thread",
  13: "stage",
  15: "forum",
  16: "media",
};

const NO_SERVER = "That server does not exist, or is not available through this connector.";
const NO_CHANNEL = "That channel does not exist, or is not available through this connector.";

/** Forum and media channels hold posts, which are threads, and no messages of their own. */
const FORUM_TYPES = [15, 16];
/** Text, announcement, forum and media channels. */
const THREAD_PARENT_TYPES = [0, 5, ...FORUM_TYPES];

/** Messages that a person or app wrote: default, reply, slash command and context menu command. */
const WRITTEN_TYPES = [0, 19, 20, 23];

/** The kind of message reference that a forwarded message has. */
const FORWARD = 1;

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
  thread_metadata?: { archive_timestamp: string };
}

interface User {
  id: string;
  username: string;
  global_name?: string | null;
  bot?: boolean;
}

interface Emoji {
  name: string | null;
}

interface Poll {
  question: { text?: string };
  answers: { answer_id: number; poll_media: { text?: string; emoji?: Emoji } }[];
  expiry: string | null;
  allow_multiselect: boolean;
  results?: { is_finalized: boolean; answer_counts: { id: number; count: number }[] };
}

interface Message {
  id: string;
  channel_id: string;
  type: number;
  timestamp: string;
  edited_timestamp?: string | null;
  author: User;
  webhook_id?: string;
  content: string;
  mentions: User[];
  attachments: { filename: string }[];
  embeds: { title?: string; description?: string; url?: string }[];
  reactions?: { emoji: Emoji; count: number }[];
  poll?: Poll;
  message_reference?: { type?: number; message_id?: string };
  message_snapshots?: { message: { content: string } }[];
}

export interface ReadOptions {
  limit: number;
  /** A message ID or an ISO 8601 time. */
  before?: string;
  after?: string;
}

export interface SearchOptions extends ReadOptions {
  /** Search one channel or thread instead of the whole server. */
  channelId?: string;
}

/** Reads a comma-separated list of IDs, or the word "all". */
export function parseIds(value = ""): Ids {
  if (value.trim().toLowerCase() === "all") return "all";
  return value
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
}

const includes = (ids: Ids, id: string) => ids === "all" || ids.includes(id);

/** Discord IDs contain their creation time, so a time can stand in for a message ID. */
export function toMessageId(value: string): string {
  if (/^\d{17,20}$/.test(value)) return value;
  const time = Date.parse(value);
  if (Number.isNaN(time) || BigInt(time) < DISCORD_EPOCH) {
    throw new Refusal(`"${value}" is not a message ID or an ISO 8601 time.`);
  }
  return String((BigInt(time) - DISCORD_EPOCH) << 22n);
}

const isThread = (type: number) => type >= 10 && type <= 12;

const displayName = (user: User) => user.global_name ?? user.username;

function formatPoll({ question, answers, expiry, allow_multiselect, results }: Poll) {
  return {
    question: question.text,
    answers: answers.map(({ answer_id, poll_media: { text, emoji } }) => ({
      text: [emoji?.name, text].filter(Boolean).join(" "),
      // Discord sometimes leaves the results out, which means unknown and not zero.
      votes: results && (results.answer_counts.find(({ id }) => id === answer_id)?.count ?? 0),
    })),
    multiple_choice: allow_multiselect,
    ends: expiry ?? undefined,
    final: results?.is_finalized,
  };
}

/** What the viewer may know about a server, for turning IDs in messages into links and names. */
interface Names {
  serverId: string;
  /** Returns undefined for a channel that the viewer can't read, the same as for one that doesn't exist. */
  channelName(id: string): string | undefined;
  roleName(id: string): string | undefined;
}

function formatMessage(message: Message, { serverId, channelName, roleName }: Names) {
  const forwarded = message.message_reference?.type === FORWARD;
  const users = new Map(message.mentions.map((user) => [user.id, displayName(user)]));
  const content = (message.content || message.message_snapshots?.[0]?.message.content || "").replace(
    /<(@!?|@&|#)(\d+)>/g,
    (mention, kind: string, id: string) => {
      const name = kind === "#" ? channelName(id) : kind === "@&" ? roleName(id) : users.get(id);
      return name === undefined ? mention : `${kind[0]}${name}`;
    },
  );
  return {
    id: message.id,
    link: `https://discord.com/channels/${serverId}/${message.channel_id}/${message.id}`,
    time: message.timestamp,
    edited: message.edited_timestamp ?? undefined,
    author: displayName(message.author),
    bot: message.author.bot || message.webhook_id ? true : undefined,
    system_event: WRITTEN_TYPES.includes(message.type)
      ? undefined
      : (SYSTEM_EVENTS[message.type] ?? `Discord system message (type ${message.type})`),
    content,
    // A forwarded message can come from a channel that the viewer can't read, so its source is left out.
    forwarded: forwarded || undefined,
    reply_to: forwarded ? undefined : message.message_reference?.message_id,
    poll: message.poll && formatPoll(message.poll),
    // Counts only, not who reacted.
    reactions: message.reactions?.map(({ emoji, count }) => ({ emoji: emoji.name ?? "deleted emoji", count })),
    // File names only: a link would open for anyone it was passed to until it expired.
    attachments: message.attachments.map(({ filename }) => filename),
    embeds: message.embeds.map(({ title, description, url }) => ({ title, description, url })),
  };
}

/** An answer that someone can expect, such as asking for a channel they can't read. Nothing is wrong. */
export class Refusal extends Error {}

/** Discord gave an error, or no answer, which counts as 503. */
export class DiscordError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }

  /** Discord is down or limiting requests, which usually passes. */
  get isTemporary() {
    return this.status === 429 || this.status >= 500;
  }
}

/** Calls Discord, and turns a failed connection or a timeout into a DiscordError. */
export function callDiscord(fetchImpl: typeof fetch, url: string, init: RequestInit): Promise<Response> {
  return fetchImpl(url, init).catch(() => {
    throw new DiscordError(503, "Discord did not answer. Try again shortly.");
  });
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
    if (!access) throw new Refusal(NO_SERVER);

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

  /** Public threads and forum posts that Discord has archived, most recently archived first. */
  async listArchivedThreads(channelId: string, before?: string) {
    const { channel, access } = await this.#openChannel(channelId);
    if (!THREAD_PARENT_TYPES.includes(channel.type)) throw new Refusal("That channel can't have threads.");
    const query = new URLSearchParams({ limit: "50" });
    if (before) query.set("before", before);
    const { threads, has_more } = await this.#get<{ threads: Channel[]; has_more: boolean }>(
      `/channels/${channelId}/threads/archived/public?${query}`,
    );
    return {
      channel: channel.name,
      threads: threads
        .filter((thread) => thread.parent_id === channelId && access.canRead(thread))
        .map(({ id, name, thread_metadata }) => ({ id, name, archived: thread_metadata?.archive_timestamp })),
      has_more,
    };
  }

  /** Returns messages oldest first. */
  async readMessages(channelId: string, { limit, before, after }: ReadOptions) {
    if (before && after) throw new Refusal("Use before or after, not both.");
    const query = new URLSearchParams({ limit: String(limit) });
    if (before) query.set("before", toMessageId(before));
    if (after) query.set("after", toMessageId(after));

    const { channel, access } = await this.#openChannel(channelId);
    if (FORUM_TYPES.includes(channel.type)) {
      throw new Refusal(
        "A forum has posts instead of messages. Find them with list_channels and list_archived_threads.",
      );
    }
    const messages = await this.#get<Message[]>(`/channels/${channelId}/messages?${query}`);
    return {
      channel: channel.name,
      messages: messages
        .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1))
        .map((message) => formatMessage(message, access.names)),
    };
  }

  /** Returns pinned messages, most recently pinned first. */
  async listPins(channelId: string, before?: string) {
    const { channel, access } = await this.#openChannel(channelId);
    const query = new URLSearchParams({ limit: "50" });
    if (before) query.set("before", before);
    const { items, has_more } = await this.#get<{
      items: { pinned_at: string; message: Message }[];
      has_more: boolean;
    }>(`/channels/${channelId}/messages/pins?${query}`);
    return {
      channel: channel.name,
      pins: items.map(({ pinned_at, message }) => ({ pinned_at, ...formatMessage(message, access.names) })),
      has_more,
    };
  }

  /**
   * Searches the channels that the viewer can read, newest first. Discord searches with the bot's access, so the
   * search names those channels, and each result is checked again before it is returned.
   */
  async searchMessages(serverId: string, content: string, { channelId, limit, before, after }: SearchOptions) {
    const opened = channelId ? await this.#openChannel(channelId) : undefined;
    if (opened && opened.channel.guild_id !== serverId) throw new Refusal(NO_CHANNEL);
    const access = opened?.access ?? (await this.#getAccess(serverId));
    if (!access) throw new Refusal(NO_SERVER);

    const canRead = (channel: Channel) =>
      channel.type in CHANNEL_TYPES && this.#isAllowed(channel) && access.canRead(channel);
    const searched = channelId ? [channelId] : access.channels.filter(canRead).map(({ id }) => id);
    // Without this, a search that names no channels would cover every channel the bot can read.
    if (searched.length === 0) return [];

    const query = new URLSearchParams({ content, limit: String(limit) });
    for (const id of searched) query.append("channel_id", id);
    if (before) query.set("max_id", toMessageId(before));
    if (after) query.set("min_id", toMessageId(after));

    const found = [];
    for (let page = 0; page < MAX_SEARCH_PAGES; page++) {
      const result = await this.#get<{ messages: Message[][]; threads?: Channel[] }>(
        `/guilds/${serverId}/messages/search?${query}`,
      );
      const messages = result.messages.flat();
      const readable = messages.flatMap((message) => {
        const thread = result.threads?.find(({ id }) => id === message.channel_id);
        const channel = access.channels.find(({ id }) => id === (thread ? thread.parent_id : message.channel_id));
        // Unknown channels are left out too.
        if (!channel || !canRead(thread ?? channel)) return [];
        if (!searched.includes(message.channel_id) && !searched.includes(channel.id)) return [];
        const place = { channel_id: message.channel_id, channel: channel.name, thread: thread?.name };
        return [{ ...place, ...formatMessage(message, access.names) }];
      });
      found.push(...readable);
      // Look further back only to replace results that were left out, so a short page doesn't hint at them.
      if (readable.length === messages.length || found.length >= limit) break;
      query.set("max_id", messages[messages.length - 1].id);
    }
    return found.slice(0, limit);
  }

  /** Loads a channel or thread, and refuses unless the viewer can read it now. */
  async #openChannel(channelId: string) {
    // Access is checked in the server that Discord says the channel belongs to.
    const channel = await ifAvailable(this.#get<Channel>(`/channels/${channelId}`));
    const access = channel?.guild_id && this.#isAllowed(channel) ? await this.#getAccess(channel.guild_id) : undefined;
    // One error for every refusal, so it doesn't reveal whether a hidden channel exists.
    if (!channel || !access?.canRead(channel)) {
      throw new Refusal(NO_CHANNEL);
    }
    return { channel, access };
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
      this.#get<Guild>(`/guilds/${serverId}`),
    ]);
    const viewerCanRead = ({ id, type, parent_id }: Channel) => {
      if (viewerId === null) return true;
      if (type === PRIVATE_THREAD) return false;
      // A thread takes its permissions from its parent channel.
      const source = channels.find((channel) => channel.id === (isThread(type) ? parent_id : id));
      return !!source && canRead(viewerId, member, guild, source);
    };
    const names: Names = {
      serverId,
      channelName: (id) =>
        channels.find((channel) => channel.id === id && this.#isAllowed(channel) && viewerCanRead(channel))?.name,
      roleName: (id) => guild.roles.find((role) => role.id === id)?.name,
    };
    return { channels, names, canRead: viewerCanRead };
  }

  async #get<T>(path: string, retry = true): Promise<T> {
    const response = await callDiscord(this.#fetch, API + path, {
      headers: { Authorization: `Bot ${this.#config.token}` },
      signal: AbortSignal.timeout(15_000),
    });
    // Discord answers 202 while it prepares a server's messages for searching.
    const indexing = response.status === 202;
    if (response.ok && !indexing) return (await response.json()) as T;

    if (response.status === 429 || indexing) {
      const seconds = indexing
        ? ((await response.json()) as { retry_after?: number }).retry_after || 1
        : Number(response.headers.get("retry-after") ?? Infinity);
      if (retry && seconds <= MAX_RETRY_SECONDS) {
        await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
        return this.#get<T>(path, false);
      }
      if (indexing) throw new Refusal("Discord is still preparing this server for searching. Try again in a minute.");
      throw new DiscordError(response.status, "Discord is rate limiting the bot. Try again shortly.");
    }
    if (response.status === 401) throw new DiscordError(response.status, "Discord rejected the bot token.");
    if (response.status === 403)
      throw new DiscordError(response.status, "The bot does not have permission to read that.");
    if (response.status === 404)
      throw new DiscordError(response.status, "Discord could not find that server or channel.");
    throw new DiscordError(response.status, `Discord returned an error (${response.status}).`);
  }
}
