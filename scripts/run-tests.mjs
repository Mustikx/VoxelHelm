import { readdirSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const LIVE_TESTS = new Set([
  'lab-live-modrinth.test.js',
  'live-audit.test.js',
  'v2-live-integration.test.js',
]);

const mode = process.argv.includes('--live') ? 'live' : 'deterministic';
const testDir = path.resolve(import.meta.dirname, '..', 'test');
const files = readdirSync(testDir)
  .filter((name) => name.endsWith('.test.js'))
  .filter((name) => (mode === 'live' ? LIVE_TESTS.has(name) : !LIVE_TESTS.has(name)))
  .sort()
  .map((name) => path.join('test', name));

const result = spawnSync(process.execPath, ['--test', ...files], {
  cwd: path.resolve(import.meta.dirname, '..'),
  stdio: 'inherit',
});
process.exit(result.status ?? 1);
