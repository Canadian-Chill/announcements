import { readFile, writeFile } from "node:fs/promises";

const api = process.env.GAMESENTRY_API ?? "https://api.gamesentry.gg/v1/public/servers/01a1844b-a02d-7254-adce-ba5a58f5dea5";
const file = process.argv[2];
const groups = ["combat", "pve", "events", "raids", "resources", "farming", "ranching", "fishing", "looting", "building", "gambling", "misc"];
const pageSize = 100;
const clockSlackSeconds = 15 * 60;
const sameWipeMs = 6 * 60 * 60 * 1000;

if (!file) throw Error("Pass the file to save the totals in.");

async function gameSentry(path) {
  const response = await fetch(api + path, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw Error(`GameSentry answered ${response.status} for ${path}`);
  return response.json();
}

async function readBoard(group) {
  const entries = [];
  for (let page = 1; ; page++) {
    const data = await gameSentry(`/leaderboard?scope=wipe&group=${group}&page=${page}&pageSize=${pageSize}`);
    if (data.scope !== "wipe" || data.group !== group) throw Error("Unexpected leaderboard for " + group);
    entries.push(...data.entries);
    if (!data.entries.length || entries.length >= data.totalCount) return { columns: data.columns, entries };
  }
}

const valuesOf = ({ columns, entries }, key) => {
  const index = columns.findIndex((column) => column.key === key);
  if (index === -1) throw Error("GameSentry no longer lists " + key);
  return entries.map((entry) => entry.values[index] ?? 0);
};
const sum = (values) => values.reduce((total, value) => total + value, 0);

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

const overall = await readBoard("overall");
const playtimes = valuesOf(overall, "playtime");
const wipeAge = (Date.now() - Date.parse(wipe.at)) / 1000;
if (Math.max(0, ...playtimes) > wipeAge + clockSlackSeconds) {
  console.log("The leaderboard still shows the last wipe. Trying again next time.");
  process.exit();
}

// Each board leaves some players out (combat skips anyone without a kill), so keep the fullest count of each stat.
const players = new Set();
const latest = { playtime: sum(playtimes) };
const keepHighest = (totals, key, value) => (totals[key] = Math.max(totals[key] ?? 0, value));
for (const group of ["overall", ...groups]) {
  const board = group === "overall" ? overall : await readBoard(group);
  for (const entry of board.entries) players.add(entry.steamId);
  for (const { key, format } of board.columns) {
    if (key === "rating") continue;
    if (format === "number") keepHighest(latest, key, sum(valuesOf(board, key)));
    if (format === "distance") keepHighest(latest, key, Math.max(0, ...valuesOf(board, key)));
  }
}

// Totals only grow during a wipe, so a lower number means GameSentry has already reset for the next one.
const totals = { ...current?.totals };
for (const [key, value] of Object.entries(latest)) keepHighest(totals, key, value);

const entry = {
  startedAt: current?.startedAt ?? wipe.at,
  kind: wipe.kind,
  mapName: wipe.mapName,
  mapSize: wipe.mapSize,
  players: Math.max(current?.players ?? 0, players.size),
  totals,
};
const wipes = [entry, ...saved.wipes.filter((candidate) => candidate !== current)];
await writeFile(file, JSON.stringify({ wipes }, null, 2) + "\n");
console.log(`Saved ${Object.keys(totals).length} totals from ${entry.players} players for the wipe of ${wipe.at.slice(0, 10)}.`);
