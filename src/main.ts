import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { Discord, parseIds } from "./discord.ts";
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
  serverIds: parseIds(required("DISCORD_SERVER_ID")),
  channelIds: parseIds(process.env.DISCORD_CHANNEL_IDS?.trim() || "all"),
  viewerId: null,
});

serveStdio(() => createServer(discord));
