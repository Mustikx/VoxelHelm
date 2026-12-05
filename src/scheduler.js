import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { backup } from './core.js';

const minute = 60_000;

function inside(root, target) {
  const relative = path.relative(root, target);
  return !relative || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

function validInterval(minutes) {
  return Number.isInteger(minutes) && minutes >= 1 && minutes <= 43_200;
}

export function createBackupSchedule(settingsDir, clock = Date.now) {
  let source, file, plan;

  async function persist(next) {
    await fs.mkdir(settingsDir, { recursive: true, mode: 0o700 });
    const temp = file + '.' + randomUUID();
    try {
      await fs.writeFile(temp, JSON.stringify(next), { flag: 'wx', mode: 0o600 });
      await fs.rename(temp, file);
    } catch (error) {
      await fs.rm(temp, { force: true });
      throw error;
    }
  }

  return {
    async select(folder) {
      source = await fs.realpath(folder);
      file = path.join(settingsDir, createHash('sha256').update(source).digest('hex') + '.json');
      plan = null;
      try {
        const saved = JSON.parse(await fs.readFile(file, 'utf8'));
        if (saved === null) return;
        if (
          !validInterval(saved.minutes) ||
          typeof saved.destination !== 'string' ||
          !path.isAbsolute(saved.destination) ||
          !Number.isSafeInteger(saved.nextAt)
        ) {
          throw Error('Invalid backup schedule');
        }
        plan = saved;
      } catch (error) {
        if (error.code !== 'ENOENT') plan = { active: false, error: error.message };
      }
    },
    async configure({ destination, minutes, managedOnly }) {
      if (!source) throw Error('Select a server folder first');
      if (managedOnly !== true) throw Error('Confirm that only VoxelHelm starts this server');
      if (!validInterval(minutes)) throw Error('Interval must be a whole number from 1 to 43200 minutes');
      if (typeof destination !== 'string' || !path.isAbsolute(destination)) throw Error('Choose an absolute backup folder');
      const destStat = await fs.lstat(destination);
      if (destStat.isSymbolicLink() || !destStat.isDirectory()) {
        throw Error('Choose an existing backup folder outside the server directory');
      }
      destination = await fs.realpath(destination);
      if (!(await fs.stat(destination)).isDirectory() || inside(source, destination)) {
        throw Error('Choose an existing backup folder outside the server directory');
      }
      const next = { active: true, minutes, destination, nextAt: clock() + minutes * minute };
      await persist(next);
      plan = next;
      return plan;
    },
    async disable() {
      if (!source) throw Error('Select a server folder first');
      await persist(null);
      plan = null;
    },
    status() { return plan; },
    due() { return plan?.active && clock() >= plan.nextAt; },
    async run() {
      const next = { ...plan };
      let stage = null;
      try {
        const root = await fs.realpath(next.destination);
        if (path.relative(next.destination, root) || inside(source, root)) throw Error('Backup folder has moved');
        const stamp = new Date(clock()).toISOString().replace(/[:.]/g, '-');
        stage = await fs.mkdtemp(path.join(root, '.vh-incomplete-'));
        const copied = await backup(source, path.join(stage, 'snapshot'));
        const completed = path.join(root, 'vh-' + stamp + '-' + randomUUID());
        await fs.rename(copied, completed);
        next.lastBackup = completed;
        next.lastSuccessAt = clock();
        delete next.error;
      } catch (error) {
        next.error = error.message;
      } finally {
        if (stage) await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
      }
      next.nextAt = clock() + next.minutes * minute;
      plan = next;
      await persist(next);
    },
  };
}
