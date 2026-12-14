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

  const serverLockedError = () => Object.assign(Error('Server folder is already locked by another VoxelHelm process'), { code: 'SERVER_LOCKED' });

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
      if (recoveryErr.code === 'EEXIST') throw serverLockedError();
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
        throw serverLockedError();
      }
      let alive = true;
      try {
        process.kill(pid, 0);
      } catch (killErr) {
        if (killErr.code === 'ESRCH') alive = false;
      }
      if (alive) {
        throw serverLockedError();
      }
      try {
        const verifyParsed = JSON.parse(await fs.readFile(lockPath, 'utf8'));
        if (verifyParsed?.pid !== existing.pid || verifyParsed?.startedAt !== existing.startedAt) {
          throw serverLockedError();
        }
        await fs.unlink(lockPath);
      } catch (unlinkErr) {
        if (unlinkErr.code === 'SERVER_LOCKED') throw unlinkErr;
        if (unlinkErr.code !== 'ENOENT') {
          throw serverLockedError();
        }
      }
      try {
        await tryAcquire();
      } catch (retryErr) {
        if (retryErr.code === 'EEXIST') {
          throw serverLockedError();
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
