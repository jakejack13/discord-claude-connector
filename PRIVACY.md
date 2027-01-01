# Privacy

Last updated: 1 January 2027

This covers the hosted version of the Discord Claude connector. Whoever deploys a copy is responsible for it. For questions or a deletion request, contact the person who added the bot to your server.

## What it reads

When you ask Claude to read Discord, the connector gets the server list, channel list or messages you asked for from Discord. If you set up a scheduled task in Claude that reads Discord, it does the same each time the task runs, without you asking again. For a search, it sends Discord your search words and the channels you can read. It covers the servers its owner has added the bot to, unless they have chosen a shorter list. In those servers, it reads a channel only if both the bot and you can open it in Discord. It checks your access on every request.

Messages include their authors' display names, the names of attached files, poll results and reaction counts, but not who voted or reacted. Private threads, age-restricted channels and links to attachments are left out.

## Where it goes

What it reads is sent to Claude, which is run by Anthropic, for the person who asked. It then falls under that person's Claude settings and [Anthropic's privacy policy](https://www.anthropic.com/legal/privacy). The connector passes through Cloudflare, which hosts it. It is not sold or sent to anyone else.

Copies stay in Claude. Deleting a message in Discord, or removing the bot, doesn't remove what Claude has already read into someone's chat.

People with access to a channel can use Claude to read messages that others wrote there. Server owners should tell their members before the bot is added.

## What it keeps

- Your Discord account ID, stored with your sign-in so it knows whose access to check. It is removed after 30 days without use.
- A record of errors, for up to seven days. It holds the kind of error, when it happened, and technical details of the request, such as its number and which part of the connector it reached. It doesn't hold who was using the connector, their IP address or what they asked for.
- No messages, names, server or channel names or Discord sign-in tokens, in storage or in logs.

## Your choices

- Disconnect the connector in Claude to stop using it.
- Ask the connector's owner to delete your sign-in sooner.
- A server's admins can remove the bot, or its access to a channel, at any time. That stops all reading there.
