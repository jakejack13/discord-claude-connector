# Test against the real Discord

`live/privacy.ts` runs the connector's code against a real server made for testing. It asks what two people can read there: the server's owner, and an ordinary member who can't see one channel. It only needs their user IDs, so it never signs in as anyone.

CI runs it on every pull request, before every deploy, and once a day in case Discord changes something. A failure stops the deploy. If the setup below is missing or incomplete, the test fails instead of skipping. Pull requests from forks don't get the secrets, so it always fails there. Dependabot's pull requests don't get them either, so it is skipped there and first runs after the merge, before the deploy.

## Set it up

1. [Create a second bot](../README.md#1-create-the-bot) just for testing, and keep it private. Add it to the test server and to no other. The test refuses to run if the bot is in more than one server. Never use the live bot's token here.
2. In the test server, have a text channel called `general` that everyone can read, and one called `private-test` that the ordinary member can't see. Add the test bot to `private-test`.
3. In each of the two channels, post a message with a few unusual words and pin it. Then start a thread from it and post a reply with a few unusual words. Use different words each time, and keep the pinned message among the channel's latest 100.
4. In the GitHub repository, open **Settings > Secrets and variables > Actions** and add two repository secrets:
   - `TEST_BOT_TOKEN`: the test bot's token.
   - `TEST_MEMBER_ID`: the ordinary member's user ID. With **Developer Mode** on, open their profile in Discord and choose **Copy User ID**.

CI logs are public, so the test never prints IDs, names or messages, even when it fails.

## What it doesn't cover

It doesn't sign in with Discord, so repeat the test by hand with a second account after changing the sign-in.

GitHub turns off the daily run after 60 days without any activity in the repository. You can turn it back on from the **Actions** tab.

## Test in staging

Each merge is also deployed to a staging connector, which uses the test bot and has a Cloudflare account of its own. The same access checks then run through it over the internet. Each run makes sign-ins that last an hour for the two people above and a stranger, so nobody signs in with Discord. Then it causes an error, and checks that Cloudflare's log holds only the kind of error, with no IP address, account ID or part of the request. Production doesn't wait for staging yet.

Use a separate Cloudflare account, because the tests need a token that can change every sign-in in its account.

1. In the Cloudflare dashboard, open the account switcher and create another free account. Open **Workers & Pages** there once, and pick a `workers.dev` subdomain if it asks. The name shows up in public logs.
2. In that account, create an account API token that can edit **Workers Scripts**, **Workers KV Storage** and **Workers Observability**.
3. In the GitHub repository, create an environment named `staging`, limited to `main`. Add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` for that account as environment secrets.
