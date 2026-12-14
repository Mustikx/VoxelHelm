import { promises as fs } from 'node:fs';
import path from 'node:path';
import { parseNbt } from './nbt-reader.js';

const SAFE_WORLD_NAME = /^[A-Za-z0-9._ -]{1,64}$/;
const SAFE_MCA_NAME = /^r\.-?\d+\.-?\d+\.mca$/;

function assertSafeWorldFolder(worldFolder) {
  const s = String(worldFolder || '');
  if (!SAFE_WORLD_NAME.test(s) || s === '.' || s === '..') {
    throw Error('Invalid world folder name');
  }
  return s;
}

async function dirSizeBytes(dir) {
  let total = 0;
  const stack = [dir];
  let count = 0;
  while (stack.length > 0 && count < 2000) {
    const cur = stack.pop();
    const entries = await fs.readdir(cur, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      count++;
      if (e.isSymbolicLink()) continue;
      const full = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.isFile()) {
        const st = await fs.lstat(full).catch(() => null);
        if (st) total += st.size;
      }
    }
  }
  return total;
}

export async function listWorlds(serverDir) {
  const entries = await fs.readdir(serverDir, { withFileTypes: true });
  const worlds = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const levelDatPath = path.join(serverDir, entry.name, 'level.dat');
    const hasLevelDat = await fs.lstat(levelDatPath).then((s) => s.isFile()).catch(() => false);
    if (!hasLevelDat) continue;

    let meta = null;
    try {
      const parsed = parseNbt(await fs.readFile(levelDatPath));
      const data = parsed?.value?.Data || parsed?.value || {};
      meta = {
        levelName: data.LevelName || entry.name,
        seed: data.WorldGenSettings?.seed ?? data.RandomSeed ?? null,
        gameType: typeof data.GameType === 'number' ? data.GameType : null,
        difficulty: typeof data.Difficulty === 'number' ? data.Difficulty : null,
        hardcore: Boolean(data.hardcore),
        allowCommands: Boolean(data.allowCommands),
        spawn: [data.SpawnX ?? 0, data.SpawnY ?? 64, data.SpawnZ ?? 0],
        time: data.Time ?? null,
        dayTime: data.DayTime ?? null,
        versionName: data.Version?.Name || null,
      };
    } catch (err) {
      meta = { parseError: err.message };
    }

    const sizeBytes = await dirSizeBytes(path.join(serverDir, entry.name));
    worlds.push({
      folder: entry.name,
      sizeBytes,
      meta,
    });
  }
  return worlds;
}

export async function inspectWorldRegions(serverDir, worldFolder, dimension = 'overworld') {
  assertSafeWorldFolder(worldFolder);
  const dimSubdir =
    dimension === 'nether' ? path.join('DIM-1', 'region') : dimension === 'end' ? path.join('DIM1', 'region') : 'region';
  const regionDir = path.join(serverDir, worldFolder, dimSubdir);

  let entries;
  try {
    entries = await fs.readdir(regionDir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return { worldFolder, dimension, regions: [], totalChunks: 0 };
    throw err;
  }

  const regions = [];
  let totalChunks = 0;

  for (const entry of entries) {
    if (!entry.isFile() || !SAFE_MCA_NAME.test(entry.name)) continue;
    const fullPath = path.join(regionDir, entry.name);
    const st = await fs.lstat(fullPath).catch(() => null);
    if (!st || st.size < 8192) {
      regions.push({ file: entry.name, sizeBytes: st?.size || 0, populatedChunks: 0 });
      continue;
    }

    const fh = await fs.open(fullPath, 'r');
    let populatedChunks = 0;
    try {
      const header = Buffer.alloc(4096);
      await fh.read(header, 0, 4096, 0);
      for (let i = 0; i < 1024; i++) {
        const sectorOffset = (header[i * 4] << 16) | (header[i * 4 + 1] << 8) | header[i * 4 + 2];
        const sectorCount = header[i * 4 + 3];
        if (sectorOffset > 0 && sectorCount > 0) populatedChunks++;
      }
    } finally {
      await fh.close();
    }

    totalChunks += populatedChunks;
    const m = /^r\.(-?\d+)\.(-?\d+)\.mca$/.exec(entry.name);
    regions.push({
      file: entry.name,
      regionX: m ? Number(m[1]) : 0,
      regionZ: m ? Number(m[2]) : 0,
      sizeBytes: st.size,
      populatedChunks,
    });
  }

  return { worldFolder, dimension, regions, totalChunks };
}

export async function deleteWorldRegion(serverDir, worldFolder, dimension, regionFile, { confirmed = false, serverRunning = false } = {}) {
  if (serverRunning) throw Error('Stop the server before modifying world region files');
  if (confirmed !== true) throw Error('Explicit confirmation is required to delete a region file');
  assertSafeWorldFolder(worldFolder);
  if (!SAFE_MCA_NAME.test(String(regionFile || ''))) throw Error('Invalid region filename');

  const dimSubdir =
    dimension === 'nether' ? path.join('DIM-1', 'region') : dimension === 'end' ? path.join('DIM1', 'region') : 'region';
  const target = path.join(serverDir, worldFolder, dimSubdir, regionFile);
  const st = await fs.lstat(target);
  if (st.isSymbolicLink() || !st.isFile()) throw Error('Expected a regular region file');
  await fs.rm(target);
  return { deleted: regionFile };
}
