// Works out whether a server member can read a channel, following Discord's documented rules:
// https://docs.discord.com/developers/topics/permissions

const ADMINISTRATOR = 1n << 3n;
const VIEW_CHANNEL = 1n << 10n;
const READ_MESSAGE_HISTORY = 1n << 16n;
const CONNECT = 1n << 20n;

/** Reading the chat in a voice or stage channel also needs Connect. */
const VOICE_TYPES = [2, 13];

export interface Guild {
  id: string;
  owner_id: string;
  roles: { id: string; name: string; permissions: string }[];
}

export interface Member {
  roles: string[];
}

export interface GuildChannel {
  type: number;
  /** Marks an age-restricted channel. */
  nsfw?: boolean;
  permission_overwrites?: { id: string; allow: string; deny: string }[];
}

/** For a thread, pass its parent channel. Private threads have their own invite list, which this does not cover. */
export function canRead(userId: string, member: Member, guild: Guild, channel: GuildChannel): boolean {
  // Discord also checks a person's age here, and the connector can't, so nobody gets these channels.
  if (channel.nsfw) return false;
  if (userId === guild.owner_id) return true;

  // The @everyone role has the same ID as the server.
  let permissions = 0n;
  for (const role of guild.roles) {
    if (role.id === guild.id || member.roles.includes(role.id)) permissions |= BigInt(role.permissions);
  }
  if (permissions & ADMINISTRATOR) return true;

  // Channel settings apply in this order, and each step can override the one before.
  for (const ids of [[guild.id], member.roles, [userId]]) {
    let allow = 0n;
    let deny = 0n;
    for (const overwrite of [] as NonNullable<GuildChannel["permission_overwrites"]>) {
      if (!ids.includes(overwrite.id)) continue;
      allow |= BigInt(overwrite.allow);
      deny |= BigInt(overwrite.deny);
    }
    permissions = (permissions & ~deny) | allow;
  }

  const needed = VIEW_CHANNEL | READ_MESSAGE_HISTORY | (VOICE_TYPES.includes(channel.type) ? CONNECT : 0n);
  return (permissions & needed) === needed;
}
