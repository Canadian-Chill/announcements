import { lookup } from "node:dns/promises";

const site = process.env.SITE_URL ?? "https://chill-rust.ca";
const leaderboardApi = process.env.LEADERBOARD_API ?? "https://api.gamesentry.gg/v1/public/servers/01a1844b-a02d-7254-adce-ba5a58f5dea5/leaderboard";
const storeApi = process.env.STORE_API ?? "https://headless.tebex.io/api/accounts/120gj-30d15901015202767721c42cd2c4e7adaefae2a5/categories?includePackages=1";
const joinHost = process.env.JOIN_HOST ?? "main.chill-rust.ca";
const githubApi = process.env.GITHUB_API_URL ?? "https://api.github.com";
const { GH_TOKEN: githubToken, GITHUB_REPOSITORY: repository } = process.env;
const webhook = process.env.DISCORD_ALERTS_WEBHOOK?.trim();
const preview = process.argv.includes("--preview");
const stateFile = "health.json";
const pages = ["/", "/server", "/map", "/leaderboard", "/events", "/store", "/news", "/rules", "/tools/rule-checker", "/tools/crop-genes", "/tools/upkeep", "/tools/electricity"];
const minuteMs = 60 * 1000;
// Long enough that a problem has to be seen on two runs in a row, so a deploy or a hiccup stays quiet.
const patience = 10;
const problemColour = 0xfbbf24;
const fixedColour = 0x6ee7b7;

const request = (url, options = {}) => fetch(url, { signal: AbortSignal.timeout(20000), ...options });

async function readJson(url) {
  const response = await request(url);
  if (!response.ok) throw Error("answered " + response.status);
  return response.json();
}

// When a source stops working, the site keeps showing its last good copy, so check its age as well.
function requireFresh({ updatedAt }, maxMinutes) {
  const age = (Date.now() - Date.parse(updatedAt)) / minuteMs;
  if (!(age <= maxMinutes)) throw Error("not updated for " + Math.round(age) + " minutes");
}

function requireSome(list) {
  if (!Array.isArray(list) || !list.length) throw Error("came back empty");
}

const isUp = {
  key: "site",
  problem: "The website is down",
  fixed: "The website is back up",
  help: "Players can't open chill-rust.ca.",
  async test() {
    const response = await request(site + "/");
    if (!response.ok || !(await response.text()).includes("Canadian Chill")) throw Error("Home answered " + response.status);
  },
};

const checks = [
  {
    key: "pages",
    problem: "Some pages won't open",
    fixed: "All pages open again",
    help: "The rest of the site is up.",
    async test() {
      const results = await Promise.all(pages.map(async (page) => ({ page, ok: await request(site + page).then((response) => response.ok, () => false) })));
      const broken = results.filter(({ ok }) => !ok).map(({ page }) => page);
      if (broken.length) throw Error("not opening: " + broken.join(", "));
    },
  },
  {
    key: "server",
    problem: "The Rust server is showing as offline",
    fixed: "The Rust server is showing as online again",
    help: "GameSentry can't see the server, so players may not be able to join.",
    // Wipes and restarts take the server down for a while.
    patience: 40,
    async test() {
      if ((await readJson(site + "/stats")).status !== "online") throw Error("offline");
    },
  },
  {
    key: "join",
    problem: "The join address isn't working",
    fixed: "The join address works again",
    help: `${joinHost} doesn't lead anywhere, so the join command will fail.`,
    test: () => lookup(joinHost),
  },
  {
    key: "leaderboard",
    problem: "The leaderboard isn't loading",
    fixed: "The leaderboard is loading again",
    help: "It comes from GameSentry.",
    async test() {
      requireSome((await readJson(leaderboardApi + "?scope=lifetime&group=overall&page=1&pageSize=1")).entries);
    },
  },
  {
    key: "activity",
    problem: "Server activity isn't updating",
    fixed: "Server activity is updating again",
    help: "It comes from GameSentry.",
    test: async () => requireFresh(await readJson(site + "/activity.json"), 30),
  },
  {
    key: "map",
    problem: "The current map isn't updating",
    fixed: "The current map is updating again",
    help: "It comes from GameSentry.",
    test: async () => requireFresh(await readJson(site + "/map.json"), 30),
  },
  {
    key: "calendar",
    problem: "The events calendar isn't updating",
    fixed: "The events calendar is updating again",
    help: "It comes from GameSentry. Wipe dates may be out of date.",
    async test() {
      const calendar = await readJson(site + "/calendar.json");
      requireSome(calendar.events);
      requireFresh(calendar, 30);
    },
  },
  {
    key: "store",
    problem: "Store prices aren't loading",
    fixed: "Store prices are loading again",
    help: "They come from Tebex. Visitors can't see VIP, titles or events on the Store page.",
    async test() {
      requireSome((await readJson(storeApi)).data?.flatMap((category) => category.packages));
    },
  },
  {
    key: "merch",
    problem: "Merch isn't loading",
    fixed: "Merch is loading again",
    help: "It comes from our Printify shop.",
    test: async () => requireSome((await readJson(site + "/merch.json")).items),
  },
  {
    key: "news",
    problem: "Rust news isn't updating",
    fixed: "Rust news is updating again",
    help: "It comes from Facepunch.",
    async test() {
      const news = await readJson(site + "/news.json");
      requireSome(news.posts);
      requireFresh(news, 150);
    },
  },
  {
    key: "announcements",
    problem: "Our announcements aren't loading",
    fixed: "Our announcements are loading again",
    help: "They're copied from Discord.",
    test: async () => requireSome((await readJson(site + "/announcements.json")).posts),
  },
  {
    key: "bot",
    problem: "Part of the Discord bot is failing",
    fixed: "The Discord bot is working again",
    help: "It copies announcements and map votes, and saves each wipe's winners and totals.",
    async test() {
      if (!repository) return;
      const { workflow_runs: runs } = await github(`actions/workflows/sync.yml/runs?status=completed&per_page=1`);
      if (runs[0]?.conclusion === "failure") throw Error("the last run failed");
    },
  },
];
const all = [isUp, ...checks];

async function github(path, options = {}) {
  const response = await request(`${githubApi}/repos/${repository}/${path}`, {
    ...options,
    headers: { Authorization: "Bearer " + githubToken, Accept: "application/vnd.github+json" },
  });
  if (!response.ok) throw Error(`GitHub answered ${response.status} for ${path.split("?")[0]}`);
  return response.json();
}

async function runCheck(check) {
  try {
    await check.test();
    return { check };
  } catch (error) {
    return { check, reason: error.name === "TimeoutError" ? "too slow to answer" : error.message };
  }
}

async function runChecks() {
  const up = await runCheck(isUp);
  // With the site down everything else fails too, so only report that.
  return up.reason ? [up] : [up, ...(await Promise.all(checks.map(runCheck)))];
}

// Each open problem is saved as { since, alerted }, by its key.
function compare(before, results, now) {
  const after = { ...before };
  const broken = [];
  const fixed = [];
  for (const { check, reason } of results) {
    const known = before[check.key];
    if (!reason) {
      delete after[check.key];
      if (known?.alerted) fixed.push({ check, since: known.since });
    } else {
      const since = known?.since ?? now.toISOString();
      const isDue = now - Date.parse(since) >= (check.patience ?? patience) * minuteMs;
      after[check.key] = { since, alerted: known?.alerted || isDue };
      if (isDue && !known?.alerted) broken.push({ check, since, reason });
    }
  }
  return { after, broken, fixed };
}

// Discord shows these in each reader's own time.
const clock = (iso) => `<t:${Math.floor(Date.parse(iso) / 1000)}:t>`;

function duration(ms) {
  const minutes = Math.round(ms / minuteMs);
  const parts = [[Math.floor(minutes / 60), "hour"], [minutes % 60, "minute"]].filter(([count]) => count);
  return parts.map(([count, word]) => `${count} ${word}${count === 1 ? "" : "s"}`).join(" ") || "under a minute";
}

function toMessage({ broken, fixed }, now) {
  const embeds = [];
  if (broken.length) {
    embeds.push({
      title: broken.length === 1 ? "⚠️ " + broken[0].check.problem : `⚠️ ${broken.length} website problems`,
      url: site,
      description: broken
        .map(({ check, since, reason }) => `${broken.length > 1 ? `**${check.problem}**\n` : ""}${check.help}\nSince ${clock(since)} · ${reason}`)
        .join("\n\n"),
      color: problemColour,
    });
  }
  if (fixed.length) {
    embeds.push({
      title: "✅ Fixed",
      url: site,
      description: fixed.map(({ check, since }) => `**${check.fixed}** after about ${duration(now - Date.parse(since))}.`).join("\n"),
      color: fixedColour,
    });
  }
  return { username: "Website Alerts", embeds, allowed_mentions: { parse: [] } };
}

async function saveState(state, sha, message) {
  const content = Buffer.from(JSON.stringify(state, null, 2) + "\n").toString("base64");
  return (await github("contents/" + stateFile, { method: "PUT", body: JSON.stringify({ message, content, sha }) })).content.sha;
}

async function run() {
  const now = new Date();
  if (preview) {
    for (const { check, reason } of await runChecks()) console.log(`${reason ? "PROBLEM" : "ok     "} ${check.key}${reason ? ": " + reason : ""}`);
    return;
  }
  if (!webhook) return console.log("DISCORD_ALERTS_WEBHOOK isn't set, so nothing is checked.");
  const [results, saved] = await Promise.all([runChecks(), github("contents/" + stateFile)]);
  for (const { check, reason } of results) if (reason) console.log(`${check.key}: ${reason}`);
  const before = JSON.parse(Buffer.from(saved.content, "base64").toString("utf8"));
  const { after, broken, fixed } = compare(before, results, now);
  if (JSON.stringify(after) === JSON.stringify(before)) return console.log("Nothing new to report.");
  // Saved before posting, so a failed save can never post the same alert every 15 minutes.
  const sha = await saveState(after, saved.sha, "Update the website's health");
  if (!broken.length && !fixed.length) return console.log("Noted. Waiting for the next run before saying anything.");
  const body = JSON.stringify(toMessage({ broken, fixed }, now));
  const response = await request(webhook + "?wait=true", { method: "POST", headers: { "Content-Type": "application/json" }, body });
  if (response.ok) return console.log("Alert posted.");
  await saveState(before, sha, "Try the alert again later");
  throw Error("Discord answered " + response.status);
}

if (process.argv.includes("--sample")) {
  const now = new Date();
  const ago = (minutes) => new Date(now - minutes * minuteMs).toISOString();
  const pick = (key, minutes, reason) => ({ check: all.find((check) => check.key === key), since: ago(minutes), reason });
  console.log(JSON.stringify([
    toMessage({ broken: [pick("store", 15, "answered 503")], fixed: [] }, now),
    toMessage({ broken: [pick("activity", 15, "not updated for 44 minutes"), pick("calendar", 15, "not updated for 41 minutes")], fixed: [] }, now),
    toMessage({ broken: [], fixed: [pick("store", 75)] }, now),
  ].map((message) => message.embeds[0]), null, 2));
} else await run();
