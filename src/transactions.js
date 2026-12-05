import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { readPropertyFile, replacePropertyFile } from './core.js';

const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digestPattern = /^[0-9a-f]{64}$/;
const digest = value => createHash('sha256').update(value).digest('hex');

export function propertyTransactions(root, server) {
  const directory = path.join(root, digest(server));
  const file = path.join(server, 'server.properties');

  async function get(id) {
    if (typeof id !== 'string' || !idPattern.test(id)) throw Error('Invalid change ID');
    const entry = JSON.parse(await fs.readFile(path.join(directory, id + '.json'), 'utf8'));
    if (entry.id !== id || typeof entry.backup !== 'string' || path.basename(entry.backup) !== entry.backup ||
        (!entry.backup.startsWith('server.properties.vh-backup-') && !entry.backup.startsWith('server.properties.mst-backup-')) ||
        !digestPattern.test(entry.before) || !digestPattern.test(entry.after)) throw Error('Invalid change record');
    return entry;
  }

  function record(key, reverses) {
    return async ({ backup, original, replacement }) => {
      const before = digest(original);
      const after = digest(replacement);
      if (before === after) return;
      const id = randomUUID();
      const entry = { id, key, reverses, at: Date.now(), backup: path.basename(backup), before, after };
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      const temp = path.join(directory, id + '.tmp');
      try {
        await fs.writeFile(temp, JSON.stringify(entry), { flag: 'wx', mode: 0o600, flush: true });
        await fs.rename(temp, path.join(directory, id + '.json'));
      } catch (error) {
        await fs.rm(temp, { force: true });
        throw error;
      }
    };
  }

  return {
    record,
    async history() {
      let names;
      try { names = await fs.readdir(directory); }
      catch (error) { if (error.code === 'ENOENT') return []; throw error; }
      const settled = await Promise.allSettled(
        names.filter(name => name.endsWith('.json')).map(name => get(name.slice(0, -5)))
      );
      const entries = settled.filter(r => r.status === 'fulfilled').map(r => r.value);
      const current = await readPropertyFile(file).then(({ contents }) => digest(contents)).catch(() => null);
      return entries.sort((a, b) => b.at - a.at).map(({ id, key, reverses, at, after }) => ({
        id, key, reverses, at, canUndo: current === after,
      }));
    },
    async undo(id) {
      const entry = await get(id);
      const { contents } = await readPropertyFile(file);
      if (digest(contents) !== entry.after) throw Error('Properties have changed since this edit; rollback cancelled');
      const { contents: original } = await readPropertyFile(path.join(server, entry.backup));
      if (digest(original) !== entry.before) throw Error('Property backup verification failed; rollback cancelled');
      return replacePropertyFile(file, contents, original, record(entry.key, id));
    },
  };
}
