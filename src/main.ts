import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { Discord } from "./discord.ts";
import { createServer } from "./server.ts";

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    console.error(`${name} is not set. See .env.example.`);
    process.exit(1);
  }
  return value;
}

const discord = new Discord({
  token: required("DISCORD_BOT_TOKEN"),
  serverId: required("DISCORD_SERVER_ID"),
  channelIds: (process.env.DISCORD_CHANNEL_IDS ?? "").split(",").map((id) => id.trim()).filter(Boolean),
  viewerId: null,
});

serveStdio(() => createServer(discord));
