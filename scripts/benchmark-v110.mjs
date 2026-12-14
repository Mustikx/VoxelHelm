import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { diagnoseFile } from '../src/doctor.js';
import { listInstalledContent } from '../src/content-manager.js';
import { backup } from '../src/backup.js';
import { openServerRegistry } from '../src/server-registry.js';

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-bench-v110-'));
try {
  // 1. Daemon startup + Idle RAM / CPU + Panel HTTP latency (/api status & /metrics)
  const dataDir = path.join(tmp, 'data');
  const tStart = performance.now();
  const proc = spawn(process.execPath, [path.resolve('src/desktop.js'), '--headless', `--data-dir=${dataDir}`, '--print-token'], {
    cwd: process.cwd(),
    env: { ...process.env, HOME: tmp, USERPROFILE: tmp },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const url = await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(Error('Startup timeout: ' + out)), 10_000);
    proc.stdout.on('data', (c) => {
      out += c.toString('utf8');
      const m = /(http:\/\/127\.0\.0\.1:\d+\/#[a-f0-9]+)/.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
  });
  const startupMs = performance.now() - tStart;
  const base = url.split('/#')[0];
  const token = url.split('#')[1];

  const apiTimes = [];
  let daemonRssBytes = 0;
  let idleCpuPercent = 0;
  for (let i = 0; i < 60; i++) {
    const t0 = performance.now();
    const res = await fetch(`${base}/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base, 'x-vh-token': token },
      body: JSON.stringify({ action: 'status', data: {} }),
    });
    const body = await res.json();
    apiTimes.push(performance.now() - t0);
    daemonRssBytes = body.result.appMemory;
    idleCpuPercent = body.result.usage?.cpu ?? 0;
  }
  const metricsT0 = performance.now();
  await (await fetch(`${base}/metrics`)).text();
  const metricsLatencyMs = performance.now() - metricsT0;

  proc.kill('SIGTERM');
  await new Promise((r) => proc.once('exit', r));

  // 2. Large log analysis (~20 MiB)
  const bigLog = path.join(tmp, 'large-latest.log');
  const line = '[12:00:00 INFO]: [Server] Chunk tick completed cleanly without errors in overworld\n';
  const chunk = Buffer.from(line.repeat(4096), 'utf8');
  const fh = await fs.open(bigLog, 'w');
  let logBytes = 0;
  while (logBytes < 20 * 1024 * 1024) {
    await fh.write(chunk);
    logBytes += chunk.length;
  }
  await fh.writeFile('[12:05:00 ERROR]: java.lang.OutOfMemoryError: Java heap space\n');
  await fh.close();
  const logT0 = performance.now();
  const diag = await diagnoseFile(bigLog);
  const logMs = performance.now() - logT0;

  // 3. Large mods directory scan (500 mods)
  const srvDir = path.join(tmp, 'srv-500-mods');
  const modsDir = path.join(srvDir, 'mods');
  await fs.mkdir(modsDir, { recursive: true });
  await fs.writeFile(path.join(srvDir, 'server.jar'), 'stub');
  await fs.writeFile(path.join(srvDir, 'server.properties'), 'level-name=world\n');
  for (let i = 0; i < 500; i++) {
    await fs.writeFile(path.join(modsDir, `mod-${String(i).padStart(4, '0')}.jar`), 'stub-jar-bytes');
  }
  const modsT0 = performance.now();
  const scanned = await listInstalledContent(srvDir);
  const modsMs = performance.now() - modsT0;

  // 4. Backup throughput (200 files, ~10 MiB)
  const bakSrc = path.join(tmp, 'bak-src');
  const bakDst = path.join(tmp, 'bak-dst');
  await fs.mkdir(path.join(bakSrc, 'world', 'region'), { recursive: true });
  const regionBuf = Buffer.alloc(64 * 1024, 0x55);
  for (let i = 0; i < 160; i++) {
    await fs.writeFile(path.join(bakSrc, 'world', 'region', `r.${i}.0.mca`), regionBuf);
  }
  await fs.writeFile(path.join(bakSrc, 'server.properties'), 'motd=Bench\n');
  const bakT0 = performance.now();
  await backup(bakSrc, bakDst);
  const backupMs = performance.now() - bakT0;

  // 5. Multi-server registry (50 servers load + select)
  const multiDir = path.join(tmp, 'multi-reg');
  const reg1 = await openServerRegistry(multiDir);
  const multiT0 = performance.now();
  for (let i = 0; i < 50; i++) {
    const s = path.join(tmp, `multi-srv-${i}`);
    await fs.mkdir(s, { recursive: true });
    await reg1.upsertServer({ path: s, name: `Server ${i}`, group: i % 2 === 0 ? 'prod' : 'stage' });
  }
  await reg1.flush();
  const multiMs = performance.now() - multiT0;

  apiTimes.sort((a, b) => a - b);
  const p50 = apiTimes[Math.floor(apiTimes.length * 0.5)];
  const p95 = apiTimes[Math.floor(apiTimes.length * 0.95)];

  console.log(
    JSON.stringify(
      {
        startupMs: Number(startupMs.toFixed(1)),
        daemonRssMiB: Number((daemonRssBytes / (1024 * 1024)).toFixed(2)),
        idleCpuPercent,
        apiStatusP50Ms: Number(p50.toFixed(2)),
        apiStatusP95Ms: Number(p95.toFixed(2)),
        metricsEndpointMs: Number(metricsLatencyMs.toFixed(2)),
        largeLogBytes: logBytes,
        largeLogMs: Number(logMs.toFixed(1)),
        largeLogFindings: diag.length,
        scan500ModsMs: Number(modsMs.toFixed(1)),
        scannedModsCount: scanned.items.length,
        backup160Files10MiBMss: Number(backupMs.toFixed(1)),
        multiServer50Ms: Number(multiMs.toFixed(1)),
      },
      null,
      2
    )
  );
} finally {
  await fs.rm(tmp, { recursive: true, force: true });
}
