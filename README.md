# Discord Claude connector

Lets Claude read messages in one Discord server. It has two tools, `list_channels` and `read_messages`, and only ever sends GET requests to Discord, so it can't post, edit or delete.

It runs on your own computer for now and needs [Node.js](https://nodejs.org) 22.18 or later and [pnpm](https://pnpm.io/installation).

## 1. Create the bot

1. Open the [Discord developer portal](https://discord.com/developers/applications), create an app, and give it a name. The bot uses this name in your server.
2. On the **Bot** page, turn on **Message Content Intent** and save. Without it, Discord returns most messages with their text blank.
3. On the same page, click **Reset Token** and copy the token. Discord shows it only once. Treat it like a password, and never paste it into a chat or commit it.
4. On the **General Information** page, copy the **Application ID**.

## 2. Add it to your server

You need the **Manage Server** permission. Put your Application ID in this link and open it:

```
https://discord.com/oauth2/authorize?client_id=YOUR_APPLICATION_ID&scope=bot&permissions=66560
```

`66560` is View Channels plus Read Message History. For a private channel, also add the bot to that channel in its permissions.

## 3. Configure it

```sh
pnpm install
cp .env.example .env
```

Fill in `.env`. To copy the server ID, turn on **Developer Mode** in Discord's settings, then right-click the server name and choose **Copy Server ID**.

`DISCORD_CHANNEL_IDS` is optional. Set it to limit Claude to particular channels and their threads.

## 4. Connect it to Claude Code

Run this in the project folder:

```sh
claude mcp add --scope user discord -- node --env-file="$PWD/.env" "$PWD/src/main.ts"
```

Then ask Claude, "What are the latest messages in general?"

## Development

```sh
pnpm test
pnpm typecheck
```

Claude on the web, on mobile and in Duet can't reach a connector on your computer. That needs a hosted HTTPS version with sign-in, which isn't built yet. `src/server.ts` and `src/discord.ts` don't depend on how it is hosted.

## License

[MIT](LICENSE)
