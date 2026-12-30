# Canadian Chill announcements

Copies the posts in our Discord announcements channel so [chill-rust.ca](https://chill-rust.ca) can show them. It checks about every 15 minutes. Edits and deletions on Discord are copied too. Posts from before `firstDay` in `sync.mjs` are left out.

- `sync.mjs` reads the channel with a read-only Discord bot.
- The `posts` branch holds the latest posts and their pictures. It is rewritten on every change, so it keeps no history.
- The bot token is the `DISCORD_BOT_TOKEN` Actions secret, and the channel is the `DISCORD_CHANNEL_ID` Actions variable. Never put the token in a file.

## Rust news

`news.mjs` runs on the same timer. When a new Facepunch article appears on [our news page](https://chill-rust.ca/news), it creates a post in our Discord news forum that links to the article on our site.

- The forum's webhook link is the `DISCORD_NEWS_WEBHOOK` Actions secret. Without it, nothing is posted. Never put the link in a file.
- `news-posted.json` lists the articles already posted. The script updates it before each post, so nothing is posted twice. To post older ones, or one again, run the workflow by hand and fill in `articles` with the ends of their links, such as `skin-deep`.
- Posts are tagged "Game update" (has patch notes), "Event" (a word in `eventWords`), "Community" (community updates) or otherwise "News", if the forum has those tags and the bot can see the channel.
- New articles ping the role in `newsRoleId`. Posts sent by hand show the role without pinging it.
- To add the role and missing tags to older posts, run the workflow by hand with `tag_existing` ticked. Nobody is pinged. The bot needs Manage Posts for the tags, and only touches posts made by the news webhook.
- `node news.mjs --preview` prints the newest article's post and every article's tags, without sending anything.

## Hall of Fame

`champions.mjs` runs on the same timer and saves who leads each leaderboard category this wipe, from GameSentry's public leaderboard. GameSentry doesn't keep past wipes, so this is the only record of the winners.

- The `champions` branch holds `champions.json`, newest wipe first. Never delete it: past winners can't be recovered from anywhere else.
- When a new wipe starts, the last saved leaders of the old one become its champions.

## Wipe totals

`totals.mjs` runs on the same timer and adds up what all players did this wipe, such as rockets fired and animals killed, from the same leaderboard. It saves server totals only, never who did what.

- The `totals` branch holds `totals.json`, newest wipe first. Never delete it: like the champions, past totals can't be recovered.
- `playtime` is in seconds, and `longest_kill` is the longest single kill in metres.

## Map poll

`poll.mjs` runs on the same timer and copies the newest map poll from our Discord poll channel, so the website can show it. Voting only happens on Discord.

- It only copies the poll another bot posted: the question, closing time, RustMaps links and how many people voted for each. It never copies who voted, or anything else said in the channel.
- Map pictures, land types and monuments come from RustMaps, with the `RUSTMAPS_API_KEY` Actions secret. The key is only used to look maps up. Without it, the poll shows no pictures.
- The `poll` branch holds `poll.json`. Once a poll closes, its result stays there until the next one.

## Visitor report

`visitors.mjs` runs on the same timer. Soon after 8 PM Eastern it posts the last 24 hours of website visits to a private Discord channel, once a day, from Cloudflare Web Analytics.

- It needs three Actions secrets: `CLOUDFLARE_ANALYTICS_TOKEN` (read-only analytics), `CLOUDFLARE_ACCOUNT_ID` and `DISCORD_VISITORS_WEBHOOK`. Without them, nothing is posted.
- `visitors-posted.json` holds the last day posted and its Discord message, so no report goes out twice.
- "Since launch" adds each day to the total in the last report, because Cloudflare forgets visits after about six months. If that message is deleted, it recounts from Cloudflare.
- This repo and its run logs are public, so the script never prints visitor numbers there. `node visitors.mjs --preview` prints a report on your own computer without sending it.

## Website problem alerts

`health.mjs` runs on the same timer. It checks that chill-rust.ca opens and its live information is still arriving, and posts to a private Discord channel only when something breaks or is fixed.

- A problem has to last at least 10 minutes, so it's seen on two runs in a row. The Rust server gets 40 minutes, because wipes and restarts take it down for a while.
- `health.json` holds the open problems, so each one is posted once.
- It needs the `DISCORD_ALERTS_WEBHOOK` Actions secret. Without it, nothing is checked.
- `node health.mjs --preview` runs the checks and `node health.mjs --sample` prints example alerts. Neither sends anything.
- It can't report its own timer stopping. A missing daily visitor report is the sign of that.
