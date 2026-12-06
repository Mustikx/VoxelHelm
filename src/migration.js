import { promises as fs } from 'node:fs';
import path from 'node:path';

async function copyMissingJsonFiles(srcDir, dstDir) {
  const srcStat = await fs.lstat(srcDir).catch(() => null);
  if (!srcStat || srcStat.isSymbolicLink() || !srcStat.isDirectory()) return 0;
  const entries = await fs.readdir(srcDir, { withFileTypes: true }).catch(() => []);

  let copied = 0;
  await fs.mkdir(dstDir, { recursive: true, mode: 0o700 });
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.name.endsWith('.json')) continue;
    const srcFile = path.join(srcDir, entry.name);
    const dstFile = path.join(dstDir, entry.name);
    const st = await fs.lstat(srcFile).catch(() => null);
    if (!st || !st.isFile() || st.isSymbolicLink()) continue;
    try {
      await fs.copyFile(srcFile, dstFile, fs.constants.COPYFILE_EXCL);
      copied += 1;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  return copied;
}

/**
 * Safely migrates persisted schedules and transaction records from legacy
 * ~/.mineserver-toolkit into ~/.voxelhelm without overwriting newer state
 * or following symlinks. Leaves the legacy directory untouched.
 */
export async function migrateLegacyData(legacyRoot, targetRoot) {
  const marker = path.join(targetRoot, '.migrated');
  try {
    await fs.lstat(marker);
    return { migrated: false, reason: 'already-migrated' };
  } catch (error) {
    if (error.code !== 'ENOENT') return { migrated: false, reason: error.message };
  }

  let legacyStat;
  try {
    legacyStat = await fs.lstat(legacyRoot);
  } catch (error) {
    if (error.code === 'ENOENT') return { migrated: false, reason: 'no-legacy-data' };
    return { migrated: false, reason: error.message };
  }

  if (!legacyStat.isDirectory() || legacyStat.isSymbolicLink()) {
    return { migrated: false, reason: 'unsafe-legacy-root' };
  }

  await fs.mkdir(targetRoot, { recursive: true, mode: 0o700 });
  let filesCopied = 0;

  filesCopied += await copyMissingJsonFiles(
    path.join(legacyRoot, 'schedules'),
    path.join(targetRoot, 'schedules')
  );

  const legacyTxRoot = path.join(legacyRoot, 'transactions');
  const txStat = await fs.lstat(legacyTxRoot).catch(() => null);
  const txGroups =
    txStat && !txStat.isSymbolicLink() && txStat.isDirectory()
      ? await fs.readdir(legacyTxRoot, { withFileTypes: true }).catch(() => [])
      : [];
  for (const group of txGroups) {
    if (group.isSymbolicLink() || !group.isDirectory()) continue;
    if (!/^[0-9a-f]{64}$/.test(group.name)) continue;
    filesCopied += await copyMissingJsonFiles(
      path.join(legacyTxRoot, group.name),
      path.join(targetRoot, 'transactions', group.name)
    );
  }

  try {
    await fs.writeFile(
      marker,
      JSON.stringify({ from: 'mineserver-toolkit', at: Date.now(), filesCopied }),
      { flag: 'wx', mode: 0o600, flush: true }
    );
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }

  return { migrated: true, filesCopied };
}
