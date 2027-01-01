# Host it on Cloudflare

You need a [Cloudflare account](https://dash.cloudflare.com/sign-up); the free plan is enough to start. First [create the bot and add it to your server](../README.md#1-create-the-bot) (steps 1 and 2).

## Set it up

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

Before you add the bot to a private server, test with a second Discord account that can't see one of the channels. Claude should neither list nor read that channel for that account. [Test against the real Discord](testing.md) automates most of this.

## Deploy automatically

Once the connector is live, GitHub can deploy each merge to `main` after the lint, type check and tests pass, including the [test against the real Discord](testing.md). A deploy keeps everyone's sign-ins and the settings from step 3 above, and doesn't need the storage ID.

1. In the Cloudflare dashboard, open [Account API tokens](https://dash.cloudflare.com/?to=/:account/api-tokens) and create a token from scratch. Set its scope to **Specified Workers**, choose `discord-claude-connector`, pick the **Editor** role, and add nothing else. Treat this token like the bot token: whoever holds it can replace the connector's code.
2. In the GitHub repository, open **Settings > Environments** and create an environment named `production`.
3. Under **Deployment branches and tags**, choose **Selected branches and tags** and add `main`. This keeps the token away from pull requests and other branches.
4. Under **Environment secrets**, add `CLOUDFLARE_API_TOKEN` with the token and `CLOUDFLARE_ACCOUNT_ID` with your account ID.

Every merge to `main` now goes live by itself. You can follow it on the **Actions** tab. After each deploy, GitHub checks that the live connector answers and refuses anyone who isn't signed in. If that fails, the new version is still live. To undo a deploy, run `pnpm exec wrangler rollback`.

A deploy that passes this check becomes a numbered release (`v1`, `v2` and so on), which tags the commit and lists the pull requests in it. The number needs no choosing, and a failed deploy gets none.

If you'd rather approve each deploy, turn on **Required reviewers** in the `production` environment, add yourself, leave **Prevent self-review** off, and turn off **Allow administrators to bypass configured protection rules**. Each deploy then waits on the **Actions** tab until you choose **Review deployments** and approve it. If another merge lands first, only the newest one waits.

## See what went wrong

When something fails, the connector logs one of the phrases in `src/failures.ts`, such as "Bot token rejected", and nothing about who was using it. To read them, open the connector in the Cloudflare dashboard and choose **Observability**. Cloudflare deletes them after seven days.

Keep the log settings in `wrangler.jsonc` as they are. Cloudflare's other logs would hold IP addresses.

## Get an email when it's down

GitHub can check the live connector every hour: that it answers, and that it refuses anyone who isn't signed in. It can't tell whether the bot's token still works.

1. In the GitHub repository, open **Settings > Secrets and variables > Actions**. On the **Variables** tab, add a repository variable named `LIVE_ADDRESS` with the connector's address, without `/mcp`. Until you do, every check fails.
2. In your [GitHub notification settings](https://github.com/settings/notifications), under **System > Actions**, choose **Email** and **Only notify for failed workflows**.

GitHub emails whoever last changed the schedule in `hourly.yml`, once for each failed check. It can start a check hours late when it's busy, and it turns the checks off after 60 days without any activity in the repository. You can turn them back on from the **Actions** tab.

## Add another server

Tell its members first, then add the bot, with the link from [step 2 of the bot setup](../README.md#2-add-it-to-your-server). With both settings on `all`, that turns the server on straight away, along with every channel the bot can see, including new ones. To keep a channel out, deny the bot **View Channel** in that channel's permissions. Private channels stay out until someone adds the bot to them.

If you use lists instead, run the two `secret put` commands again with the full lists. Each replaces the old list, and Cloudflare won't show you the old one, so keep a private copy.

One bot token covers every server, so give an especially sensitive server its own bot and deployment. Cloudflare's free plan allows 50 calls per request, which is enough for 49 connected servers.

## Who can read what

Any member of a connected server can connect, and sees only the servers they are in. On every request, the connector asks Discord whether that person is still in that server and can read that channel. It leaves out private threads, and age-restricted channels, because it can't check anyone's age. If a check fails, it returns nothing.

It stores each person's Discord account ID with their sign-in, and never stores or logs messages. A sign-in lasts until it goes unused for 30 days. See the [privacy policy](../PRIVACY.md), and share it with a server's members before you add the bot.
