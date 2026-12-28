import { readFile, writeFile } from "node:fs/promises";

const api = process.env.GAMESENTRY_API ?? "https://api.gamesentry.gg/v1/public/servers/01a1844b-a02d-7254-adce-ba5a58f5dea5";
const file = process.argv[2];
const groups = ["overall", "building", "resources", "farming", "ranching", "fishing", "looting", "pve", "events", "combat"];
const clockSlackSeconds = 15 * 60;
const sameWipeMs = 6 * 60 * 60 * 1000;

if (!file) throw Error("Pass the file to save the champions in.");

async function gameSentry(path) {
  const response = await fetch(api + path, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw Error(`GameSentry answered ${response.status} for ${path}`);
  return response.json();
}

async function leaderOf(group) {
  const data = await gameSentry(`/leaderboard?scope=wipe&group=${group}&page=1&pageSize=1`);
  if (data.scope !== "wipe" || data.group !== group) throw Error("Unexpected leaderboard for " + group);
  const column = data.columns.findIndex((candidate) => candidate.key === data.board);
  const [entry] = data.entries;
  const value = entry?.values[column];
  if (!value) return null;
  return { group, stat: data.board, format: data.columns[column].format, value, steamId: entry.steamId, name: entry.playerName, avatar: entry.avatarUrl };
}

function better(saved, latest) {
  if (!saved || !latest) return latest ?? saved;
  return latest.value >= saved.value ? latest : saved;
}

async function readSaved() {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return { wipes: [] };
    throw error;
  }
}

const saved = await readSaved();
const [wipe] = (await gameSentry("/wipe-history?limit=1")).data;
const sinceSaved = saved.wipes.length ? Date.parse(wipe.at) - Date.parse(saved.wipes[0].startedAt) : Infinity;
const current = Math.abs(sinceSaved) < sameWipeMs ? saved.wipes[0] : undefined;
if (!current && sinceSaved < 0) throw Error("GameSentry's latest wipe is older than the one already saved.");

const overall = await leaderOf("overall");
const wipeAge = (Date.now() - Date.parse(wipe.at)) / 1000;
if (overall && overall.value > wipeAge + clockSlackSeconds) {
  console.log("The leaderboard still shows the last wipe. Trying again next time.");
  process.exit();
}

const champions = [];
for (const group of groups) {
  const latest = group === "overall" ? overall : await leaderOf(group);
  const champion = better(current?.champions.find((candidate) => candidate.group === group), latest);
  if (champion) champions.push(champion);
}

const entry = { startedAt: current?.startedAt ?? wipe.at, kind: wipe.kind, mapSize: wipe.mapSize, champions };
const wipes = [entry, ...saved.wipes.filter((candidate) => candidate !== current)];
await writeFile(file, JSON.stringify({ wipes }, null, 2) + "\n");
console.log(`Saved ${champions.length} champions for the wipe of ${wipe.at.slice(0, 10)}.`);
