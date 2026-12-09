import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

const SAFE_SCRIPT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const VALID_TRIGGERS = new Set(['manual', 'onStart', 'onStop', 'onCrash', 'interval']);

export function createAutomationWorkspace(stateRoot) {
  const scriptsDir = stateRoot ? path.join(stateRoot, 'scripts') : null;

  async function listScripts() {
    if (!scriptsDir) return [];
    let entries;
    try {
      entries = await fs.readdir(scriptsDir, { withFileTypes: true });
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
    const items = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      try {
        const parsed = JSON.parse(await fs.readFile(path.join(scriptsDir, entry.name), 'utf8'));
        if (parsed?.id && parsed?.name) items.push(parsed);
      } catch {}
    }
    return items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  async function saveScript(input) {
    if (!scriptsDir) throw Error('stateRoot is required');
    const id = input?.id ? String(input.id) : randomUUID();
    if (!SAFE_SCRIPT_ID.test(id)) throw Error('Invalid script ID');
    const trigger = VALID_TRIGGERS.has(input?.trigger) ? input.trigger : 'manual';
    const commands = Array.isArray(input?.commands)
      ? input.commands.map((c) => String(c).replace(/[\r\n\0]/g, '').trim()).filter(Boolean).slice(0, 50)
      : String(input?.body || '')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith('#'))
          .slice(0, 50);

    const record = {
      id,
      name: String(input?.name || 'Untitled Script').slice(0, 80),
      description: String(input?.description || '').slice(0, 240),
      trigger,
      intervalMinutes: trigger === 'interval' ? Math.max(1, Math.min(1440, Number(input?.intervalMinutes) || 60)) : null,
      enabled: Boolean(input?.enabled ?? true),
      commands,
      updatedAt: Date.now(),
    };

    await fs.mkdir(scriptsDir, { recursive: true });
    await fs.writeFile(path.join(scriptsDir, `${id}.json`), JSON.stringify(record, null, 2), 'utf8');
    return record;
  }

  async function deleteScript(id, { confirmed = false } = {}) {
    if (confirmed !== true) throw Error('Explicit confirmation is required to delete a script');
    if (!SAFE_SCRIPT_ID.test(String(id || ''))) throw Error('Invalid script ID');
    if (!scriptsDir) throw Error('stateRoot is required');
    await fs.rm(path.join(scriptsDir, `${id}.json`), { force: false });
    return { deleted: id };
  }

  async function runScript(id, sendCommandFn) {
    if (!SAFE_SCRIPT_ID.test(String(id || ''))) throw Error('Invalid script ID');
    if (!scriptsDir) throw Error('stateRoot is required');
    const record = JSON.parse(await fs.readFile(path.join(scriptsDir, `${id}.json`), 'utf8'));
    if (typeof sendCommandFn !== 'function') throw Error('No command runner available');
    const executed = [];
    for (const cmd of record.commands || []) {
      await sendCommandFn(cmd);
      executed.push(cmd);
    }
    return { id, name: record.name, executed };
  }

  return { listScripts, saveScript, deleteScript, runScript };
}
