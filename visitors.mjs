// This repo and its run logs are public, so never print visitor numbers outside --preview.
const site = process.env.SITE_URL ?? "https://chill-rust.ca";
const cloudflareApi = process.env.CLOUDFLARE_API ?? "https://api.cloudflare.com/client/v4/graphql";
const githubApi = process.env.GITHUB_API_URL ?? "https://api.github.com";
const { CLOUDFLARE_ANALYTICS_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account, GH_TOKEN: githubToken, GITHUB_REPOSITORY: repository } = process.env;
const webhook = process.env.DISCORD_VISITORS_WEBHOOK?.trim();
const preview = process.argv.includes("--preview") && !process.env.GITHUB_ACTIONS;
const postedFile = "visitors-posted.json";
const timeZone = "America/Toronto";
// Each report covers the 24 hours up to this time, Eastern.
const reportHour = 20;
// Cloudflare needs a few minutes to count the last visits.
const settleMs = 10 * 60 * 1000;
const launchDay = "2026-12-21";
const totalField = "Since launch";
const accent = 0x7dd3fc;
const ownHosts = ["chill-rust.ca", "www.chill-rust.ca"];
const rowLimit = 5000;

const query = `query($account: String!, $filter: AccountRumPageloadEventsAdaptiveGroupsFilter_InputObject!) {
  viewer { accounts(filter: { accountTag: $account }) {
    rows: rumPageloadEventsAdaptiveGroups(limit: ${rowLimit}, filter: $filter) {
      count sum { visits } dimensions { requestHost requestPath refererHost deviceType countryName }
    }
  } }
}`;

const request = (url, options = {}) => fetch(url, { signal: AbortSignal.timeout(20000), ...options });
const localDay = (date) => date.toLocaleDateString("en-CA", { timeZone });
const localHour = (date) => Number(date.toLocaleString("en-US", { timeZone, hour: "numeric", hourCycle: "h23" }));
const shiftDay = (day, days) => new Date(Date.parse(day + "T12:00:00Z") + days * 86400000).toISOString().slice(0, 10);

function endOf(day) {
  for (const offset of [4, 5]) {
    const date = new Date(Date.parse(day + "T00:00:00Z") + (reportHour + offset) * 3600000);
    if (localDay(date) === day && localHour(date) === reportHour) return date;
  }
  throw Error("Couldn't find the end of " + day);
}

function latestDay(now) {
  const settled = new Date(now - settleMs);
  const today = localDay(settled);
  return localHour(settled) >= reportHour ? today : shiftDay(today, -1);
}

async function loadPages() {
  const response = await request(site + "/sitemap.xml");
  if (!response.ok) throw Error("The sitemap answered " + response.status);
  const paths = [...(await response.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => new URL(url).pathname);
  if (!paths.length) throw Error("The sitemap lists no pages.");
  return new Set(paths);
}

async function loadDay(day, pages) {
  const filter = { datetime_geq: endOf(shiftDay(day, -1)).toISOString(), datetime_lt: endOf(day).toISOString() };
  const response = await request(cloudflareApi, {
    method: "POST",
    headers: { Authorization: "Bearer " + token.trim(), "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables: { account: account.trim(), filter } }),
  });
  if (!response.ok) throw Error("Cloudflare answered " + response.status);
  const { data, errors } = await response.json();
  if (errors?.length) throw Error("Cloudflare refused the question: " + errors[0].message.replaceAll(account.trim(), "(account)"));
  const rows = data.viewer.accounts[0].rows.map(({ count, sum, dimensions }) => ({ ...dimensions, views: count, visits: sum.visits }));
  // Bots ask for pages we've never had, such as /contact-us. Old news articles leave the sitemap, so those always count.
  const isReal = ({ requestHost, requestPath }) =>
    ownHosts.includes(requestHost) && (pages.has(requestPath) || /^\/news\/[\w-]+$/.test(requestPath));
  return rows.filter(isReal);
}

const total = (rows, key) => rows.reduce((sum, row) => sum + row[key], 0);
const plural = (count, word) => `${count.toLocaleString("en-CA")} ${word}${count === 1 ? "" : "s"}`;

function top(rows, field, key, size) {
  const counts = new Map();
  for (const row of rows) counts.set(row[field], (counts.get(row[field]) ?? 0) + row[key]);
  return [...counts].filter(([, count]) => count > 0).sort((a, b) => b[1] - a[1]).slice(0, size);
}

function pageName(path) {
  if (path === "/") return "Home";
  if (path === "/faq") return "FAQ";
  const words = path.split("/").pop().replaceAll("-", " ");
  const name = words.charAt(0).toUpperCase() + words.slice(1);
  return path.startsWith("/news/") ? "News: " + name : name;
}

function sourceName(host) {
  if (!host) return "Direct or an app";
  const name = host.replace(/^www\./, "");
  if (/^google\./.test(name)) return "Google";
  if (/(^|\.)discord(app)?\.com$/.test(name)) return "Discord";
  return name;
}

const countries = new Intl.DisplayNames("en", { type: "region" });
function countryName(code) {
  try {
    return countries.of(code);
  } catch {
    return "Unknown";
  }
}

function compared(visits, before) {
  if (visits === before) return "the same as the day before";
  return `${visits > before ? "up" : "down"} ${Math.abs(visits - before)} from the day before`;
}

async function addDays(from, to, pages, start) {
  const sum = { ...start };
  for (let day = from; day <= to; day = shiftDay(day, 1)) {
    const rows = await loadDay(day, pages);
    sum.visits += total(rows, "visits");
    sum.views += total(rows, "views");
  }
  return sum;
}

async function readTotal(messageId) {
  if (!messageId) return null;
  const response = await request(`${webhook}/messages/${messageId}`);
  if (!response.ok) return null;
  const field = (await response.json()).embeds?.[0]?.fields?.find(({ name }) => name === totalField);
  const [visits, views] = (field?.value.replaceAll(",", "").match(/\d+/g) ?? []).map(Number);
  return views === undefined ? null : { visits, views };
}

// Cloudflare forgets visits after about six months, so each report adds to the total in the last one and only recounts if that's gone.
async function runningTotal(day, pages, last) {
  try {
    const saved = await readTotal(last?.message);
    return await (saved ? addDays(shiftDay(last.day, 1), day, pages, saved) : addDays(launchDay, day, pages, { visits: 0, views: 0 }));
  } catch (error) {
    console.log("Leaving out the running total: " + error.message);
    return null;
  }
}

function toMessage(day, rows, before, sinceLaunch) {
  const visits = total(rows, "visits");
  const views = total(rows, "views");
  const inline = (entries, name) => entries.map(([key, count]) => `${name(key)} ${count}`).join(" · ");
  const list = (entries, name) => entries.map(([key, count], index) => `${index + 1}. ${name(key)}: ${count}`).join("\n");
  const outside = rows.filter((row) => !ownHosts.includes(row.refererHost)).map((row) => ({ ...row, refererHost: sourceName(row.refererHost) }));
  const phones = total(rows.filter((row) => row.deviceType !== "desktop"), "visits");
  const fields = [
    { name: totalField, value: sinceLaunch ? `${plural(sinceLaunch.visits, "visit")} · ${plural(sinceLaunch.views, "page")} viewed` : "" },
    { name: "Most viewed pages", value: list(top(rows, "requestPath", "views", 8), pageName) },
    { name: "Came from", value: inline(top(outside, "refererHost", "visits", 5), (name) => name) },
    { name: "Countries", value: inline(top(rows, "countryName", "visits", 5), countryName) },
    { name: "Phones and computers", value: visits ? `${Math.round((phones / visits) * 100)}% phones and tablets, ${100 - Math.round((phones / visits) * 100)}% computers` : "" },
  ].filter((field) => field.value);
  const label = new Date(day + "T12:00:00Z").toLocaleDateString("en-CA", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
  const embed = {
    title: `Website visitors · ${label}`,
    url: site,
    description: `**${plural(visits, "visit")}**, ${compared(visits, total(before, "visits"))}\n**${plural(views, "page")}** viewed`,
    fields,
    color: accent,
    footer: { text: "The 24 hours up to 8 PM Eastern, from Cloudflare. Known bot pages and most EU visitors aren't counted." },
  };
  return { username: "Website Visitors", embeds: [embed], allowed_mentions: { parse: [] } };
}

async function github(options = {}) {
  const response = await request(`${githubApi}/repos/${repository}/contents/${postedFile}`, {
    ...options,
    headers: { Authorization: "Bearer " + githubToken, Accept: "application/vnd.github+json" },
  });
  if (!response.ok) throw Error(`GitHub answered ${response.status} for ${postedFile}`);
  return response.json();
}

async function savePosted(posted, sha, message) {
  const content = Buffer.from(JSON.stringify(posted) + "\n").toString("base64");
  const saved = await github({ method: "PUT", body: JSON.stringify({ message, content, sha }) });
  return saved.content.sha;
}

async function buildReport(day, last) {
  const pages = await loadPages();
  const [rows, before, sinceLaunch] = await Promise.all([loadDay(day, pages), loadDay(shiftDay(day, -1), pages), runningTotal(day, pages, last)]);
  return toMessage(day, rows, before, sinceLaunch);
}

async function run() {
  const day = latestDay(new Date());
  if (preview) return console.log(JSON.stringify(await buildReport(day), null, 2));
  if (!webhook || !token || !account) return console.log("The visitor report isn't set up, so nothing is posted.");
  const { content, sha } = await github();
  const last = JSON.parse(Buffer.from(content, "base64").toString("utf8"));
  if (last.day >= day) return console.log("The visitor report is already posted.");
  const message = await buildReport(day, last);
  // Saved before posting, so a failed save can never post the same report every 15 minutes.
  const savedSha = await savePosted({ day }, sha, "Post the visitor report");
  const response = await request(webhook + "?wait=true", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(message) });
  if (response.ok) {
    console.log("Visitor report posted.");
    await savePosted({ day, message: (await response.json()).id }, savedSha, "Remember the visitor report's message");
    return;
  }
  if (response.status < 500) await savePosted(last, savedSha, "Try the visitor report again later");
  throw Error("Discord answered " + response.status);
}

await run();
