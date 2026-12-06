import { promises as fs } from 'node:fs';
import path from 'node:path';
import { readPropertyFile, findSimpleProperty } from './properties.js';

export async function readServerConfig(dir) {
  let port = 25565;
  let host = '0.0.0.0';
  let levelName = 'world';
  try {
    const { contents } = await readPropertyFile(path.join(dir, 'server.properties'));
    const text = contents.toString('utf8');
    const portProp = findSimpleProperty(text, 'server-port');
    if (portProp && /^\d+$/.test(portProp.value.trim())) {
      const parsedPort = Number(portProp.value.trim());
      if (parsedPort >= 1 && parsedPort <= 65535) port = parsedPort;
    }
    const ipProp = findSimpleProperty(text, 'server-ip');
    if (ipProp && ipProp.value.trim()) {
      host = ipProp.value.trim();
    }
    const levelProp = findSimpleProperty(text, 'level-name');
    const rawLevel = levelProp?.value?.trim();
    if (rawLevel && !/[\\/\0]/.test(rawLevel) && rawLevel !== '.' && rawLevel !== '..') {
      levelName = rawLevel;
    }
  } catch {}
  return { port, host, levelName };
}

export async function checkAdvisorySessionLock(dir, levelName) {
  const lockPath = path.join(dir, levelName, 'session.lock');
  let st;
  try {
    st = await fs.lstat(lockPath);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    return {
      code: 'live-server-warning',
      lockPath,
      activeLock: false,
      message: 'World session.lock could not be inspected; external Minecraft processes cannot be universally detected.',
    };
  }
  if (st.isSymbolicLink() || !st.isFile()) return null;
  let active = false;
  try {
    const fh = await fs.open(lockPath, 'r');
    try {
      await fh.read(Buffer.alloc(1), 0, 1, 0);
    } finally {
      await fh.close();
    }
  } catch (err) {
    if (err.code === 'EBUSY' || err.code === 'EACCES') active = true;
  }
  return {
    code: 'live-server-warning',
    lockPath,
    activeLock: active,
    message: active
      ? 'World session.lock is actively locked by another process; external processes cannot be universally detected.'
      : 'World session.lock is present (may belong to a running external server or a previous crash); external processes cannot be universally detected.',
  };
}
