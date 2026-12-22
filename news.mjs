const site = process.env.SITE_URL ?? "https://chill-rust.ca";
const discordApi = process.env.DISCORD_API ?? "https://discord.com/api/v10";
const githubApi = process.env.GITHUB_API_URL ?? "https://api.github.com";
const { DISCORD_BOT_TOKEN: botToken, GH_TOKEN: githubToken, GITHUB_REPOSITORY: repository } = process.env;
const webhook = process.env.DISCORD_NEWS_WEBHOOK?.trim();
const chosen = (process.env.NEWS_ARTICLES ?? "").split(/[\s,]+/).filter(Boolean);
const preview = process.argv.includes("--preview");
const postedFile = "news-posted.json";
const maxAgeMs = 14 * 24 * 60 * 60 * 1000;
const newsRoleId = "1542242645278064803";
const mention = `<@&${newsRoleId}>`;
const noPings = { parse: [] };
const eventWords = /\b(halloween|rustmas|christmas|new year|easter|valentines?|anniversary|birthday)\b/;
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

function toMessage(article, ping = false) {
  const link = site + article.article;
  const summary = shorten(article.take?.summary ?? article.summary ?? "", 1000);
  const changes = article.patch?.total ? `🔧 ${article.patch.total} ${article.patch.total === 1 ? "change" : "changes"} in the patch notes` : "";
  const description = [summary, changes, `**[Read it on chill-rust.ca →](${link})**`].filter(Boolean).join("\n\n");
  const embed = { title: shorten(article.title, 256), url: link, description, color: accent, timestamp: article.date, footer: { text: "Rust news from Facepunch Studios" } };
  return { thread_name: shorten(article.title, 100), content: mention, embeds: [embed], allowed_mentions: ping ? { roles: [newsRoleId] } : noPings };
}

async function loadPicture(article, retries = 3) {
  if (!article.image?.startsWith("/news-image/")) return null;
  const response = await request(site + article.image);
  if (response.ok) return response.blob();
  if (!retries) throw Error(`The picture for ${article.title} answered ${response.status}`);
  await wait(pauseMs);
  return loadPicture(article, retries - 1);
}

function tagNames(article) {
  const words = [article.title, article.article, article.id].join(" ").toLowerCase().replace(/[^a-z0-9]+/g, " ");
  const names = [];
  if (article.patch) names.push("game update");
  if (eventWords.test(words)) names.push("event");
  if (words.includes("community update")) names.push("community");
  return names.length ? names : ["news"];
}

const tagIds = (article, tags) => tagNames(article).map((name) => tags.find((tag) => tag.name.toLowerCase().includes(name))?.id).filter(Boolean);

async function discord(path, options = {}, retries = 3) {
  const headers = { Authorization: "Bot " + botToken, "User-Agent": userAgent, "Content-Type": "application/json" };
  const response = await request(discordApi + path, { ...options, headers });
  if (response.status !== 429 || !retries) return response;
  const { retry_after: seconds } = await response.json();
  await wait(Math.min(seconds, 30) * 1000);
  return discord(path, options, retries - 1);
}

async function loadHook() {
  const response = await request(webhook, { headers: { "User-Agent": userAgent } });
  if (!response.ok) throw Error("Discord refused the news webhook: " + response.status);
  return response.json();
}

async function findTags(article) {
  const { channel_id: channelId } = await loadHook();
  const response = await discord("/channels/" + channelId);
  if (!response.ok) {
    console.log(`Posting without a tag: the bot can't see the news channel (${response.status}).`);
    return [];
  }
  return tagIds(article, (await response.json()).available_tags ?? []);
}

async function read(path) {
  const response = await discord(path);
  if (!response.ok) throw Error(`Discord answered ${response.status} for ${path.split("?")[0]}`);
  return response.json();
}

async function explainPermissions(forum) {
  const me = await read("/users/@me");
  const [member, roles] = await Promise.all([read(`/guilds/${forum.guild_id}/members/${me.id}`), read(`/guilds/${forum.guild_id}/roles`)]);
  const held = [forum.guild_id, ...member.roles];
  const overwrites = forum.permission_overwrites ?? [];
  console.log("This bot is called: " + me.username);
  const sources = [
    { from: "everyone", set: overwrites.filter((entry) => entry.id === forum.guild_id) },
    { from: "the bot's roles", set: overwrites.filter((entry) => member.roles.includes(entry.id)) },
    { from: "the bot itself", set: overwrites.filter((entry) => entry.id === me.id) },
  ];
  for (const [name, bit] of Object.entries({ "View Channel": 1n << 10n, "Manage Posts": 1n << 34n, "Manage Channel": 1n << 4n })) {
    const has = (value) => Boolean(BigInt(value) & bit);
    let allowed = roles.some((role) => held.includes(role.id) && has(role.permissions));
    const steps = ["server-wide " + (allowed ? "yes" : "no")];
    for (const { from, set } of sources) {
      const allow = set.some((entry) => has(entry.allow));
      const deny = set.some((entry) => has(entry.deny));
      if (allow || deny) steps.push(`${from} ${allow ? "allowed" : "denied"}`);
      allowed = allow || (allowed && !deny);
    }
    console.log(`${name}: ${allowed ? "yes" : "no"} (${steps.join(", ")})`);
  }
}

async function updateExisting() {
  const [hook, articles] = await Promise.all([loadHook(), loadArticles()]);
  const forum = await read("/channels/" + hook.channel_id);
  const tags = forum.available_tags ?? [];
  console.log("Tags in the forum: " + (tags.map((tag) => tag.name).join(", ") || "none"));
  const [active, archived] = await Promise.all([read(`/guilds/${forum.guild_id}/threads/active`), read(`/channels/${forum.id}/threads/archived/public?limit=100`)]);
  const threads = [...active.threads, ...archived.threads].filter((thread) => thread.parent_id === forum.id && thread.owner_id === hook.id);
  console.log(`Posts from the news webhook: ${threads.length}`);
  const role = (await read(`/guilds/${forum.guild_id}/roles`)).find((candidate) => candidate.id === newsRoleId);
  if (!role) throw Error("The news role doesn't exist on this server.");
  console.log("News role: " + role.name);
  for (const thread of threads) await addMention(thread);
  for (const thread of threads) {
    const article = articles.find((candidate) => shorten(candidate.title, 100) === thread.name);
    if (!article) {
      console.log("Left alone, no matching article: " + thread.name);
      continue;
    }
    const current = thread.applied_tags ?? [];
    const next = [...new Set([...current, ...tagIds(article, tags)])].slice(0, 5);
    const names = next.map((id) => tags.find((tag) => tag.id === id)?.name).join(", ") || "none";
    if (next.length > current.length) {
      const response = await discord("/channels/" + thread.id, { method: "PATCH", body: JSON.stringify({ applied_tags: next }) });
      if (response.status === 403) await explainPermissions(forum);
      if (!response.ok) throw Error(`Discord answered ${response.status} when tagging ${thread.name}: ${await response.text()}`);
      await wait(500);
    }
    console.log(`Tagged: ${thread.name} = ${names}`);
  }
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

async function callWebhook(url, options, retries = 3) {
  const response = await request(url, { ...options, headers: { "User-Agent": userAgent, ...options.headers } });
  if (response.status !== 429 || !retries) return response;
  const { retry_after: seconds } = await response.json();
  await wait(Math.min(seconds, 30) * 1000);
  return callWebhook(url, options, retries - 1);
}

async function addMention(thread) {
  const url = `${webhook}/messages/${thread.id}?thread_id=${thread.id}`;
  const current = await callWebhook(url, {});
  if (!current.ok) throw Error(`Discord answered ${current.status} when reading ${thread.name}`);
  const { content } = await current.json();
  if (content.includes(mention)) return;
  const body = JSON.stringify({ content: [mention, content].filter(Boolean).join("\n"), allowed_mentions: noPings });
  const response = await callWebhook(url, { method: "PATCH", headers: { "Content-Type": "application/json" }, body });
  if (!response.ok) throw Error(`Discord answered ${response.status} when adding the role to ${thread.name}: ${await response.text()}`);
  console.log("Role added: " + thread.name);
  await wait(500);
}

async function send(message, picture) {
  const form = new FormData();
  if (picture) {
    message.embeds[0].image = { url: "attachment://news.webp" };
    form.append("files[0]", picture, "news.webp");
  }
  form.append("payload_json", JSON.stringify(message));
  return callWebhook(webhook + "?wait=true", { method: "POST", body: form });
}

async function post(article, posted, ping) {
  const [tags, picture] = await Promise.all([findTags(article), loadPicture(article)]);
  const message = { ...toMessage(article, ping), applied_tags: tags };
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
    const articles = await loadArticles();
    console.log(JSON.stringify({ ...toMessage(articles[0], true), picture: articles[0].image }, null, 2));
    return console.log(articles.map((article) => article.title + " = " + tagNames(article).join(", ")).join("\n"));
  }
  if (!webhook) return console.log("DISCORD_NEWS_WEBHOOK isn't set, so no news is posted.");
  if (process.env.TAG_EXISTING === "true") return updateExisting();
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
  await post(article, posted, true);
}

await run();
