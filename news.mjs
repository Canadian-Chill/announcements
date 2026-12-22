const site = process.env.SITE_URL ?? "https://chill-rust.ca";
const discordApi = process.env.DISCORD_API ?? "https://discord.com/api/v10";
const githubApi = process.env.GITHUB_API_URL ?? "https://api.github.com";
const { DISCORD_BOT_TOKEN: botToken, GH_TOKEN: githubToken, GITHUB_REPOSITORY: repository } = process.env;
const webhook = process.env.DISCORD_NEWS_WEBHOOK?.trim();
const chosen = (process.env.NEWS_ARTICLES ?? "").split(/[\s,]+/).filter(Boolean);
const preview = process.argv.includes("--preview");
const postedFile = "news-posted.json";
const maxAgeMs = 14 * 24 * 60 * 60 * 1000;
const pauseMs = 2000;
const accent = 0x7dd3fc;
const userAgent = "DiscordBot (https://github.com, 1.0)";

const request = (url, options = {}) => fetch(url, { signal: AbortSignal.timeout(20000), ...options });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const shorten = (text, max) => (text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text);

async function loadArticles() {
  const response = await request(site + "/news.json");
  if (!response.ok) throw Error("The site's news answered " + response.status);
  const { posts } = await response.json();
  return posts.filter((post) => post.title && /^\/news\/[\w-]+$/.test(post.article));
}

function toMessage(article) {
  const link = site + article.article;
  const summary = shorten(article.take?.summary ?? article.summary ?? "", 1000);
  const changes = article.patch?.total ? `🔧 ${article.patch.total} ${article.patch.total === 1 ? "change" : "changes"} in the patch notes` : "";
  const description = [summary, changes, `**[Read it on chill-rust.ca →](${link})**`].filter(Boolean).join("\n\n");
  const embed = { title: shorten(article.title, 256), url: link, description, color: accent, timestamp: article.date, footer: { text: "Rust news from Facepunch Studios" } };
  return { thread_name: shorten(article.title, 100), embeds: [embed], allowed_mentions: { parse: [] } };
}

async function loadPicture(article, retries = 3) {
  if (!article.image?.startsWith("/news-image/")) return null;
  const response = await request(site + article.image);
  if (response.ok) return response.blob();
  if (!retries) throw Error(`The picture for ${article.title} answered ${response.status}`);
  await wait(pauseMs);
  return loadPicture(article, retries - 1);
}

async function findTags(article) {
  const hook = await request(webhook, { headers: { "User-Agent": userAgent } });
  if (!hook.ok) throw Error("Discord refused the news webhook: " + hook.status);
  const { channel_id: channelId } = await hook.json();
  const response = await request(`${discordApi}/channels/${channelId}`, { headers: { Authorization: "Bot " + botToken, "User-Agent": userAgent } });
  if (!response.ok) {
    console.log(`Posting without a tag: the bot can't see the news channel (${response.status}).`);
    return [];
  }
  const { available_tags: tags = [] } = await response.json();
  const wanted = article.patch ? ["game update", "news"] : ["news", "game update"];
  const match = wanted.map((name) => tags.find((tag) => tag.name.toLowerCase().includes(name))).find(Boolean);
  return match ? [match.id] : [];
}

async function github(options = {}) {
  const response = await request(`${githubApi}/repos/${repository}/contents/${postedFile}`, {
    ...options,
    headers: { Authorization: "Bearer " + githubToken, Accept: "application/vnd.github+json" },
  });
  if (!response.ok) throw Error(`GitHub answered ${response.status} for ${postedFile}`);
  return response.json();
}

async function loadPosted() {
  const { content, sha } = await github();
  return { ids: JSON.parse(Buffer.from(content, "base64").toString("utf8")), sha };
}

async function savePosted(ids, sha, message) {
  const content = Buffer.from(JSON.stringify(ids, null, 2) + "\n").toString("base64");
  const saved = await github({ method: "PUT", body: JSON.stringify({ message, content, sha }) });
  return saved.content.sha;
}

async function send(message, picture, retries = 3) {
  const form = new FormData();
  if (picture) {
    message.embeds[0].image = { url: "attachment://news.webp" };
    form.append("files[0]", picture, "news.webp");
  }
  form.append("payload_json", JSON.stringify(message));
  const response = await request(webhook + "?wait=true", { method: "POST", headers: { "User-Agent": userAgent }, body: form });
  if (response.status !== 429 || !retries) return response;
  const { retry_after: seconds } = await response.json();
  await wait(Math.min(seconds, 30) * 1000);
  return send(message, picture, retries - 1);
}

async function post(article, posted) {
  const [tags, picture] = await Promise.all([findTags(article), loadPicture(article)]);
  const message = { ...toMessage(article), applied_tags: tags };
  const before = posted.ids;
  const isRecorded = before.includes(article.id);
  if (!isRecorded) {
    posted.ids = [article.id, ...before];
    posted.sha = await savePosted(posted.ids, posted.sha, "Post news: " + article.title);
  }
  const response = await send(message, picture);
  if (response.ok) return console.log("Posted: " + article.title);
  const reason = await response.text();
  if (response.status < 500 && !isRecorded) await savePosted(before, posted.sha, "Try again later: " + article.title);
  throw Error(`Discord answered ${response.status}: ${reason}`);
}

async function run() {
  if (preview) {
    const [article] = await loadArticles();
    return console.log(JSON.stringify({ ...toMessage(article), picture: article.image }, null, 2));
  }
  if (!webhook) return console.log("DISCORD_NEWS_WEBHOOK isn't set, so no news is posted.");
  const [articles, posted] = await Promise.all([loadArticles(), loadPosted()]);
  const oldestFirst = articles.toSorted((a, b) => a.date.localeCompare(b.date));
  if (chosen.length) {
    const missing = chosen.filter((slug) => !articles.some((article) => article.article === "/news/" + slug));
    if (missing.length) throw Error("Not on the news page: " + missing.join(", "));
    for (const article of oldestFirst.filter((candidate) => chosen.includes(candidate.article.slice(6)))) {
      await post(article, posted);
      await wait(pauseMs);
    }
    return;
  }
  const isNew = (article) => !posted.ids.includes(article.id) && Date.now() - Date.parse(article.date) < maxAgeMs;
  const article = oldestFirst.find(isNew);
  if (!article) return console.log("No new articles.");
  await post(article, posted);
}

await run();
