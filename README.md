# Discord Claude connector

Lets Claude read messages in the Discord servers you choose. Its tools are `list_servers`, `list_channels`, `list_archived_threads`, `list_pins` and `read_messages`. It only ever sends GET requests to Discord, so it can't post, edit or delete.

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

## Host it on Cloudflare

You need a [Cloudflare account](https://dash.cloudflare.com/sign-up); the free plan is enough to start. Do steps 1 and 2 above first.

1. Keep the bot private, so that only you can add it to a server. With the settings below, adding it is what turns a server on. In the Discord developer portal, set **Install Link** to **None** on the **Installation** page and save. Then turn off **Public Bot** on the **Bot** page.
2. Deploy from the project folder:

   ```sh
   pnpm install
   pnpm exec wrangler login
   pnpm run deploy
   ```

   It prints the connector's address, which ends in `workers.dev`. The connector refuses every request until the next step is done. The first deploy also adds a storage ID to `wrangler.jsonc`; keep that change on your computer and don't commit it.
3. Add the settings. Each command asks for the value, so it never ends up in a file:

   ```sh
   pnpm exec wrangler secret put DISCORD_BOT_TOKEN
   pnpm exec wrangler secret put DISCORD_CLIENT_ID
   pnpm exec wrangler secret put DISCORD_SERVER_ID
   pnpm exec wrangler secret put DISCORD_CHANNEL_IDS
   ```

   `DISCORD_CLIENT_ID` is the Application ID. Enter `all` for `DISCORD_SERVER_ID` and `DISCORD_CHANNEL_IDS` to cover every server the bot is in and every channel it can see there. To cover less, enter IDs separated by commas instead, with the channels from all your servers in one list. Threads follow their channel. A blank setting allows nothing.
4. On the **OAuth2** page of the Discord developer portal, add a redirect to the connector's address with `/callback` on the end, and save.
5. In Claude, open **Customize > Connectors**, add a custom connector with the connector's address and `/mcp` on the end, and sign in with Discord.

Before you add the bot to a private server, test with a second Discord account that can't see one of the channels. Claude should neither list nor read that channel for that account.

### Deploy automatically

Once the connector is live, GitHub can deploy each merge to `main` after the lint, type check and tests pass. A deploy keeps everyone's sign-ins and the settings from step 3, and doesn't need the storage ID.

1. In the Cloudflare dashboard, open [Account API tokens](https://dash.cloudflare.com/?to=/:account/api-tokens) and create a token from scratch. Set its scope to **Specified Workers**, choose `discord-claude-connector`, pick the **Editor** role, and add nothing else. Treat this token like the bot token: whoever holds it can replace the connector's code.
2. In the GitHub repository, open **Settings > Environments** and create an environment named `production`.
3. To approve each deploy, turn on **Required reviewers**, add yourself, and leave **Prevent self-review** off. Turn off **Allow administrators to bypass configured protection rules**, and save.
4. Under **Deployment branches and tags**, choose **Selected branches and tags** and add `main`. This keeps the token away from pull requests and other branches.
5. Under **Environment secrets**, add `CLOUDFLARE_API_TOKEN` with the token and `CLOUDFLARE_ACCOUNT_ID` with your account ID.

After a merge, open the run on the **Actions** tab, choose **Review deployments**, and approve it. If another merge lands first, only the newest one waits for approval. To undo a deploy, run `pnpm exec wrangler rollback`.

### Add another server

Tell its members first, then add the bot, as in step 2 of the bot setup. With both settings on `all`, that turns the server on straight away, along with every channel the bot can see, including new ones. To keep a channel out, deny the bot **View Channel** in that channel's permissions. Private channels stay out until someone adds the bot to them.

If you use lists instead, run the two `secret put` commands again with the full lists. Each replaces the old list, and Cloudflare won't show you the old one, so keep a private copy.

One bot token covers every server, so give an especially sensitive server its own bot and deployment. Cloudflare's free plan allows 50 calls per request, which is enough for 49 connected servers.

### Who can read what

Any member of a connected server can connect, and sees only the servers they are in. On every request, the connector asks Discord whether that person is still in that server and can read that channel. It leaves out private threads. If a check fails, it returns nothing.

It stores each person's Discord account ID with their sign-in, and never stores or logs messages. A sign-in lasts until it goes unused for 30 days. See the [privacy policy](PRIVACY.md), and share it with a server's members before you add the bot.

## Development

```sh
pnpm lint
pnpm typecheck
pnpm test
```

The tests simulate Discord. `test/worker.test.ts` runs the hosted version in Cloudflare's local runtime. `test/deploy.test.ts` runs a deploy against a simulated Cloudflare. `src/main.ts` starts the local version and `src/worker.ts` the hosted one, and they share the rest.

## License

[MIT](LICENSE)
