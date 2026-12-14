import os from 'node:os';
import path from 'node:path';

/**
 * Resolves the persistent VoxelHelm state/data directory from CLI flags or environment.
 * Supports `--data-dir <path>`, `--data-dir=<path>`, and `VOXELHELM_DATA_DIR`.
 */
export function resolveStateRoot({
  argv = process.argv.slice(2),
  env = process.env,
  fallbackDir = path.join(os.homedir(), '.voxelhelm'),
} = {}) {
  let raw = '';
  for (let i = 0; i < argv.length; i++) {
    const arg = String(argv[i] || '');
    if (arg === '--data-dir') {
      raw = String(argv[i + 1] || '');
      break;
    }
    if (arg.startsWith('--data-dir=')) {
      raw = arg.slice('--data-dir='.length);
      break;
    }
  }
  if (!raw && typeof env?.VOXELHELM_DATA_DIR === 'string') {
    raw = env.VOXELHELM_DATA_DIR.trim();
  }
  if (!raw) return path.resolve(fallbackDir);
  if (/[\0\r\n]/.test(raw)) {
    throw Object.assign(Error('Invalid VoxelHelm data directory path'), { code: 'INVALID_ARGUMENT' });
  }
  return path.resolve(raw);
}

/**
 * Parses loopback-safe desktop/headless server options from CLI args and environment.
 * The primary control listener is always bound strictly to 127.0.0.1 by default.
 */
export function parseDesktopRuntimeArgs({ argv = process.argv.slice(2), env = process.env } = {}) {
  const headless = argv.includes('--headless');
  const openBrowser = !headless && argv.includes('--open');
  const printToken = argv.includes('--print-token');
  const noTokenLog = headless ? !printToken : argv.includes('--no-token-log');

  let portRaw = typeof env?.VOXELHELM_PORT === 'string' ? env.VOXELHELM_PORT.trim() : '';
  let hostRaw = '';
  for (let i = 0; i < argv.length; i++) {
    const arg = String(argv[i] || '');
    if (arg === '--port' && argv[i + 1] !== undefined) {
      portRaw = String(argv[i + 1]).trim();
    } else if (arg.startsWith('--port=')) {
      portRaw = arg.slice('--port='.length).trim();
    } else if (arg === '--host' && argv[i + 1] !== undefined) {
      hostRaw = String(argv[i + 1]).trim();
    } else if (arg.startsWith('--host=')) {
      hostRaw = arg.slice('--host='.length).trim();
    }
  }

  let port = 0;
  if (portRaw !== '') {
    if (!/^\d{1,5}$/.test(portRaw)) {
      throw Object.assign(Error('Invalid port number'), { code: 'INVALID_ARGUMENT' });
    }
    port = Number(portRaw);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw Object.assign(Error('Port must be between 0 and 65535'), { code: 'INVALID_ARGUMENT' });
    }
  }

  if (hostRaw && !['127.0.0.1', 'localhost'].includes(hostRaw.toLowerCase())) {
    throw Object.assign(
      Error('Primary panel listener only accepts loopback (127.0.0.1); use authenticated HTTPS Remote Dashboard for LAN access'),
      { code: 'FORBIDDEN' }
    );
  }

  return {
    headless,
    openBrowser,
    noTokenLog,
    port,
    host: '127.0.0.1',
  };
}
