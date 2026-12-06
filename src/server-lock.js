import { promises as fs, readFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export async function acquireServerLock(dir, stateRoot) {
  const realDir = await fs.realpath(dir);
  const lockDir = path.join(stateRoot, 'locks');
  await fs.mkdir(lockDir, { recursive: true, mode: 0o700 });
  const lockPath = path.join(lockDir, createHash('sha256').update(realDir).digest('hex') + '.lock');
  const lockPayload = { pid: process.pid, startedAt: new Date().toISOString() };
  const serialized = JSON.stringify(lockPayload);

  const tryAcquire = async () => {
    await fs.writeFile(lockPath, serialized, { flag: 'wx', mode: 0o600, flush: true });
  };

  try {
    await tryAcquire();
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    // Fail closed if recovery itself was interrupted; never race another reclaimer.
    const recoveryPath = lockPath + '.recovery';
    let recovery;
    try {
      recovery = await fs.open(recoveryPath, 'wx', 0o600);
    } catch (recoveryErr) {
      if (recoveryErr.code === 'EEXIST') throw Error('Server folder is already locked by another VoxelHelm process');
      throw recoveryErr;
    }
    try {
      let existing;
      try {
        existing = JSON.parse(await fs.readFile(lockPath, 'utf8'));
      } catch {
        existing = null;
      }
      const pid = existing?.pid;
      if (!Number.isInteger(pid) || pid <= 0) {
        throw Error('Server folder is already locked by another VoxelHelm process');
      }
      let alive = true;
      try {
        process.kill(pid, 0);
      } catch (killErr) {
        if (killErr.code === 'ESRCH') alive = false;
      }
      if (alive) {
        throw Error('Server folder is already locked by another VoxelHelm process');
      }
      try {
        const verifyParsed = JSON.parse(await fs.readFile(lockPath, 'utf8'));
        if (verifyParsed?.pid !== existing.pid || verifyParsed?.startedAt !== existing.startedAt) {
          throw Error('Server folder is already locked by another VoxelHelm process');
        }
        await fs.unlink(lockPath);
      } catch (unlinkErr) {
        if (unlinkErr.message === 'Server folder is already locked by another VoxelHelm process') throw unlinkErr;
        if (unlinkErr.code !== 'ENOENT') {
          throw Error('Server folder is already locked by another VoxelHelm process');
        }
      }
      try {
        await tryAcquire();
      } catch (retryErr) {
        if (retryErr.code === 'EEXIST') {
          throw Error('Server folder is already locked by another VoxelHelm process');
        }
        throw retryErr;
      }
    } finally {
      await recovery.close();
      await fs.unlink(recoveryPath).catch(() => {});
    }
  }

  let released = false;
  let releasePromise = null;
  const release = () => {
    if (releasePromise) return releasePromise;
    releasePromise = (async () => {
      if (released) return;
      released = true;
      try {
        const current = JSON.parse(await fs.readFile(lockPath, 'utf8'));
        if (current?.pid === lockPayload.pid && current?.startedAt === lockPayload.startedAt) {
          await fs.unlink(lockPath);
        }
      } catch {}
    })();
    return releasePromise;
  };
  const releaseSync = () => {
    if (released) return;
    released = true;
    try {
      const current = JSON.parse(readFileSync(lockPath, 'utf8'));
      if (current?.pid === lockPayload.pid && current?.startedAt === lockPayload.startedAt) {
        unlinkSync(lockPath);
      }
    } catch {}
  };

  const handle = { lockPath, pid: lockPayload.pid, startedAt: lockPayload.startedAt, release, releaseSync };
  return handle;
}
