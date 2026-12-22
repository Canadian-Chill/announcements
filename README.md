# Canadian Chill announcements

Copies the posts in our Discord announcements channel so [chill-rust.ca](https://chill-rust.ca) can show them. It checks about every 15 minutes. Edits and deletions on Discord are copied too. Posts from before `firstDay` in `sync.mjs` are left out.

- `sync.mjs` reads the channel with a read-only Discord bot.
- The `posts` branch holds the latest posts and their pictures. It is rewritten on every change, so it keeps no history.
- The bot token is the `DISCORD_BOT_TOKEN` Actions secret, and the channel is the `DISCORD_CHANNEL_ID` Actions variable. Never put the token in a file.
