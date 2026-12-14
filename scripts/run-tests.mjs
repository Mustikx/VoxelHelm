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

const rawConcurrency = Number(process.env.VOXELHELM_TEST_CONCURRENCY);
if (process.env.CI === 'true' && mode === 'deterministic') {
  // Run deterministic files with bounded 2-worker execution logging each file name cleanly so CI never hangs silently.
  const { spawn } = await import('node:child_process');
  const limit = Number.isInteger(rawConcurrency) && rawConcurrency >= 1 && rawConcurrency <= 8 ? rawConcurrency : 2;
  let idx = 0;
  let failed = 0;
  const runOne = (file) => new Promise((resolve) => {
    console.log(`[CI START] ${file}`);
    const t0 = Date.now();
    const child = spawn(process.execPath, ['--test', file], {
      cwd: path.resolve(import.meta.dirname, '..'),
      stdio: 'inherit',
    });
    const timer = setTimeout(() => {
      console.error(`[CI TIMEOUT] ${file} exceeded 180s; terminating`);
      child.kill('SIGKILL');
    }, 180_000);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      const dt = ((Date.now() - t0) / 1000).toFixed(1);
      if (code === 0) {
        console.log(`[CI PASS] ${file} (${dt}s)`);
      } else {
        console.error(`[CI FAIL] ${file} (${dt}s, code=${code}, signal=${signal})`);
        failed++;
      }
      resolve();
    });
  });
  await Promise.all(
    Array.from({ length: Math.min(limit, files.length) }, async () => {
      while (idx < files.length) {
        const nextFile = files[idx++];
        await runOne(nextFile);
      }
    })
  );
  process.exit(failed > 0 ? 1 : 0);
}

const nodeArgs = ['--test'];
if (Number.isInteger(rawConcurrency) && rawConcurrency >= 1 && rawConcurrency <= 16) {
  nodeArgs.push(`--test-concurrency=${rawConcurrency}`);
}

const result = spawnSync(process.execPath, [...nodeArgs, ...files], {
  cwd: path.resolve(import.meta.dirname, '..'),
  stdio: 'inherit',
});
process.exit(result.status ?? 1);
