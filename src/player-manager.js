import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { readPropertyFile, findSimpleProperty } from './core.js';
import { parseNbt } from './nbt-reader.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME_PATTERN = /^[A-Za-z0-9_]{1,16}$/;

async function readJsonArray(filePath) {
  try {
    const st = await fs.lstat(filePath);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 10 * 1024 * 1024) return [];
    const data = JSON.parse(await fs.readFile(filePath, 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

async function getLevelName(serverDir) {
  try {
    const { contents } = await readPropertyFile(path.join(serverDir, 'server.properties'));
    const prop = findSimpleProperty(contents.toString('utf8'), 'level-name');
    if (prop?.value?.trim()) return prop.value.trim();
  } catch {}
  return 'world';
}

export async function listPlayers(serverDir) {
  const [usercache, whitelist, ops, banned] = await Promise.all([
    readJsonArray(path.join(serverDir, 'usercache.json')),
    readJsonArray(path.join(serverDir, 'whitelist.json')),
    readJsonArray(path.join(serverDir, 'ops.json')),
    readJsonArray(path.join(serverDir, 'banned-players.json')),
  ]);

  const NULL_UUID = '00000000-0000-0000-0000-000000000000';
  const byUuid = new Map();
  const upsert = (entry, role) => {
    const rawUuid = String(entry?.uuid || '').toLowerCase();
    const uuid = rawUuid && rawUuid !== NULL_UUID ? rawUuid : '';
    const name = String(entry?.name || '');
    if (!uuid && !name) return;
    const key = uuid || `name:${name.toLowerCase()}`;
    const current = byUuid.get(key) || {
      uuid: uuid || null,
      name: name || uuid,
      whitelisted: false,
      op: false,
      opLevel: 0,
      banned: false,
      banReason: null,
      expiresOn: null,
    };
    if (name && !current.name) current.name = name;
    if (uuid && !current.uuid) current.uuid = uuid;
    if (role === 'cache') current.expiresOn = entry.expiresOn || current.expiresOn;
    if (role === 'whitelist') current.whitelisted = true;
    if (role === 'op') {
      current.op = true;
      current.opLevel = Number(entry.level) || 4;
    }
    if (role === 'banned') {
      current.banned = true;
      current.banReason = entry.reason || null;
    }
    byUuid.set(key, current);
  };

  for (const e of usercache) upsert(e, 'cache');
  for (const e of whitelist) upsert(e, 'whitelist');
  for (const e of ops) upsert(e, 'op');
  for (const e of banned) upsert(e, 'banned');

  const levelName = await getLevelName(serverDir);
  const playerDataDir = path.join(serverDir, levelName, 'playerdata');
  try {
    const files = await fs.readdir(playerDataDir);
    for (const file of files) {
      if (!file.endsWith('.dat')) continue;
      const uuid = file.slice(0, -4).toLowerCase();
      if (UUID_PATTERN.test(uuid) && !byUuid.has(uuid)) {
        upsert({ uuid, name: uuid.slice(0, 8) }, 'data');
      }
    }
  } catch {}

  return {
    levelName,
    players: [...byUuid.values()].sort((a, b) => a.name.localeCompare(b.name)),
  };
}

export async function inspectPlayerProfile(serverDir, uuid) {
  if (!UUID_PATTERN.test(String(uuid || ''))) throw Error('Invalid player UUID');
  const normUuid = uuid.toLowerCase();
  const levelName = await getLevelName(serverDir);

  let stats = null;
  try {
    const statsPath = path.join(serverDir, levelName, 'stats', `${normUuid}.json`);
    const raw = JSON.parse(await fs.readFile(statsPath, 'utf8'));
    const custom = raw?.stats?.['minecraft:custom'] || {};
    const mined = raw?.stats?.['minecraft:mined'] || {};
    const killed = raw?.stats?.['minecraft:killed'] || {};
    stats = {
      playTimeTicks: Number(custom['minecraft:play_time'] ?? custom['minecraft:play_one_minute'] ?? 0),
      deaths: Number(custom['minecraft:deaths'] ?? 0),
      mobKills: Number(custom['minecraft:mob_kills'] ?? 0),
      playerKills: Number(custom['minecraft:player_kills'] ?? 0),
      blocksMined: Object.values(mined).reduce((sum, n) => sum + (Number(n) || 0), 0),
      entitiesKilled: Object.values(killed).reduce((sum, n) => sum + (Number(n) || 0), 0),
    };
  } catch {}

  let advancementsCompleted = 0;
  try {
    const advPath = path.join(serverDir, levelName, 'advancements', `${normUuid}.json`);
    const adv = JSON.parse(await fs.readFile(advPath, 'utf8'));
    for (const [key, val] of Object.entries(adv || {})) {
      if (key !== 'DataVersion' && val?.done === true) advancementsCompleted++;
    }
  } catch {}

  let nbtProfile = null;
  try {
    const datPath = path.join(serverDir, levelName, 'playerdata', `${normUuid}.dat`);
    const buf = await fs.readFile(datPath);
    const parsed = parseNbt(buf).value || {};
    const mapItems = (arr) =>
      (Array.isArray(arr) ? arr : []).map((item) => ({
        slot: Number(item.Slot ?? 0),
        id: String(item.id || 'minecraft:air'),
        count: Number(item.Count ?? item.count ?? 1),
      }));

    nbtProfile = {
      health: typeof parsed.Health === 'number' ? parsed.Health : null,
      foodLevel: typeof parsed.foodLevel === 'number' ? parsed.foodLevel : null,
      xpLevel: typeof parsed.XpLevel === 'number' ? parsed.XpLevel : null,
      xpTotal: typeof parsed.XpTotal === 'number' ? parsed.XpTotal : null,
      gameMode: typeof parsed.playerGameType === 'number' ? parsed.playerGameType : null,
      dimension: parsed.Dimension || null,
      position: Array.isArray(parsed.Pos) ? parsed.Pos.map((n) => Math.round(Number(n) * 100) / 100) : null,
      inventory: mapItems(parsed.Inventory),
      enderItems: mapItems(parsed.EnderItems),
    };
  } catch {}

  return {
    uuid: normUuid,
    levelName,
    stats,
    advancementsCompleted,
    nbtProfile,
  };
}

export async function mutatePlayerList(serverDir, listType, action, { uuid, name, level = 4, reason = 'Banned by operator' } = {}) {
  if (!NAME_PATTERN.test(String(name || ''))) throw Error('Invalid Minecraft player name');
  if (uuid && !UUID_PATTERN.test(String(uuid))) throw Error('Invalid player UUID');

  const fileMap = {
    whitelist: 'whitelist.json',
    ops: 'ops.json',
    banned: 'banned-players.json',
  };
  const filename = fileMap[listType];
  if (!filename) throw Error('Unsupported player list');

  const filePath = path.join(serverDir, filename);
  const list = await readJsonArray(filePath);
  const lowerName = name.toLowerCase();

  let updated;
  if (action === 'remove') {
    updated = list.filter((e) => String(e.name || '').toLowerCase() !== lowerName);
  } else if (action === 'add') {
    const filtered = list.filter((e) => String(e.name || '').toLowerCase() !== lowerName);
    if (listType === 'whitelist') {
      filtered.push({ uuid: uuid || '00000000-0000-0000-0000-000000000000', name });
    } else if (listType === 'ops') {
      filtered.push({ uuid: uuid || '00000000-0000-0000-0000-000000000000', name, level: Number(level) || 4, bypassesPlayerLimit: false });
    } else {
      filtered.push({
        uuid: uuid || '00000000-0000-0000-0000-000000000000',
        name,
        created: new Date().toISOString(),
        source: 'VoxelHelm',
        expires: 'forever',
        reason: String(reason || 'Banned by operator').slice(0, 200),
      });
    }
    updated = filtered;
  } else {
    throw Error('Unsupported action');
  }

  const existing = await fs.lstat(filePath).catch((e) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
  if (existing && (existing.isSymbolicLink() || !existing.isFile())) {
    throw Error(`Refused to overwrite non-regular player list file: ${filename}`);
  }
  const tmp = path.join(serverDir, `.${filename}.${randomUUID()}.tmp`);
  try {
    await fs.writeFile(tmp, JSON.stringify(updated, null, 2), { encoding: 'utf8', flush: true });
    await fs.rename(tmp, filePath);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
  return { listType, action, name, count: updated.length };
}
