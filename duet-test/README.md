# Duet connector test

A throwaway server that answers one question: can Claude Duet call a custom connector? It has one tool, which returns a random code. It has no Discord access and no secrets.

It has no sign-in, so anyone with the URL can call it while it is deployed. Remove it when you finish.

## 1. Deploy

You need [pnpm](https://pnpm.io/installation) and a free [Cloudflare account](https://dash.cloudflare.com/sign-up). In this folder:

```sh
pnpm install
pnpm exec wrangler login
pnpm run deploy
pnpm run logs
```

`deploy` prints the server's URL. Leave `logs` running so you can see each call.

## 2. Add it to Claude

In Claude on the web, open **Customize > Connectors**, click **+ Add**, then **Add custom connector**. Enter the URL with `/mcp` on the end, and choose **No sign-in** if asked.

## 3. Test

Ask each of these: "Use the duet-test connector to get a test code."

1. A normal Claude chat on the web. This checks the setup.
2. The Claude app on your phone.
3. Duet.
4. Duet, as a scheduled task a few minutes from now.

A test passes when the code in the answer matches a new `get_test_code returned ...` line in the logs.

If 1 passes and 3 fails, Duet can't use the connector. If only 4 fails, Duet can use it when asked but not on a schedule.

## 4. Remove

Run `pnpm run remove`, then remove the connector in Claude.
