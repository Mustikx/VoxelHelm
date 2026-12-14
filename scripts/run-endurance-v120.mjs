import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { spawn } from 'node:child_process';

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return Number(sorted[idx].toFixed(2));
}

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-stress-10k-'));
  const dataDir = path.join(root, 'state');
  const srv = path.join(root, 'srv');
  await fs.mkdir(srv, { recursive: true });
  await fs.writeFile(path.join(srv, 'server.jar'), 'PK\x03\x04');

  const child = spawn(process.execPath, ['src/desktop.js', '--headless', '--data-dir', dataDir, '--port', '0'], {
    cwd: process.cwd(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    const { baseUrl, token } = await new Promise((resolve, reject) => {
      let out = '';
      let done = false;
      const onData = async (buf) => {
        out += String(buf);
        if (/VoxelHelm headless:\s*http:\/\/127\.0\.0\.1:\d+\//.test(out) && !done) {
          done = true;
          const url = (await fs.readFile(path.join(dataDir, 'headless-url.txt'), 'utf8')).trim();
          const idx = url.indexOf('#');
          resolve({ baseUrl: url.slice(0, idx - 1), token: url.slice(idx + 1) });
        }
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', (d) => { out += String(d); });
      child.once('exit', (code) => {
        if (!done) reject(Error(`Headless daemon exited early (${code}): ${out}`));
      });
    });

    const headers = { 'Content-Type': 'application/json', 'x-vh-token': token, Origin: baseUrl };
    await fetch(`${baseUrl}/api`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'select', data: { path: srv } }),
    });

    const stStart = await fetch(`${baseUrl}/api`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'status', data: {} }),
    }).then((r) => r.json());
    const startRssMiB = Number((stStart.result.appMemory / (1024 * 1024)).toFixed(2));

    const TOTAL = 10_000;
    const BATCH = 25;
    const latencies = [];
    let failures = 0;
    const t0 = performance.now();

    for (let i = 0; i < TOTAL; i += BATCH) {
      const promises = [];
      for (let j = 0; j < BATCH; j++) {
        const reqIdx = i + j;
        const mod = reqIdx % 3;
        const reqStart = performance.now();
        const p =
          mod === 0
            ? fetch(`${baseUrl}/healthz`)
            : mod === 1
            ? fetch(`${baseUrl}/metrics`, { headers: { 'x-vh-token': token } })
            : fetch(`${baseUrl}/api`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ action: 'notifications-list', data: {} }),
              });
        promises.push(
          p
            .then((r) => {
              latencies.push(performance.now() - reqStart);
              if (r.status !== 200) failures++;
            })
            .catch(() => {
              failures++;
            })
        );
      }
      await Promise.all(promises);
    }

    const totalMs = Math.round(performance.now() - t0);
    const stEnd = await fetch(`${baseUrl}/api`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'status', data: {} }),
    }).then((r) => r.json());
    const endRssMiB = Number((stEnd.result.appMemory / (1024 * 1024)).toFixed(2));

    latencies.sort((a, b) => a - b);
    console.log(
      JSON.stringify(
        {
          totalRequests: TOTAL,
          failures,
          totalElapsedMs: totalMs,
          rps: Math.round((TOTAL / totalMs) * 1000),
          p50Ms: percentile(latencies, 0.5),
          p95Ms: percentile(latencies, 0.95),
          p99Ms: percentile(latencies, 0.99),
          startRssMiB,
          endRssMiB,
          rssDeltaMiB: Number((endRssMiB - startRssMiB).toFixed(2)),
          freeDiskBytes: fs.statfs ? (await fs.statfs(root)).bavail * (await fs.statfs(root)).bsize : null,
          freeMemMiB: Math.round(os.freemem() / (1024 * 1024)),
        },
        null,
        2
      )
    );
  } finally {
    const exited = new Promise((r) => child.once('exit', r));
    child.kill();
    await exited;
    await fs.rm(root, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
