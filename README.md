# Discord Claude connector

Lets Claude read messages in the Discord servers you choose. Its tools are `list_servers`, `list_channels`, `list_archived_threads`, `list_pins`, `read_messages` and `search_messages`. It only ever sends GET requests to Discord, so it can't post, edit or delete.

There are two ways to run it:

- **On your own computer**, for you alone, in Claude Code. It reads with the bot's full access.
- **Hosted on Cloudflare**, for Claude on the web and on mobile. Each person signs in with Discord and can read only what they can read in Discord themselves.

Both need [Node.js](https://nodejs.org) 22.19 or later and [pnpm](https://pnpm.io/installation).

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

Fill in `.env`. To copy the server ID, turn on **Developer Mode** in Discord's settings, then right-click the server name and choose **Copy Server ID**. For several servers, separate the IDs with commas.

`DISCORD_CHANNEL_IDS` is optional here. Set it to limit Claude to particular channels and their threads.

## 4. Connect it to Claude Code

Run this in the project folder:

```sh
claude mcp add --scope user discord -- node --env-file="$PWD/.env" "$PWD/src/main.ts"
```

Then ask Claude, "What are the latest messages in general?"

## Host it for Claude on the web and mobile

Do steps 1 and 2 above, then follow [Host it on Cloudflare](docs/hosting.md). It also covers automatic deploys, adding more servers, and who can read what. The free plan is enough to start.

## Privacy

The hosted version checks each person's own Discord access on every request, and never stores or logs messages. The [privacy policy](PRIVACY.md) has the details.

## Development

```sh
pnpm lint
pnpm typecheck
pnpm test
```

`pnpm lint` also checks formatting. `pnpm format` fixes what it can. `pnpm test` fails if the tests cover less than 95% of the lines it can measure, which leaves out `src/main.ts` and `src/worker.ts`.

The tests in `test` simulate Discord. `test/worker.test.ts` runs the hosted version in Cloudflare's local runtime. `test/deploy.test.ts` runs a deploy against a simulated Cloudflare. `live/privacy.ts` checks who can read what in the real Discord; see [Test against the real Discord](docs/testing.md). `live/deployed.ts` checks the live connector, and runs only after a deploy. `src/main.ts` starts the local version and `src/worker.ts` the hosted one, and they share the rest.

## License

[MIT](LICENSE)
