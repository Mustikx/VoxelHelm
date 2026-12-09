import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);

const HOST_PATTERN = /^[A-Za-z0-9.-]{1,253}$/;
const USER_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

export function validateSshTarget({ host, port = 22, username, keyPath = '' }) {
  if (!HOST_PATTERN.test(String(host || ''))) throw Error('Invalid SSH host');
  const p = Number(port);
  if (!Number.isInteger(p) || p < 1 || p > 65535) throw Error('Invalid SSH port');
  if (!USER_PATTERN.test(String(username || ''))) throw Error('Invalid SSH username');
  if (keyPath && (!path.isAbsolute(keyPath) || /[\r\n\0]/.test(keyPath))) {
    throw Error('SSH private key path must be an absolute path');
  }
  return { host, port: p, username, keyPath };
}

export async function runSshCommand({ host, port = 22, username, keyPath = '', command, timeoutMs = 15_000 }) {
  const target = validateSshTarget({ host, port, username, keyPath });
  if (typeof command !== 'string' || !command.trim() || command.length > 2048 || /[\0]/.test(command)) {
    throw Error('Invalid SSH command');
  }

  if (target.keyPath) {
    const st = await fs.lstat(target.keyPath);
    if (st.isSymbolicLink() || !st.isFile()) throw Error('SSH key must be a regular file');
  }

  const args = [
    '-o', 'BatchMode=yes',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'ConnectTimeout=8',
    '-p', String(target.port),
  ];
  if (target.keyPath) args.push('-i', target.keyPath);
  args.push(`${target.username}@${target.host}`, command);

  const { stdout, stderr } = await execute('ssh', args, {
    timeout: Math.min(60_000, Math.max(1000, Number(timeoutMs) || 15_000)),
    maxBuffer: 2 * 1024 * 1024,
    windowsHide: true,
  });

  return { stdout, stderr };
}
