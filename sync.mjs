import { mkdir, readFile, rm, writeFile, access } from "node:fs/promises";

const api = process.env.DISCORD_API ?? "https://discord.com/api/v10";
const { DISCORD_BOT_TOKEN: token, DISCORD_CHANNEL_ID: channelId } = process.env;
const folder = process.argv[2];
const maxPosts = 20;
const firstDay = "2026-12-01";
const maxImageBytes = 10 * 1024 * 1024;
const postTypes = [0, 19];
const viewChannel = 1n << 10n;
const imageTypes = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };

if (!token || !channelId || !folder) throw Error("Set DISCORD_BOT_TOKEN and DISCORD_CHANNEL_ID, and pass an output folder.");

async function discord(path, retries = 3) {
  const response = await fetch(api + path, {
    headers: { Authorization: "Bot " + token, "User-Agent": "DiscordBot (https://github.com, 1.0)" },
    signal: AbortSignal.timeout(15000),
  });
  if (response.status === 429 && retries) {
    const { retry_after: seconds } = await response.json();
    await new Promise((resolve) => setTimeout(resolve, Math.min(seconds, 30) * 1000));
    return discord(path, retries - 1);
  }
  if (!response.ok) throw Error(`Discord answered ${response.status} for ${path.split("?")[0]}`);
  return response.json();
}

const channel = await discord("/channels/" + channelId);
const [messages, roles, channels] = await Promise.all([
  discord(`/channels/${channelId}/messages?limit=50`),
  discord(`/guilds/${channel.guild_id}/roles`),
  discord(`/guilds/${channel.guild_id}/channels`),
]);

const roleNames = new Map(roles.map((role) => [role.id, role.name]));
const everyoneCanSee = BigInt(roles.find((role) => role.id === channel.guild_id)?.permissions ?? 0) & viewChannel;
const isPublic = (other) => {
  const everyone = other.permission_overwrites?.find((overwrite) => overwrite.id === channel.guild_id);
  if (BigInt(everyone?.allow ?? 0) & viewChannel) return true;
  return Boolean(everyoneCanSee) && !(BigInt(everyone?.deny ?? 0) & viewChannel);
};
const channelNames = new Map(channels.filter(isPublic).map((other) => [other.id, other.name]));

function cleanText(text, mentions = []) {
  const people = new Map(mentions.map((user) => [user.id, user.global_name ?? user.username]));
  return text
    .split("\n")
    .filter((line) => !line.trim() || line.replace(/@everyone|@here|<@&\d+>|\|\||[\s,|*_#-]/g, ""))
    .join("\n")
    .replace(/@(everyone|here)\b/g, "")
    .replace(/[ \t]*<@&\d+>[ \t]*[!.]?[ \t]*$/gm, "")
    .replace(/<@&(\d+)>/g, (_, id) => (roleNames.has(id) ? "@" + roleNames.get(id) : ""))
    .replace(/<@!?(\d+)>/g, (_, id) => "@" + (people.get(id) ?? "member"))
    .replace(/<#(\d+)>/g, (_, id) => (channelNames.has(id) ? "#" + channelNames.get(id) : "our Discord"))
    .replace(/<\/([^:>]+):\d+>/g, "/$1")
    .replace(/<a?:\w+:\d+>/g, "")
    .replace(/<id:[\w-]+(?::\d+)?>/g, "our Discord")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/^[ \t]+(?![-*\d])|[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const embedText = (embed) =>
  embed.type === "rich"
    ? [embed.title && "**" + embed.title + "**", embed.description, ...(embed.fields ?? []).map((field) => `**${field.name}**\n${field.value}`)].filter(Boolean).join("\n")
    : "";

async function saveImage(attachment) {
  const extension = imageTypes[attachment.content_type?.split(";")[0]];
  if (!extension || attachment.size > maxImageBytes || attachment.filename.startsWith("SPOILER_")) return null;
  const file = `images/${attachment.id}.${extension}`;
  const saved = await access(folder + "/" + file).then(() => true, () => false);
  if (!saved) {
    const response = await fetch(attachment.url, { signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw Error("Picture unavailable: " + response.status);
    await writeFile(folder + "/" + file, Buffer.from(await response.arrayBuffer()));
  }
  return file;
}

async function toPost(message) {
  const parts = [message, ...(message.message_snapshots ?? []).map((snapshot) => snapshot.message)];
  const text = parts.flatMap((part) => [part.content, ...(part.embeds ?? []).map(embedText)].map((piece) => cleanText(piece ?? "", part.mentions))).filter(Boolean).join("\n\n");
  const attachments = parts.flatMap((part) => part.attachments ?? []);
  const images = [];
  for (const attachment of attachments) {
    const file = await saveImage(attachment);
    if (file) images.push(file);
  }
  const video = attachments.some((attachment) => attachment.content_type?.startsWith("video/"));
  return { id: message.id, date: message.timestamp, text, images, video };
}

await mkdir(folder + "/images", { recursive: true });
const announcements = messages.filter((message) => postTypes.includes(message.type) && message.timestamp >= firstDay);
const posts = [];
for (const message of announcements) {
  if (posts.length === maxPosts) break;
  const post = await toPost(message);
  if (post.text || post.images.length || post.video) posts.push(post);
}
if (announcements.length && !posts.length) throw Error("Every post came back empty. Turn on Message Content Intent on the bot's page in the Discord developer portal.");

const next = JSON.stringify({ posts }, null, 2) + "\n";
const previous = await readFile(folder + "/posts.json", "utf8").catch(() => "");
const kept = new Set(posts.flatMap((post) => post.images));
for (const file of previous ? JSON.parse(previous).posts.flatMap((post) => post.images) : []) {
  if (!kept.has(file)) await rm(folder + "/" + file, { force: true });
}
await writeFile(folder + "/posts.json", next);
console.log(next === previous ? "Nothing new." : `Saved ${posts.length} posts.`);
