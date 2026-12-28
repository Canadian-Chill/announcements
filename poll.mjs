import { readFile, writeFile } from "node:fs/promises";

const discordApi = process.env.DISCORD_API ?? "https://discord.com/api/v10";
const rustMapsApi = process.env.RUSTMAPS_API ?? "https://api.rustmaps.com/v4";
const { DISCORD_BOT_TOKEN: token, RUSTMAPS_API_KEY: rustMapsKey } = process.env;
const channelId = "1031636823987990560";
const file = process.argv[2];
const mapLink = /https:\/\/rustmaps\.com\/map\/(\d+)_(\d+)/;

if (!token || !file) throw Error("Set DISCORD_BOT_TOKEN and pass the file to save the poll in.");

async function discord(path, retries = 3) {
  const response = await fetch(discordApi + path, {
    headers: { Authorization: "Bot " + token, "User-Agent": "DiscordBot (https://github.com, 1.0)" },
    signal: AbortSignal.timeout(15000),
  });
  if (response.status === 429 && retries) {
    const { retry_after: seconds } = await response.json();
    await new Promise((resolve) => setTimeout(resolve, Math.min(seconds, 30) * 1000));
    return discord(path, retries - 1);
  }
  if (response.status === 404) return null;
  if (!response.ok) throw Error(`Discord answered ${response.status} for ${path.split("?")[0]}`);
  return response.json();
}

const embedText = (message) =>
  (message.embeds ?? []).flatMap((embed) => [embed.description, ...(embed.fields ?? []).map((field) => field.value)]).filter(Boolean).join("\n");

function readChoices(message) {
  return embedText(message)
    .split("\n")
    .map((line) => ({ emoji: line.split(/[\s[(<]*https:/)[0].trim(), link: line.match(mapLink) }))
    .filter(({ link }) => link)
    .map(({ emoji, link }, index) => ({ letter: String.fromCharCode(65 + index), emoji, url: link[0], size: Number(link[1]), seed: Number(link[2]) }));
}

const isMapPoll = (message) => message.author?.bot && readChoices(message).length > 1;

function readQuestion(message) {
  const fields = (message.embeds ?? []).flatMap((embed) => embed.fields ?? []);
  return fields.find((field) => /question/i.test(field.name))?.value.trim() ?? "";
}

function readEnd(message) {
  const seconds = embedText(message).match(/<t:(\d+)(?::\w)?>/)?.[1];
  return seconds ? new Date(seconds * 1000).toISOString() : null;
}

async function countPeople(messageId, reaction) {
  const emoji = encodeURIComponent(reaction.emoji.id ? reaction.emoji.name + ":" + reaction.emoji.id : reaction.emoji.name);
  let people = 0;
  let after = "0";
  while (true) {
    const users = (await discord(`/channels/${channelId}/messages/${messageId}/reactions/${emoji}?limit=100&after=${after}`)) ?? [];
    people += users.filter((user) => !user.bot).length;
    if (users.length < 100) return people;
    after = users.at(-1).id;
  }
}

function countMonuments(monuments) {
  const counts = {};
  for (const { type } of monuments ?? []) counts[type] = (counts[type] ?? 0) + 1;
  return counts;
}

const roundShares = (shares) => Object.fromEntries(Object.entries(shares ?? {}).map(([biome, share]) => [biome, Math.round(share)]));

async function lookUpMap({ size, seed }) {
  if (!rustMapsKey) return {};
  const response = await fetch(`${rustMapsApi}/maps/${size}/${seed}`, { headers: { "X-API-Key": rustMapsKey }, signal: AbortSignal.timeout(15000) }).catch(() => null);
  if (!response?.ok) {
    console.log(`RustMaps answered ${response?.status ?? "nothing"} for ${size}_${seed}.`);
    return {};
  }
  const { data } = await response.json();
  return { image: data.imageIconUrl ?? data.imageUrl ?? data.thumbnailUrl, land: data.landPercentageOfMap, biomes: roundShares(data.biomePercentages), monuments: countMonuments(data.monuments) };
}

async function readSaved() {
  try {
    return JSON.parse(await readFile(file, "utf8")).poll;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function readPoll(message, saved) {
  const endsAt = readEnd(message) ?? saved?.endsAt ?? null;
  const final = Boolean(endsAt) && Date.now() >= Date.parse(endsAt);
  const choices = [];
  for (const choice of readChoices(message)) {
    const known = saved?.choices.find((candidate) => candidate.url === choice.url);
    const { emoji, ...details } = choice;
    const reaction = message.reactions?.find((candidate) => candidate.emoji.name === emoji || (candidate.emoji.id && emoji.includes(candidate.emoji.id)));
    const isComplete = known?.image && typeof known.monuments === "object";
    choices.push({ ...known, ...details, ...(isComplete ? {} : await lookUpMap(choice)), votes: reaction ? await countPeople(message.id, reaction) : 0 });
  }
  return { id: message.id, question: readQuestion(message), endsAt, final, choices };
}

const totalVotes = (poll) => poll.choices.reduce((total, choice) => total + choice.votes, 0);

async function latestPoll(saved) {
  const messages = await discord(`/channels/${channelId}/messages?limit=50`);
  if (!messages) throw Error("The poll channel can't be found.");
  const newest = messages.find(isMapPoll);
  if (newest && (!saved || BigInt(newest.id) > BigInt(saved.id))) return readPoll(newest);
  if (!saved || saved.final) return saved;
  const message = await discord(`/channels/${channelId}/messages/${saved.id}`);
  const ended = Boolean(saved.endsAt) && Date.now() >= Date.parse(saved.endsAt);
  if (!message) return ended ? { ...saved, final: true } : null;
  const poll = isMapPoll(message) ? await readPoll(message, saved) : saved;
  return (ended || poll.final) && totalVotes(poll) < totalVotes(saved) ? { ...saved, final: true } : poll;
}

const poll = await latestPoll(await readSaved());
if (poll && !poll.link) {
  const { guild_id: guildId } = await discord("/channels/" + channelId);
  poll.link = `https://discord.com/channels/${guildId}/${channelId}/${poll.id}`;
}
await writeFile(file, JSON.stringify({ poll }, null, 2) + "\n");
console.log(poll ? `Saved a poll with ${poll.choices.length} maps and ${totalVotes(poll)} votes${poll.final ? ", now closed" : ""}.` : "No map poll found.");
