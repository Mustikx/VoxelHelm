import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { promises as fs, lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFile } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { getProcessUsage } from './metrics.js';
import { assessServerHealth, computeWeightedHealthScore } from './health.js';
import { createDesktopHealth } from './desktop-health.js';
import { createDesktopPluginService } from './desktop-plugin.js';
import { createDesktopLab } from './desktop-lab.js';
import { createDesktopDocker } from './desktop-docker.js';
import { openDesktopMachines } from './desktop-machines.js';
import { readHardwareMemory, recommendJvmMemory } from './jvm-memory.js';
import { openDurableBenchmark } from './durable-benchmark.js';
import { createSparkSampler } from './spark.js';
import { createBackupSchedule } from './scheduler.js';
import { createDesktopBackupJobs } from './desktop-backup-jobs.js';
import { createDesktopSecurityJobs } from './desktop-security-jobs.js';
import { openDesktopAutomation } from './desktop-automation.js';
import { openCredentialStore } from './credential-store.js';
import { authorizeDesktopAction, desktopServerId, restrictDesktopResult } from './desktop-access.js';
import { acquireServerLock } from './server-lock.js';
import { readServerConfig, checkAdvisorySessionLock } from './world-lock.js';
import { propertyTransactions } from './transactions.js';
import { tuningChange, repairDistances } from './tuning.js';
import { remoteOperation } from './remote.js';
import { aiAdvice, listOllamaModels } from './ai.js';
import { compatibleVersions, versionByHash } from './modrinth.js';
import { resolveJavaStrict, verifyJavaExecutable } from './environment.js';
import { getServerJavaPreference, getServerResourceLimits } from './java-manager.js';
import { diagnoseFile, redact } from './doctor.js';
import {
  PROPERTY_SCHEMA,
  backup,
  verifyBackup,
  restore,
  listBackups,
  searchModrinth,
  updateProperty,
  readPropertyFile,
  findSimpleProperty,
  validatePropertyValue,
} from './core.js';
import { inspectServer } from './inspect.js';
import { migrateLegacyData } from './migration.js';
import { createExperienceRouter } from './experience-api.js';
import { withServerOperationLock } from './operation-lock.js';
import { resolveStateRoot, parseDesktopRuntimeArgs } from './state-root.js';
import { openServerRegistry } from './server-registry.js';

const runtimeOpts = parseDesktopRuntimeArgs();
const appVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const here = path.dirname(fileURLToPath(import.meta.url));
const token = randomBytes(24).toString('hex');
const tokenBuffer = Buffer.from(token, 'utf8');
let bootstrapCode = null;
let bootstrapExpiresAt = 0;

const authFailures = new Map();
const MAX_AUTH_BUCKETS = 1024;
const AUTH_WINDOW_MS = 60_000;
const AUTH_MAX_FAILURES = 10;

function checkAuthRateLimit(bucketKey) {
  const now = Date.now();
  const entry = authFailures.get(bucketKey);
  if (!entry) return false;
  if (now - entry.windowStart > AUTH_WINDOW_MS) {
    authFailures.delete(bucketKey);
    return false;
  }
  return entry.count >= AUTH_MAX_FAILURES;
}

function recordAuthFailure(bucketKey) {
  const now = Date.now();
  const existing = authFailures.get(bucketKey);
  if (existing && now - existing.windowStart <= AUTH_WINDOW_MS) {
    existing.count += 1;
    return;
  }
  if (authFailures.size >= MAX_AUTH_BUCKETS) {
    const oldest = authFailures.keys().next().value;
    if (oldest !== undefined) authFailures.delete(oldest);
  }
  authFailures.set(bucketKey, { count: 1, windowStart: now });
}

const stopTimeoutEnv = Number(process.env.VOXELHELM_STOP_TIMEOUT_MS);
const DEFAULT_STOP_TIMEOUT_MS =
  Number.isInteger(stopTimeoutEnv) && stopTimeoutEnv >= 50 && stopTimeoutEnv <= 60_000
    ? stopTimeoutEnv
    : 60_000;

let selected = null;
let child = null;
let lines = [];
let started = null;
let stopping = false;
let serverState = 'stopped'; // 'stopped' | 'starting' | 'running' | 'stopping' | 'crashed'
let lastExitCode = null;
let lastFailureCode = null;
let lastStartedJar = null;
let activeLock = null;
let stopTimeoutTimer = null;
let prev = os.cpus().map((c) => c.times);
let dialogHandler = null;
let remoteServer = null;
let activeRemoteConfig = {
  optedIn: false,
  allowLan: false,
  useTls: false,
  port: 0,
  host: '127.0.0.1',
  sessionRecord: null,
};

export function registerDialogHandler(fn) {
  dialogHandler = typeof fn === 'function' ? fn : null;
}

function serializePropertySchema() {
  return {
    booleanKeys: [...PROPERTY_SCHEMA.booleanKeys],
    enumValues: PROPERTY_SCHEMA.enumValues,
    intRanges: PROPERTY_SCHEMA.intRanges,
  };
}

function clearStopTimer() {
  if (stopTimeoutTimer) {
    clearTimeout(stopTimeoutTimer);
    stopTimeoutTimer = null;
  }
}

function startStopTimeout(proc, prevState) {
  clearStopTimer();
  stopTimeoutTimer = setTimeout(() => {
    stopTimeoutTimer = null;
    if (child === proc && stopping) {
      stopping = false;
      serverState = prevState === 'starting' ? 'starting' : 'running';
      append('Server did not stop within 60 seconds; stop timed out\n');
    }
  }, DEFAULT_STOP_TIMEOUT_MS);
  stopTimeoutTimer.unref();
}

function isEulaRejectedFileSync(dir) {
  try {
    const eulaPath = path.join(dir, 'eula.txt');
    const st = lstatSync(eulaPath);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 65536) return false;
    const text = readFileSync(eulaPath, 'utf8');
    const prop = findSimpleProperty(text, 'eula');
    return prop ? prop.value.trim().toLowerCase() === 'false' : false;
  } catch {
    return false;
  }
}

async function probePortAvailable(port, host) {
  await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.once('error', (err) => {
      probe.close(() => reject(err));
    });
    probe.listen({ port, host: host || '0.0.0.0', exclusive: true }, () => {
      probe.close((closeErr) => (closeErr ? reject(closeErr) : resolve()));
    });
  });
}

async function acquireDesktopLock(dir) {
  const lock = await acquireServerLock(dir, stateRoot);
  activeLock = lock;
  return lock;
}

function safeTokenEqual(candidate) {
  if (typeof candidate !== 'string' || !candidate) return false;
  const buf = Buffer.from(candidate, 'utf8');
  if (buf.length !== tokenBuffer.length) return false;
  return timingSafeEqual(buf, tokenBuffer);
}

function parseSessionCookie(cookieHeader) {
  if (typeof cookieHeader !== 'string' || !cookieHeader) return '';
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const name = part.slice(0, idx).trim();
    if (name === 'vh_session') return part.slice(idx + 1).trim();
  }
  return '';
}

function systemUsage() {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  cpus.forEach((c, i) => {
    const a = c.times;
    const b = prev[i] || a;
    idle += a.idle - b.idle;
    total += Object.keys(a).reduce((s, k) => s + a[k] - b[k], 0);
  });
  prev = cpus.map((c) => c.times);
  return {
    cpu: total ? Math.round(100 * (1 - idle / total)) : 0,
    ram: Math.round(100 * (1 - os.freemem() / os.totalmem())),
  };
}

const spark = createSparkSampler();
let pendingHealthUsage = null, lastHealthUsage = null;
const desktopHealth = createDesktopHealth({ onTransition: event => {
  if (event.current.status === 'degraded') return automationReady.then(({ service }) => service?.healthChanged(event.serverId, event.current.status));
}, sample: async (id, signal) => {
  const processAtStart = child;
  let processUsage = null;
  if (processAtStart?.pid) {
    if (!pendingHealthUsage) {
      const measurement = getProcessUsage(processAtStart.pid);
      pendingHealthUsage = measurement;
      void measurement.finally(() => { if (pendingHealthUsage === measurement) pendingHealthUsage = null; });
    }
    let timer, onAbort;
    const deadline = new Promise(resolve => {
      timer = setTimeout(() => resolve(null), 5000);
      timer.unref();
      onAbort = () => resolve(null);
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
    });
    try { processUsage = await Promise.race([pendingHealthUsage, deadline]); }
    finally { clearTimeout(timer); signal.removeEventListener('abort', onAbort); }
    if (child !== processAtStart || processUsage?.pid !== processAtStart.pid) processUsage = null;
    if (processUsage) lastHealthUsage = { serverId: id, process: processAtStart, processCpuPercent: processUsage.cpu, processRssBytes: Math.floor(processUsage.memory), processMeasuredAt: Date.now() };
  }
  if (desktopServerId(selected) !== id) throw Error('Server selection changed');
  const state = child ? serverState : serverState === 'crashed' ? 'crashed' : 'stopped';
  return { state, started, processUsage, tickMetrics: child ? spark.read() : null };
} });
const legacyRoot = path.join(os.homedir(), '.mineserver-toolkit');
const stateRoot = resolveStateRoot();
const defaultStateRoot = path.resolve(path.join(os.homedir(), '.voxelhelm'));
const migrationReady =
  stateRoot === defaultStateRoot
    ? migrateLegacyData(legacyRoot, stateRoot).catch(() => ({ migrated: false }))
    : fs.mkdir(stateRoot, { recursive: true, mode: 0o700 }).then(() => ({ migrated: false })).catch(() => ({ migrated: false }));
let autoRestartTimer = null;
let metricsHistory = [];
let lastDoctorSummary = null;
const notifications = [];
const MAX_METRICS_HISTORY = 120;
const MAX_NOTIFICATIONS = 200;

function pushNotification(level, category, message, meta = null) {
  notifications.push({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    ts: new Date().toISOString(),
    level,
    category,
    message: redact(String(message || '')).slice(0, 400),
    meta: meta && typeof meta === 'object' ? meta : null,
  });
  while (notifications.length > MAX_NOTIFICATIONS) notifications.shift();
}

function recordMetricSample(usage, processUsage, tickMetrics) {
  const sample = {
    ts: Date.now(),
    cpu: usage?.cpu ?? 0,
    ram: usage?.ram ?? 0,
    procCpu: processUsage?.cpu ?? null,
    procRss: processUsage?.memory ?? null,
    tps: tickMetrics?.tps1m ?? tickMetrics?.tps5s ?? null,
    mspt: tickMetrics?.medianMspt1m ?? tickMetrics?.msptMed10s ?? null,
  };
  metricsHistory.push(sample);
  if (metricsHistory.length > MAX_METRICS_HISTORY) metricsHistory.shift();
  return sample;
}

const registryReady = migrationReady
  .then(() => openServerRegistry(stateRoot))
  .then(async (registry) => {
    const candidate = registry.getSelected();
    if (!selected && candidate && path.isAbsolute(candidate)) {
      try {
        const st = await fs.lstat(candidate);
        if (st.isDirectory() && !st.isSymbolicLink()) {
          const real = await fs.realpath(candidate);
          selected = real;
          lastStartedJar = registry.getLastStartedJar();
          await schedule.select(real).catch(() => {});
          await desktopHealth.select(desktopServerId(real)).catch(() => {});
        }
      } catch {}
    }
    return registry;
  });
let trustedAccessStore = null;
const accessReady = migrationReady.then(() => openCredentialStore(path.join(stateRoot, 'access'))).then(store => { trustedAccessStore = store; return { store }; }, () => ({ store: null }));
const pluginService = createDesktopPluginService({ selectedServer: () => selected, resolvePrincipal: id => trustedAccessStore?.resolve(id) || null });
const dockerService = createDesktopDocker({ selectedServer: () => selected, resolvePrincipal: async id => (await accessReady).store?.resolve(id) || null });
const makeMachinesReady = () => migrationReady.then(() => openDesktopMachines({ stateDir: path.join(stateRoot, 'machines'), selectedServer: () => selected, resolvePrincipal: async id => (await accessReady).store?.resolve(id) || null })).then(service => ({ service }), () => ({ service: null }));
let machinesReady = makeMachinesReady();
const acquireDesktopMutation = () => {
  if (mutationInProgress) throw Object.assign(Error('Another server operation is in progress'), { code: 'BUSY' });
  mutationInProgress = true;
  return () => { mutationInProgress = false; };
};
const readSavedCurseForgeKey = async () => {
  try {
    const raw = JSON.parse(await fs.readFile(path.join(stateRoot, 'experience-settings.json'), 'utf8'));
    if (typeof raw?.curseforgeApiKey === 'string' && raw.curseforgeApiKey.trim()) return raw.curseforgeApiKey.trim();
  } catch {}
  return process.env.VOXELHELM_CURSEFORGE_API_KEY || '';
};
const makeLabService = () => createDesktopLab({
  stateRoot,
  selectedServer: () => selected,
  serverRunning: () => !!child || ['starting', 'running', 'stopping'].includes(serverState),
  resolvePrincipal: async id => (await accessReady).store?.resolve(id) || null,
  getCurseForgeKey: readSavedCurseForgeKey,
  acquireMutation: acquireDesktopMutation,
});
let labService = makeLabService();
const makeAutomationReady = () => migrationReady.then(() => openDesktopAutomation({
  stateDir: path.join(stateRoot, 'automation'), stateRoot,
  selectedServer: () => selected,
  resolvePrincipal: async id => (await accessReady).store?.resolve(id) || null,
  serverRunning: () => !!child || ['starting', 'running', 'stopping'].includes(serverState),
  stopManaged: ({ signal, reauthorize }) => apiImpl('stop', {}, { owner: true, reauthorize: async () => {
    if (signal.aborted) throw Object.assign(Error('Automation cancelled'), { code: 'CANCELLED' });
    await reauthorize();
    if (signal.aborted) throw Object.assign(Error('Automation cancelled'), { code: 'CANCELLED' });
    if (!child || stopping || !['starting', 'running'].includes(serverState)) throw Object.assign(Error('Managed server is not running'), { code: 'SERVER_UNAVAILABLE' });
  } }),
  acquireMutation() {
    if (mutationInProgress) throw Object.assign(Error('Another server operation is in progress'), { code: 'BUSY' });
    mutationInProgress = true;
    return () => { mutationInProgress = false; };
  },
})).then(service => ({ service }), () => ({ service: null }));
let automationReady = makeAutomationReady();
const makeBenchmarkReady = () => migrationReady.then(() => openDurableBenchmark({ stateDir: path.join(stateRoot, 'benchmarks'), readSample(serverId) {
  if (serverId !== desktopServerId(selected) || !child || serverState !== 'running') return null;
  const tick = spark.read();
  if (lastHealthUsage?.serverId === serverId && lastHealthUsage.process === child) {
    const { processCpuPercent, processRssBytes, processMeasuredAt } = lastHealthUsage;
    return { ...tick, process: { processCpuPercent, processRssBytes, processMeasuredAt } };
  }
  return tick;
}, resolvePrincipal: async id => id === 'local-owner' ? { id, grants: [{ role: 'administrator', serverId: '*' }] } : (await accessReady).store?.resolve(id) || null })).then(service => ({ service }), () => ({ service: null }));
let benchmarkReady = makeBenchmarkReady();
function localBenchmarkIdentity() {
  const serverId = createHash('sha256').update(selected).digest('hex');
  return { serverId, principal: { id: 'local-owner', grants: [{ role: 'administrator', serverId }] } };
}
const securityJobs = createDesktopSecurityJobs({ selectedServer: () => selected, resolvePrincipal: async id => (await accessReady).store?.resolve(id) || null });
const schedule = createBackupSchedule(path.join(stateRoot, 'schedules'));
const backupJobs = createDesktopBackupJobs({
  selectedServer: () => selected,
  serverRunning: () => !!child || ['starting', 'running', 'stopping'].includes(serverState),
  acquireMutation() {
    if (mutationInProgress) throw Error('Another server operation is in progress');
    mutationInProgress = true;
    return () => { mutationInProgress = false; };
  },
});

async function stopAndAwaitServerExit(timeoutMs = DEFAULT_STOP_TIMEOUT_MS) {
  if (!child) return;
  const previous = child;
  const prevState = serverState === 'starting' ? 'starting' : 'running';
  stopping = true;
  serverState = 'stopping';
  clearStopTimer();
  const exited = new Promise((resolve) => {
    if (previous.exitCode !== null || previous.signalCode !== null) resolve();
    else previous.once('exit', resolve);
  });
  try {
    if (previous.stdin?.writable) {
      await writeServerCommand(previous, 'stop');
    } else {
      previous.kill('SIGTERM');
    }
  } catch (err) {
    if (child === previous) {
      stopping = false;
      serverState = prevState;
    }
    throw err;
  }
  let timer;
  try {
    await Promise.race([
      exited,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(Error('Server did not stop within timeout; sleep cancelled')),
          timeoutMs
        );
      }),
    ]);
  } catch (err) {
    if (child === previous) {
      stopping = false;
      serverState = prevState;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
  if (previous._vhLockRelease) {
    await previous._vhLockRelease();
  }
}

function hashTokenHex(candidate) {
  return createHash('sha256').update(String(candidate), 'utf8').digest();
}

function authenticateRemoteSession(candidate) {
  const rec = activeRemoteConfig.sessionRecord;
  if (!rec || rec.revoked || Date.now() > rec.expiresAt) return null;
  if (typeof candidate !== 'string' || !candidate) return null;
  const actualHash = hashTokenHex(candidate);
  if (actualHash.length !== rec.tokenHash.length || !timingSafeEqual(actualHash, rec.tokenHash)) {
    return null;
  }
  if (rec.boundServer && rec.boundServer !== selected) {
    return null;
  }
  return structuredClone(rec.principal);
}

async function resolveRemotePrincipal(candidate, store) {
  if (typeof candidate !== 'string' || !candidate) return null;
  const fromStore = store?.authenticate(candidate) || null;
  if (fromStore) return fromStore;
  return authenticateRemoteSession(candidate);
}

function parseNamedCookie(cookieHeader, name) {
  if (typeof cookieHeader !== 'string' || !cookieHeader) return '';
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
  }
  return '';
}

async function readVerifiedTlsFile(filePath) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) {
    throw Object.assign(Error('TLS certificate and key paths must be absolute'), { code: 'INVALID_ARGUMENT' });
  }
  const st = await fs.lstat(filePath);
  if (st.isSymbolicLink() || !st.isFile() || st.size === 0 || st.size > 1024 * 1024) {
    throw Object.assign(Error('TLS file must be a bounded regular non-symlink file'), { code: 'INVALID_ARGUMENT' });
  }
  return fs.readFile(filePath, 'utf8');
}

async function handleApiOrStaticRequest(req, res, { isRemote = false } = {}) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'none'"
  );
  res.setHeader('Cache-Control', 'no-store');
  try {
    const u = new URL(req.url, isRemote && activeRemoteConfig.useTls ? 'https://127.0.0.1' : 'http://127.0.0.1');
    const hostHeader = String(req.headers.host || '');
    if (!isRemote) {
      const port = server.address().port;
      const baseHost = `127.0.0.1:${port}`;
      if (hostHeader !== baseHost) {
        res.writeHead(403);
        res.end();
        return;
      }

      if (req.method === 'GET' && u.pathname === '/healthz') {
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            ok: true,
            version: appVersion,
            platform: process.platform,
            arch: process.arch,
            pid: process.pid,
            uptimeSec: Math.floor(process.uptime()),
            headless: runtimeOpts.headless,
            selectedServer: Boolean(selected),
            serverState: child ? serverState : serverState === 'crashed' ? 'crashed' : 'stopped',
            remoteListening: Boolean(remoteServer),
          })
        );
        return;
      }

      if (req.method === 'GET' && u.pathname === '/metrics') {
        const usage = systemUsage();
        const tick = child ? spark.read() : null;
        const latest = metricsHistory[metricsHistory.length - 1] || null;
        const linesOut = [
          '# HELP voxelhelm_server_up Managed server running state (1=running/starting, 0=stopped).',
          '# TYPE voxelhelm_server_up gauge',
          `voxelhelm_server_up ${child ? 1 : 0}`,
          '# HELP voxelhelm_system_cpu_percent Host CPU utilization percentage.',
          '# TYPE voxelhelm_system_cpu_percent gauge',
          `voxelhelm_system_cpu_percent ${usage.cpu}`,
          '# HELP voxelhelm_system_ram_percent Host RAM utilization percentage.',
          '# TYPE voxelhelm_system_ram_percent gauge',
          `voxelhelm_system_ram_percent ${usage.ram}`,
          '# HELP voxelhelm_app_rss_bytes VoxelHelm daemon resident set size in bytes.',
          '# TYPE voxelhelm_app_rss_bytes gauge',
          `voxelhelm_app_rss_bytes ${process.memoryUsage().rss}`,
          '# HELP voxelhelm_metrics_history_samples Retained historical telemetry samples.',
          '# TYPE voxelhelm_metrics_history_samples gauge',
          `voxelhelm_metrics_history_samples ${metricsHistory.length}`,
        ];
        if (latest?.procRss !== null && latest?.procRss !== undefined) {
          linesOut.push('# HELP voxelhelm_process_rss_bytes Last measured Minecraft process RSS in bytes.', '# TYPE voxelhelm_process_rss_bytes gauge', `voxelhelm_process_rss_bytes ${latest.procRss}`);
        }
        if (Number.isFinite(tick?.tps1m)) {
          linesOut.push('# HELP voxelhelm_tick_tps_1m Last observed 1-minute server TPS.', '# TYPE voxelhelm_tick_tps_1m gauge', `voxelhelm_tick_tps_1m ${tick.tps1m}`);
        }
        const msptVal = tick?.medianMspt1m ?? tick?.msptMed10s;
        if (Number.isFinite(msptVal)) {
          linesOut.push('# HELP voxelhelm_tick_mspt_median Last observed median tick duration in ms.', '# TYPE voxelhelm_tick_mspt_median gauge', `voxelhelm_tick_mspt_median ${msptVal}`);
        }
        res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
        res.end(linesOut.join('\n') + '\n');
        return;
      }

      if (req.method === 'GET' && u.pathname === '/favicon.ico') {
        res.setHeader('Content-Type', 'image/png');
        res.end(await fs.readFile(path.join(here, 'assets', 'icon.png')));
        return;
      }

      if (req.method === 'GET' && u.pathname === '/' && u.searchParams.has('launch')) {
        const code = u.searchParams.get('launch') || '';
        const codeBuf = Buffer.from(code, 'utf8');
        const bootBuf = Buffer.from(bootstrapCode || '', 'utf8');
        if (bootstrapCode && Date.now() <= bootstrapExpiresAt && codeBuf.length === bootBuf.length) {
          const match = timingSafeEqual(codeBuf, bootBuf);
          if (match) {
            bootstrapCode = null;
            bootstrapExpiresAt = 0;
            res.writeHead(302, {
              'Set-Cookie': `vh_session=${token}; HttpOnly; SameSite=Strict; Path=/api`,
              Location: '/',
            });
            res.end();
            return;
          }
        }
        res.writeHead(403);
        res.end();
        return;
      }
    } else {
      if (!activeRemoteConfig.optedIn || !hostHeader || /[\r\n\s]/.test(hostHeader)) {
        res.writeHead(403);
        res.end();
        return;
      }
    }

    if (req.method === 'GET' && ['/', '/app.js', '/strings.js', '/translation.js', '/v2-views.js', '/style.css'].includes(u.pathname)) {
      const file = u.pathname === '/' ? 'index.html' : u.pathname.slice(1);
      res.setHeader(
        'Content-Type',
        file.endsWith('.html')
          ? 'text/html; charset=utf-8'
          : file.endsWith('.css')
          ? 'text/css; charset=utf-8'
          : 'text/javascript; charset=utf-8'
      );
      res.end(await fs.readFile(path.join(here, 'ui', file)));
      return;
    }

    const authHeader = typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ')
      ? req.headers.authorization.slice(7).trim()
      : '';
    const headerToken = req.headers['x-vh-token'] ?? req.headers['x-mst-token'] ?? (authHeader || undefined);
    const cookieToken = isRemote
      ? parseNamedCookie(req.headers.cookie, 'vh_remote_session')
      : parseSessionCookie(req.headers.cookie);

    let owner = false;
    let store = null;
    let principal = null;
    if (!isRemote) {
      owner = headerToken !== undefined ? safeTokenEqual(headerToken) : safeTokenEqual(cookieToken);
      if (!owner && typeof headerToken === 'string') {
        ({ store } = await accessReady);
        principal = store?.authenticate(headerToken) || null;
      }
    } else {
      ({ store } = await accessReady);
      // Remote access MUST authenticate with a real expiring/revocable token header (never cookie-only CSRF)
      const presented = typeof headerToken === 'string' ? headerToken : '';
      principal = await resolveRemotePrincipal(presented, store);
    }

    const expectedOrigins = !isRemote
      ? [`http://${hostHeader}`]
      : activeRemoteConfig.useTls
      ? [`https://${hostHeader}`]
      : [`http://${hostHeader}`];
    const originValid = isRemote
      ? (!req.headers.origin || expectedOrigins.includes(req.headers.origin))
      : req.headers.origin === expectedOrigins[0];

    if (req.method === 'POST' && u.pathname === '/api') {
      const authBucket = `${isRemote ? 'remote' : 'local'}:${req.socket?.remoteAddress || 'unknown'}`;
      if (checkAuthRateLimit(authBucket)) {
        res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '60' });
        res.end(JSON.stringify({ error: 'Too many failed authentication attempts; try again later', code: 'RATE_LIMITED' }));
        return;
      }
      if (!owner && !principal) {
        if (headerToken !== undefined) recordAuthFailure(authBucket);
        res.writeHead(403);
        res.end();
        return;
      }
      authFailures.delete(authBucket);
    }

    if (req.method !== 'POST' || u.pathname !== '/api' || (!owner && !principal) || !originValid) {
      res.writeHead(403);
      res.end();
      return;
    }

    const bodyBuf = await new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      let rejected = false;
      req.on('data', (c) => {
        if (rejected) return;
        size += c.length;
        if (size > 16384) {
          rejected = true;
          chunks.length = 0;
          reject(Object.assign(Error('Request too large'), { closeConnection: true }));
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        if (!rejected) resolve(Buffer.concat(chunks));
      });
      req.on('error', reject);
    });
    const input = JSON.parse(bodyBuf.toString());
    if (
      input === null ||
      typeof input !== 'object' ||
      Array.isArray(input) ||
      typeof input.action !== 'string' ||
      (input.data !== undefined && (input.data === null || typeof input.data !== 'object' || Array.isArray(input.data)))
    ) {
      throw new Error('Invalid request payload');
    }
    if (!owner) {
      principal = isRemote
        ? await resolveRemotePrincipal(headerToken, store)
        : (store?.authenticate(headerToken) || null);
      if (!principal) { res.writeHead(403); res.end(); return; }
    }
    let result;
    if (['access-credential-create', 'access-credential-list', 'access-credential-revoke'].includes(input.action)) {
      if (!owner) throw Object.assign(Error('Permission denied'), { code: 'FORBIDDEN' });
      const access = await accessReady;
      if (!access.store) throw Object.assign(Error('Credential store unavailable'), { code: 'ACCESS_UNAVAILABLE' });
      if (input.action === 'access-credential-create') result = await access.store.issue(input.data || {});
      else if (input.action === 'access-credential-list') result = access.store.list();
      else { await access.store.revoke(input.data?.id); result = { ok: true }; }
    } else {
      result = await api(input.action, input.data || {}, {
        owner,
        isRemote,
        principal,
        resolvePrincipal: () => (isRemote
          ? (store?.authenticate(headerToken) || authenticateRemoteSession(headerToken))
          : (store?.authenticate(headerToken) || null)),
      });
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ result }));
  } catch (e) {
    const headers = { 'Content-Type': 'application/json' };
    if (e?.closeConnection) headers.Connection = 'close';
    if (!res.headersSent) res.writeHead(400, headers);
    res.end(JSON.stringify({ error: e.message, code: e.code }), () => {
      if (e?.closeConnection && !req.destroyed) req.destroy();
    });
  }
}

async function configureRemoteListener({
  optedIn = false,
  allowLan = false,
  port = 0,
  remoteToken = '',
  ttlSeconds = 3600,
  role = 'viewer',
  tlsCert = '',
  tlsKey = '',
  tlsCertFile = '',
  tlsKeyFile = '',
} = {}) {
  if (activeRemoteConfig.sessionRecord) {
    activeRemoteConfig.sessionRecord.revoked = true;
  }
  if (remoteServer) {
    await new Promise((resolve) => remoteServer.close(() => resolve()));
    remoteServer = null;
  }
  if (!optedIn) {
    activeRemoteConfig = { optedIn: false, allowLan: false, useTls: false, port: 0, host: '127.0.0.1', sessionRecord: null };
    return { listening: false, optedIn: false, useTls: false, allowLan: false, host: '127.0.0.1', port: 0, sessionId: null, expiresAt: null, role: null, serverId: null };
  }
  const safeRole = ['viewer', 'operator', 'administrator'].includes(role) ? role : 'viewer';

  let certPem = typeof tlsCert === 'string' && tlsCert.trim() ? tlsCert : '';
  let keyPem = typeof tlsKey === 'string' && tlsKey.trim() ? tlsKey : '';
  if (!certPem && tlsCertFile) certPem = await readVerifiedTlsFile(tlsCertFile);
  if (!keyPem && tlsKeyFile) keyPem = await readVerifiedTlsFile(tlsKeyFile);
  const useTls = Boolean(certPem && keyPem);
  if ((certPem && !keyPem) || (!certPem && keyPem)) {
    throw Object.assign(Error('Both TLS certificate and private key are required'), { code: 'INVALID_ARGUMENT' });
  }
  if (allowLan && !useTls) {
    throw Object.assign(
      Error('Plaintext HTTP outside loopback is forbidden; supply verified TLS certificate and key before enabling LAN access'),
      { code: 'TLS_REQUIRED' }
    );
  }
  if (typeof remoteToken !== 'string' || remoteToken.length < 32) {
    throw Object.assign(Error('Remote dashboard requires a strong authentication token (at least 32 characters)'), { code: 'INVALID_ARGUMENT' });
  }
  const boundedTtl = Math.max(60, Math.min(86400, Math.floor(Number(ttlSeconds) || 3600)));
  const bindHost = allowLan ? '0.0.0.0' : '127.0.0.1';
  const listenPort = Number.isInteger(Number(port)) && Number(port) >= 0 && Number(port) <= 65535 ? Number(port) : 0;
  const scopedServerId = selected ? desktopServerId(selected) : '*';
  const sessionId = randomBytes(12).toString('hex');
  const sessionRecord = {
    id: sessionId,
    role: safeRole,
    serverId: scopedServerId,
    tokenHash: hashTokenHex(remoteToken),
    expiresAt: Date.now() + boundedTtl * 1000,
    revoked: false,
    boundServer: selected || null,
    principal: {
      id: `remote-session-${sessionId}`,
      grants: [{ role: safeRole, serverId: scopedServerId }],
    },
  };

  activeRemoteConfig = {
    optedIn: true,
    allowLan: Boolean(allowLan),
    useTls,
    host: bindHost,
    port: listenPort,
    sessionRecord,
  };
  remoteServer = useTls
    ? https.createServer({ cert: certPem, key: keyPem, minVersion: 'TLSv1.2' }, (req, res) => handleApiOrStaticRequest(req, res, { isRemote: true }))
    : http.createServer((req, res) => handleApiOrStaticRequest(req, res, { isRemote: true }));
  await new Promise((resolve, reject) => {
    remoteServer.once('error', reject);
    remoteServer.listen(listenPort, bindHost, resolve);
  });
  const addr = remoteServer.address();
  activeRemoteConfig.port = addr.port;
  return {
    listening: true,
    optedIn: true,
    useTls,
    allowLan: Boolean(allowLan),
    host: bindHost,
    port: addr.port,
    sessionId,
    expiresAt: sessionRecord.expiresAt,
    role: safeRole,
    serverId: scopedServerId,
  };
}
const transactions = () => propertyTransactions(path.join(stateRoot, 'transactions'), selected);
const experienceRouter = createExperienceRouter({
  stateRoot,
  getSelected: () => selected,
  getChild: () => child,
  getSessionId: () => token,
  getRegisteredServerDirs: async () => (await registryReady).list().servers.map((s) => s.path),
  acquireMutation: acquireDesktopMutation,
  sendServerCommand: (cmd) => writeServerCommand(child, cmd),
  configureRemoteListener,
  getRemoteListenerStatus: () => ({
    listening: Boolean(remoteServer),
    optedIn: activeRemoteConfig.optedIn,
    useTls: activeRemoteConfig.useTls,
    allowLan: activeRemoteConfig.allowLan,
    host: activeRemoteConfig.host,
    port: activeRemoteConfig.port,
    sessionId: activeRemoteConfig.sessionRecord && !activeRemoteConfig.sessionRecord.revoked ? activeRemoteConfig.sessionRecord.id : null,
    expiresAt: activeRemoteConfig.sessionRecord && !activeRemoteConfig.sessionRecord.revoked ? activeRemoteConfig.sessionRecord.expiresAt : null,
    role: activeRemoteConfig.sessionRecord && !activeRemoteConfig.sessionRecord.revoked ? activeRemoteConfig.sessionRecord.role : null,
    serverId: activeRemoteConfig.sessionRecord && !activeRemoteConfig.sessionRecord.revoked ? activeRemoteConfig.sessionRecord.serverId : null,
  }),
  onIdleSleepServer: async () => {
    await stopAndAwaitServerExit();
  },
  onWakeServer: async () => {
    if (!selected || child) return;
    let jar = lastStartedJar;
    if (!jar) {
      const inspected = await inspectServer(selected).catch(() => null);
      jar = inspected?.jars?.[0] || null;
    }
    if (jar) await apiImpl('start', { jar });
  },
});

let pending = '';
function append(x) {
  pending += String(x);
  const parts = pending.split(/\r?\n/);
  pending = parts.pop();
  if (pending.length > 65536) {
    parts.push(pending.slice(0, 65536));
    pending = '';
  }
  lines.push(...parts.map((line) => redact(line.slice(0, 16384))));
  if (lines.length > 1000) lines = lines.slice(-1000);
}

let sparkPending = '';
function appendServerOutput(proc, chunk, onLine) {
  if (child !== proc) return;
  append(chunk);
  const rows = (sparkPending + chunk).split(/\r?\n/);
  sparkPending = rows.pop().slice(-8192);
  for (const row of rows) {
    if (onLine) onLine(row);
    if (serverState === 'starting' && /Done \([^)]+\)!|For help, type|Listening on /i.test(row)) {
      serverState = 'running';
      const runningServer = selected;
      void automationReady.then(({ service }) => service?.started(runningServer)).catch(() => {});
      experienceRouter.onServerStateChange('running').catch(() => {});
    }
    spark.consume(row);
    experienceRouter.onServerLine(row).catch(() => {});
  }
}

function cleanName(n) {
  if (typeof n !== 'string' || path.basename(n) !== n || !n.toLowerCase().endsWith('.jar')) {
    throw Error('Invalid JAR filename');
  }
  return n;
}

async function writeServerCommand(proc, command) {
  if (!proc?.stdin?.writable) throw Error('Server is not running');
  await new Promise((resolve, reject) => {
    proc.stdin.write(command + '\n', (error) => (error ? reject(error) : resolve()));
  });
}

function windowsSystemExe(...segments) {
  return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', ...segments);
}

async function nativeChoose(kind) {
  if (dialogHandler) {
    return dialogHandler(kind);
  }
  if (process.platform === 'linux') {
    const runPicker = (bin, args) => new Promise((resolve, reject) => {
      execFile(bin, args, { timeout: 120000, encoding: 'utf8', shell: false }, (e, out) => {
        if (!e) return resolve({ path: String(out || '').trim() });
        if (e.code === 1) return resolve({ path: '' });
        reject(e);
      });
    });
    const zenityArgs = kind === 'file' ? ['--file-selection'] : ['--file-selection', '--directory'];
    try {
      return await runPicker('zenity', zenityArgs);
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    const kdialogArgs = kind === 'file' ? ['--getopenfilename', os.homedir()] : ['--getexistingdirectory', os.homedir()];
    try {
      return await runPicker('kdialog', kdialogArgs);
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    throw Error('Folder chooser requires zenity or kdialog on Linux; enter the path manually');
  }
  if (process.platform === 'darwin') {
    const script = kind === 'file' ? 'POSIX path of (choose file)' : 'POSIX path of (choose folder)';
    return new Promise((resolve, reject) =>
      execFile('osascript', ['-e', script], { timeout: 120000, encoding: 'utf8', shell: false }, (e, out) => {
        if (!e) return resolve({ path: String(out || '').trim() });
        if (/User canceled|-128/i.test(String(e.message || ''))) return resolve({ path: '' });
        reject(e);
      })
    );
  }
  if (process.platform !== 'win32') {
    throw Error('Folder chooser is unavailable on this platform; enter the path manually');
  }
  const psScript =
    kind === 'file'
      ? "Add-Type -AssemblyName System.Windows.Forms; $d=New-Object System.Windows.Forms.OpenFileDialog; if($d.ShowDialog() -eq 'OK') { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; [Console]::Write($d.FileName) }"
      : "Add-Type -AssemblyName System.Windows.Forms; $d=New-Object System.Windows.Forms.FolderBrowserDialog; if($d.ShowDialog() -eq 'OK') { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; [Console]::Write($d.SelectedPath) }";
  return new Promise((resolve, reject) =>
    execFile(
      windowsSystemExe('WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-STA', '-Command', psScript],
      { timeout: 120000, encoding: 'utf8', windowsHide: true },
      (e, out) => (e ? reject(e) : resolve({ path: out }))
    )
  );
}

let mutationInProgress = false;
let aiPending = false;
let interfaceLanguage = 'tr';
const remoteActions = ['remote-list', 'remote-upload', 'remote-download', 'remote-service'];

async function apiImpl(action, data, access) {
  await Promise.all([migrationReady, registryReady]);
  if (access && !access.owner) {
    const current = access.resolvePrincipal();
    if (!current) throw Object.assign(Error('Permission denied'), { code: 'FORBIDDEN' });
    authorizeDesktopAction(current, action, data, selected);
  }
  if (action === 'language') {
    if (['tr', 'en', 'ru'].includes(data.language)) interfaceLanguage = data.language;
    return { language: interfaceLanguage };
  }
  if (action === 'select') {
    if (child || serverState === 'starting' || serverState === 'running' || serverState === 'stopping') {
      throw Error('Stop the managed server before switching folders');
    }
    let d = data.path;
    if (typeof d !== 'string' || !path.isAbsolute(d)) throw Error('Choose an absolute folder path');
    const st = await fs.lstat(d);
    if (st.isSymbolicLink() || !st.isDirectory()) throw Error('Symlinks are not supported: ' + d);
    d = await fs.realpath(d);
    if (!(await fs.stat(d)).isDirectory()) throw Error('Not a directory');
    const result = await inspectServer(d);
    await schedule.select(d);
    if (selected !== d) {
      spark.reset();
      metricsHistory = [];
    lastDoctorSummary = null;
      lines = [];
      pending = '';
      started = null;
      serverState = 'stopped';
      lastExitCode = null;
      lastFailureCode = null;
    }
    selected = d;
    if (autoRestartTimer) {
      clearTimeout(autoRestartTimer);
      autoRestartTimer = null;
    }
    await desktopHealth.select(desktopServerId(d));
    const reg = await registryReady;
    await reg.markSelected(d, { name: data.name, group: data.group });
    return result;
  }
  if (action === 'server-registry-list') return (await registryReady).list();
  if (action === 'server-registry-upsert') return (await registryReady).upsertServer(data || {});
  if (action === 'server-registry-remove') return (await registryReady).removeServer(data?.path);
  if (action === 'auto-restart-get') return (await registryReady).getPolicy();
  if (action === 'auto-restart-configure') return (await registryReady).configureAutoRestart(data || {});
  if (action === 'metrics-history') return { serverId: desktopServerId(selected), samples: metricsHistory.slice() };
  if (action === 'notifications-list') return { items: notifications.slice().reverse() };
  if (action === 'notifications-clear') {
    notifications.length = 0;
    return { cleared: true };
  }
  if (action === 'choose') return nativeChoose('directory');
  if (action === 'choose-file') return nativeChoose('file');
  if (action === 'properties-schema') return serializePropertySchema();
  if (action === 'backup-verify') {
    const target = typeof data.source === 'string' ? data.source : data.path;
    if (typeof target !== 'string' || !path.isAbsolute(target)) {
      throw Error('Enter an absolute backup source');
    }
    return verifyBackup(target);
  }
  if (action === 'backup-list') {
    const root =
      typeof data.path === 'string'
        ? data.path
        : typeof data.root === 'string'
        ? data.root
        : data.destination;
    if (typeof root !== 'string' || !path.isAbsolute(root)) {
      throw Error('Choose an absolute backup folder');
    }
    return listBackups(root);
  }
  if (action === 'status') {
    const processAtStart = child;
    const sampledUsage = processAtStart?.pid ? await getProcessUsage(processAtStart.pid) : null;
    const processUsage = child === processAtStart ? sampledUsage : null;
    const state = child ? serverState : serverState === 'crashed' ? 'crashed' : 'stopped';
    const tickMetrics = child ? spark.read() : null;
    const usage = systemUsage();
    recordMetricSample(usage, processUsage, tickMetrics);
    const health = assessServerHealth({ state, started, processUsage, tickMetrics });
    return {
      selected,
      running: !!child,
      serverState: state,
      lastExitCode,
      lastFailureCode,
      started,
      lines: lines.slice(-250),
      usage,
      processUsage,
      tickMetrics,
      metricsHistory: metricsHistory.slice(-60),
      health,
      healthScore: computeWeightedHealthScore({ state, health, usage, tickMetrics, doctorSummary: lastDoctorSummary }),
      backupSchedule: schedule.status(),
      backupDeferred: !!child && !!schedule.due(),
      appMemory: process.memoryUsage().rss,
    };
  }
  if (action === 'access-context') return { serverId: desktopServerId(selected), ...(access?.owner ? { selected } : {}) };
  if (action === 'health-history') {
    const actor = access?.owner ? undefined : access?.resolvePrincipal();
    if (!access?.owner && !actor) throw Object.assign(Error('Permission denied'), { code: 'FORBIDDEN' });
    return desktopHealth.read(actor);
  }
  if (['security-scan-status', 'security-scan-cancel'].includes(action)) {
    const actor = access?.owner ? undefined : access?.resolvePrincipal();
    if (!access?.owner && !actor) throw Object.assign(Error('Permission denied'), { code: 'FORBIDDEN' });
    return action === 'security-scan-status' ? securityJobs.status(data.jobId, actor, desktopServerId(selected)) : securityJobs.cancel(data.jobId, actor, desktopServerId(selected));
  }
  if (action === 'backup-recovery-status') return backupJobs.status(data.jobId);
  if (action === 'backup-recovery-cancel') return backupJobs.cancel(data.jobId);
  if (action === 'match-hash') return versionByHash(data.hash);
  if (action === 'versions') return compatibleVersions(data.project, data.loader, data.minecraft);
  if (action === 'search') return searchModrinth(String(data.query || '').slice(0, 100));
  if (action === 'ollama-models') return listOllamaModels();
  if (action === 'ai-advice') {
    if (aiPending) throw Error('An AI request is already in progress');
    aiPending = true;
    try {
      return await aiAdvice(data);
    } finally {
      aiPending = false;
    }
  }
  if (remoteActions.includes(action)) return remoteOperation(action, data);
  const expResult = await experienceRouter(action, data);
  if (expResult !== undefined) return expResult;
  if (!selected) throw Error('Select a server folder first');
  if (['machine-preview', 'machine-enroll', 'machine-list', 'machine-remove', 'machine-manage'].includes(action)) {
    const { service } = await machinesReady;
    if (!service) throw Object.assign(Error('Machine service unavailable'), { code: 'MACHINE_UNAVAILABLE' });
    const actor = access?.owner ? undefined : access?.resolvePrincipal();
    if (!access?.owner && !actor) throw Object.assign(Error('Permission denied'), { code: 'FORBIDDEN' });
    if (action === 'machine-preview') return service.preview(data, actor);
    if (action === 'machine-enroll') return service.enroll(data, actor);
    if (action === 'machine-list') return service.list(actor);
    if (action === 'machine-remove') return service.remove(data, actor);
    return service.manage(data, actor);
  }
  if (['docker-preview', 'docker-enroll', 'docker-info', 'docker-remove', 'docker-manage'].includes(action)) {
    const actor = access?.owner ? undefined : access?.resolvePrincipal();
    if (!access?.owner && !actor) throw Object.assign(Error('Permission denied'), { code: 'FORBIDDEN' });
    if (action === 'docker-preview') return dockerService.preview(data, actor);
    if (action === 'docker-enroll') return dockerService.enroll(data, actor);
    if (action === 'docker-info') return dockerService.info(actor);
    if (action === 'docker-remove') return dockerService.remove(data, actor);
    return dockerService.manage(data, actor);
  }
  if ([
    'lab-list', 'lab-usage', 'lab-cleanup', 'lab-recover-stale',
    'lab-runtime-status', 'lab-diagnose-deps', 'lab-resolve-deps', 'lab-resolve-repair-start',
    'lab-isolate-start', 'lab-boot-verify-start', 'lab-update-check', 'lab-update-stage-verify-start',
    'lab-deploy-list', 'lab-deploy-preview', 'lab-deploy-apply', 'lab-deploy-rollback', 'lab-deploy-recover',
    'lab-clone-start', 'lab-repair-start', 'lab-update-start', 'lab-revision-verify',
    'lab-candidate-import', 'lab-candidate-options', 'lab-candidate-download', 'lab-job-status', 'lab-job-cancel',
  ].includes(action)) {
    const actor = access?.owner ? undefined : access?.resolvePrincipal();
    if (!access?.owner && !actor) throw Object.assign(Error('Permission denied'), { code: 'FORBIDDEN' });
    if (action === 'lab-list') return labService.list(actor);
    if (action === 'lab-usage') return labService.usage(actor);
    if (action === 'lab-cleanup') return labService.cleanup(data, actor);
    if (action === 'lab-recover-stale') return labService.recoverStale(data, actor);
    if (action === 'lab-runtime-status') return labService.runtimeStatus(actor);
    if (action === 'lab-diagnose-deps') return labService.diagnoseDeps(data, actor);
    if (action === 'lab-resolve-deps') return labService.resolveDeps(data, actor);
    if (action === 'lab-resolve-repair-start') return labService.start('resolve-repair', data, actor);
    if (action === 'lab-isolate-start') return labService.start('isolate', data, actor);
    if (action === 'lab-boot-verify-start') return labService.start('boot-verify', data, actor);
    if (action === 'lab-update-check') return labService.updateCheck(data, actor);
    if (action === 'lab-update-stage-verify-start') return labService.start('update-stage-verify', data, actor);
    if (action === 'lab-deploy-list') return labService.deployList(actor);
    if (action === 'lab-deploy-preview') return labService.deployPreview(data, actor);
    if (action === 'lab-deploy-apply') return labService.deployApply(data, actor);
    if (action === 'lab-deploy-rollback') return labService.deployRollback(data, actor);
    if (action === 'lab-deploy-recover') return labService.deployRecover(data, actor);
    if (action === 'lab-clone-start') return labService.start('clone', data, actor);
    if (action === 'lab-repair-start') return labService.start('repair', data, actor);
    if (action === 'lab-update-start') return labService.start('update', data, actor);
    if (action === 'lab-revision-verify') return labService.start('verify', data, actor);
    if (action === 'lab-candidate-import') return labService.start('import', data, actor);
    if (action === 'lab-candidate-options') return labService.candidateOptions(data, actor);
    if (action === 'lab-candidate-download') return labService.start('download', data, actor);
    if (action === 'lab-job-status') return labService.status(data.jobId, actor);
    return labService.cancel(data.jobId, actor);
  }
  if (['plugin-connect', 'plugin-list', 'plugin-disconnect', 'plugin-dispatch', 'plugin-job-status', 'plugin-job-cancel'].includes(action)) {
    const actor = access?.owner ? undefined : access?.resolvePrincipal();
    if (!access?.owner && !actor) throw Object.assign(Error('Permission denied'), { code: 'FORBIDDEN' });
    if (action === 'plugin-connect') return pluginService.connect(data, actor);
    if (action === 'plugin-list') return pluginService.list(actor);
    if (action === 'plugin-disconnect') return pluginService.disconnect(data.pluginId, actor);
    if (action === 'plugin-dispatch') return pluginService.start(data, actor);
    if (action === 'plugin-job-status') return pluginService.status(data.jobId, actor);
    return pluginService.cancel(data.jobId, actor);
  }
  if (['automation-list', 'automation-rule-create', 'automation-rule-remove', 'automation-rule-resume', 'automation-cancel'].includes(action)) {
    const { service } = await automationReady;
    if (!service) throw Object.assign(Error('Automation service unavailable'), { code: 'AUTOMATION_UNAVAILABLE' });
    const actor = access?.owner ? undefined : access?.resolvePrincipal();
    if (!access?.owner && !actor) throw Object.assign(Error('Permission denied'), { code: 'FORBIDDEN' });
    if (action === 'automation-list') return service.list(actor);
    if (action === 'automation-rule-create') return service.create(data, actor);
    if (action === 'automation-rule-remove') return service.remove(data, actor);
    if (action === 'automation-rule-resume') return service.resume(data, actor);
    return service.cancel(data, actor);
  }
  if (action === 'security-scan-start') {
    const actor = access?.owner ? undefined : access?.resolvePrincipal();
    if (!access?.owner && !actor) throw Object.assign(Error('Permission denied'), { code: 'FORBIDDEN' });
    return securityJobs.start(data, actor);
  }
  if (action === 'backup-retention-preview') return backupJobs.retention(data);
  if (action === 'backup-retention-apply') return backupJobs.retentionAction('apply', data);
  if (action === 'backup-retention-quarantine-list') return backupJobs.retentionAction('list', data);
  if (action === 'backup-retention-quarantine-restore') return backupJobs.retentionAction('restore', data);
  if (action === 'backup-retention-quarantine-purge') return backupJobs.retentionAction('purge', data);
  if (action === 'backup-recovery-start') return backupJobs.start(data);
  if (action === 'jvm-memory-recommendation') return recommendJvmMemory(data, readHardwareMemory());
  if (['benchmark-capture', 'benchmark-list', 'benchmark-compare'].includes(action)) {
    const { service } = await benchmarkReady;
    if (!service) throw Object.assign(Error('Benchmark service unavailable'), { code: 'BENCHMARK_UNAVAILABLE' });
    const identity = access?.owner ? localBenchmarkIdentity() : { serverId: desktopServerId(selected), principal: access?.resolvePrincipal() };
    if (!identity.principal) throw Object.assign(Error('Permission denied'), { code: 'FORBIDDEN' });
    if (action === 'benchmark-capture') return service.capture({ ...identity, label: data.label });
    if (action === 'benchmark-list') return service.list(identity);
    return service.compare({ ...identity, baselineId: data.baselineId, afterId: data.afterId });
  }
  if (action === 'inspect') return inspectServer(selected);
  if (action === 'tuning-preview') return tuningChange(selected, spark.read());
  if (action === 'tuning-apply') {
    if (child) throw Error('Stop the managed server before applying the recommendation');
    if (typeof data.ticket !== 'string' || data.confirmed !== true) throw Error('Preview and confirm the recommendation');
    return tuningChange(selected, spark.read(), { approval: data.ticket, record: transactions().record });
  }
  if (action === 'repair-preview') return repairDistances(selected);
  if (action === 'repair-apply') {
    if (child) throw Error('Stop the managed server before repairing properties');
    if (typeof data.ticket !== 'string' || data.confirmed !== true) throw Error('Preview and confirm the repair');
    return repairDistances(selected, { key: data.key, approval: data.ticket, record: transactions().record });
  }
  if (action === 'schedule-save') return schedule.configure(data);
  if (action === 'schedule-disable') {
    await schedule.disable();
    return { ok: true };
  }
  if (action === 'property-history') return transactions().history();
  if (action === 'properties-read') {
    const file = path.join(selected, 'server.properties');
    const schema = serializePropertySchema();
    try {
      const { contents } = await readPropertyFile(file);
      const entries = [];
      for (const raw of contents.toString('utf8').split(/\r\n|\n|\r/)) {
        const line = raw.trimStart();
        if (!line || line[0] === '#' || line[0] === '!' || /(?<!\\)(?:\\\\)*\\$/.test(raw)) continue;
        const match = /^([^=: \t\f]+)[ \t\f]*[=:][ \t\f]*(.*)$/.exec(line);
        if (match) entries.push({ key: match[1], value: match[2] });
      }
      return { exists: true, entries, schema };
    } catch (error) {
      if (error.code === 'ENOENT') return { exists: false, entries: [], schema };
      throw error;
    }
  }
  if (action === 'property-undo') {
    if (child) throw Error('Stop the managed server before undoing a change');
    if (data.confirmed !== true) throw Error('Confirm the rollback first');
    return { backup: await transactions().undo(data.id) };
  }
  if (action === 'property') {
    if (child) throw Error('Stop the managed server before editing properties');
    const key = String(data.key || '');
    const value = String(data.value ?? '');
    validatePropertyValue(key, value);
    return {
      backup: await updateProperty(path.join(selected, 'server.properties'), key, value, transactions().record(key)),
    };
  }
  if (action === 'analyze') {
    const logsDir = path.join(selected, 'logs');
    const dirStat = await fs.lstat(logsDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) throw Error('Expected a regular log or report file');
    const report = await diagnoseFile(path.join(logsDir, 'latest.log'));
    lastDoctorSummary = report.summary || null;
    return report;
  }
  if (action === 'analyze-file') {
    if (typeof data.path !== 'string' || !path.isAbsolute(data.path)) {
      throw Error('Enter an absolute log or crash report path');
    }
    const report = await diagnoseFile(data.path);
    lastDoctorSummary = report.summary || null;
    return report;
  }
  if (action === 'start') {
    return withServerOperationLock(selected, 'server-start', async () => {
      if (child !== null || serverState === 'starting' || serverState === 'running' || serverState === 'stopping') {
        throw Error('Server is already running');
      }
      const jar = cleanName(data.jar);
      lastStartedJar = jar;
      if (autoRestartTimer) {
        clearTimeout(autoRestartTimer);
        autoRestartTimer = null;
      }
      await registryReady.then((reg) => reg.setLastJar(jar)).catch(() => {});
    let jarStat;
    try {
      jarStat = await fs.lstat(path.join(selected, jar));
    } catch (err) {
      lastFailureCode = 'corrupt-jar';
      throw err;
    }
    if (!jarStat.isFile() || jarStat.isSymbolicLink()) {
      lastFailureCode = 'corrupt-jar';
      throw Error('JAR must be a regular file');
    }

    let java;
    try {
      const preferredJava = await getServerJavaPreference(selected);
      java = preferredJava ? await verifyJavaExecutable(preferredJava) : await resolveJavaStrict();
    } catch (err) {
      lastFailureCode = 'bad-java';
      throw err;
    }

    let lock;
    try {
      lock = await acquireDesktopLock(selected);
    } catch (err) {
      lastFailureCode = 'folder-locked';
      throw err;
    }

    let proc;
    try {
      const cfg = await readServerConfig(selected);
      const sessionLockWarning = await checkAdvisorySessionLock(selected, cfg.levelName);
      if (sessionLockWarning?.activeLock) {
        lastFailureCode = 'folder-locked';
        throw Error('World session.lock is actively locked; stop the other server before starting');
      }
      const warnings = sessionLockWarning ? [sessionLockWarning] : [];
      if (sessionLockWarning) {
        append(sessionLockWarning.message + '\n');
      }

      try {
        await probePortAvailable(cfg.port, cfg.host);
      } catch (err) {
        if (err.code === 'EADDRINUSE') {
          lastFailureCode = 'port-in-use';
          throw Error('The configured server port is already in use');
        }
        lastFailureCode = 'launch-error';
        throw err;
      }

      const limits = await getServerResourceLimits(selected);
      const jvmArgs = [];
      if (limits.minMemoryMb) jvmArgs.push(`-Xms${limits.minMemoryMb}M`);
      if (limits.memoryMb) jvmArgs.push(`-Xmx${limits.memoryMb}M`);
      if (Array.isArray(limits.jvmFlags) && limits.jvmFlags.length) jvmArgs.push(...limits.jvmFlags);

      proc = spawn(java, [...jvmArgs, '-jar', jar, 'nogui'], {
        cwd: selected,
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
      });

      proc._vhLockRelease = lock.release;
      proc._vhLockReleaseSync = lock.releaseSync;
      child = proc;
      started = new Date().toISOString();
      stopping = false;
      serverState = 'starting';
      lastExitCode = null;
      lastFailureCode = null;
      spark.reset();
      sparkPending = '';

      let eulaRejected = false;
      let portBindFailed = false;
      let corruptJarDetected = false;
      let stderrPending = '';

      const inspectOutputLine = (row) => {
        if (/You need to agree to the EULA|Failed to load eula\.txt|Go to eula\.txt for more info/i.test(row)) {
          eulaRejected = true;
        }
        if (/FAILED TO BIND TO PORT|Address already in use/i.test(row)) {
          portBindFailed = true;
        }
        if (/Invalid or corrupt jarfile|no main manifest attribute|Unable to access jarfile/i.test(row)) {
          corruptJarDetected = true;
        }
      };

      proc.stdout.on('data', (chunk) => appendServerOutput(proc, chunk, inspectOutputLine));
      proc.stderr.on('data', (chunk) => {
        const text = String(chunk);
        const rows = (stderrPending + text).split(/\r?\n/);
        stderrPending = rows.pop().slice(-8192);
        for (const row of rows) {
          inspectOutputLine(row);
        }
        if (child === proc) append(chunk);
      });
      proc.stdin.on('error', (e) => {
        if (child === proc) append('Console input error: ' + e.message + '\n');
      });
      proc.on('error', (e) => {
        if (proc.pid && proc.exitCode === null && proc.signalCode === null) {
          append('Server process error: ' + e.message + '\n');
          return;
        }
        clearStopTimer();
        lock.release();
        append('Launch error: ' + e.message + '\n');
        if (child === proc) {
          child = null;
          stopping = false;
          lastFailureCode = 'launch-error';
          serverState = 'crashed';
        }
      });
      proc.on('exit', (code, signal) => {
        clearStopTimer();
        if (sparkPending) inspectOutputLine(sparkPending);
        if (stderrPending) inspectOutputLine(stderrPending);
        const wasStopping = stopping;
        if (!eulaRejected && !wasStopping && !portBindFailed && code === 0 && !signal) {
          if (isEulaRejectedFileSync(selected)) {
            eulaRejected = true;
          }
        }
        append('Server exited: ' + code + ' ' + (signal || '') + '\n');
        const stoppedServer = selected;
        const lockReleased = lock.release();
        const managedExit = child === proc;
        if (child === proc) {
          child = null;
          stopping = false;
          lastExitCode = code;
          if (eulaRejected) {
            serverState = 'stopped';
            lastFailureCode = 'eula-not-accepted';
            append('Accept eula.txt manually to start this server\n');
          } else if (portBindFailed) {
            serverState = 'crashed';
            lastFailureCode = 'port-in-use';
            pushNotification('error', 'lifecycle', 'Server crashed: port already in use');
          } else if (!wasStopping && (code !== 0 || Boolean(signal))) {
            append('Unexpected server exit.\n');
            serverState = 'crashed';
            lastFailureCode = corruptJarDetected ? 'corrupt-jar' : 'unexpected-exit';
            pushNotification('critical', 'lifecycle', `Unexpected server exit (${lastFailureCode}, exit=${code ?? signal})`);
            if (!corruptJarDetected && lastStartedJar) {
              const crashedServer = selected;
              const crashedJar = lastStartedJar;
              void registryReady
                .then((reg) => reg.recordCrash())
                .then((decision) => {
                  if (!decision.shouldRestart || selected !== crashedServer || child || serverState !== 'crashed') {
                    if (decision.reason === 'crash-loop-limit') {
                      const msg = `Auto-restart paused: crash limit (${decision.recentCrashes}) exceeded within policy window.`;
                      append(msg + '\n');
                      pushNotification('critical', 'auto-restart', msg);
                    }
                    return;
                  }
                  const schedMsg = `Auto-restart scheduled in ${decision.delayMs} ms (crash ${decision.recentCrashes}/${decision.maxRestarts}).`;
                  append(schedMsg + '\n');
                  pushNotification('warn', 'auto-restart', schedMsg);
                  if (autoRestartTimer) clearTimeout(autoRestartTimer);
                  autoRestartTimer = setTimeout(() => {
                    autoRestartTimer = null;
                    if (selected !== crashedServer || child || serverState !== 'crashed') return;
                    void apiImpl('start', { jar: crashedJar }).catch((err) => {
                      append(`Auto-restart failed: ${err.message}\n`);
                    });
                  }, decision.delayMs);
                  autoRestartTimer.unref();
                })
                .catch(() => {});
            }
          } else {
            serverState = 'stopped';
            lastFailureCode = null;
          }
          experienceRouter.onServerStateChange(serverState, lastFailureCode || '').catch(() => {});
        }
        if (managedExit && wasStopping && !proc._vhRestarting && code === 0 && !signal && !eulaRejected && !portBindFailed) {
          void lockReleased.then(() => automationReady).then(({ service }) => service?.stopped(stoppedServer)).catch(() => {});
        }
      });
      return warnings.length ? { ok: true, warnings } : { ok: true };
    } catch (err) {
      if (!proc) {
        await lock.release();
      }
      throw err;
    }
    });
  }
  if (action === 'spark-measure') {
    if (!child || stopping) throw Error('Start the managed server before measuring ticks');
    spark.request();
    try {
      await writeServerCommand(child, 'spark tps');
    } catch (error) {
      spark.reset();
      throw error;
    }
    return { ok: true };
  }
  if (action === 'restart') {
    if (!child || !child.stdin?.writable) throw Error('Server is not running');
    const jar = cleanName(data.jar);
    const previous = child;
    previous._vhRestarting = true;
    const prevState = serverState === 'starting' ? 'starting' : 'running';
    stopping = true;
    serverState = 'stopping';
    clearStopTimer();
    const exited = new Promise((resolve) => {
      if (previous.exitCode !== null || previous.signalCode !== null) resolve();
      else {
        previous.once('exit', resolve);
      }
    });
    try {
      await writeServerCommand(previous, 'stop');
    } catch (err) {
      if (child === previous) {
        previous._vhRestarting = false;
        stopping = false;
        serverState = prevState;
      }
      throw err;
    }
    let timer;
    try {
      await Promise.race([
        exited,
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(Error('Server did not stop within 60 seconds; restart cancelled')),
            DEFAULT_STOP_TIMEOUT_MS
          );
        }),
      ]);
    } catch (err) {
      if (child === previous) {
        previous._vhRestarting = false;
        stopping = false;
        serverState = prevState;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
    if (previous._vhLockRelease) {
      await previous._vhLockRelease();
    }
    return apiImpl('start', { jar });
  }
  if (action === 'command') {
    if (!child || !child.stdin?.writable) throw Error('Server is not running');
    const proc = child;
    const cmd = String(data.command || '');
    if (!cmd || /[\r\n]/.test(cmd) || cmd.length > 1000) throw Error('Invalid command');
    const isStopCmd = cmd.trim() === 'stop';
    const prevState = serverState === 'starting' ? 'starting' : 'running';
    if (isStopCmd) {
      stopping = true;
      serverState = 'stopping';
      startStopTimeout(proc, prevState);
    }
    try {
      await writeServerCommand(proc, cmd);
    } catch (err) {
      if (isStopCmd) {
        clearStopTimer();
        if (child === proc) {
          stopping = false;
          serverState = prevState;
        }
      }
      throw err;
    }
    return { ok: true };
  }
  if (action === 'stop') {
    if (access?.reauthorize) await access.reauthorize();
    if (!child) throw Error('Server is not running');
    const proc = child;
    if (data.force === true) {
      clearStopTimer();
      const prevState = serverState === 'starting' ? 'starting' : 'running';
      stopping = true;
      serverState = 'stopping';
      const exited = new Promise((resolve) => {
        if (proc.exitCode !== null || proc.signalCode !== null) resolve();
        else {
          proc.once('exit', resolve);
        }
      });
      try {
        proc.kill('SIGTERM');
      } catch {}
      let killTimer;
      await Promise.race([
        exited,
        new Promise((resolve) => { killTimer = setTimeout(resolve, 2000); }),
      ]).finally(() => clearTimeout(killTimer));
      if (proc.exitCode === null && proc.signalCode === null) {
        try { proc.kill('SIGKILL'); } catch {}
        await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 500))]);
      }
      if (proc.exitCode === null && proc.signalCode === null) {
        if (child === proc) {
          stopping = false;
          serverState = prevState;
        }
        throw Error('Managed server did not exit; stop it before closing VoxelHelm');
      }
      if (proc._vhLockRelease) await proc._vhLockRelease();
      return { ok: true, forced: true };
    }
    if (!proc.stdin?.writable) throw Error('Server is not running');
    const prevState = serverState === 'starting' ? 'starting' : 'running';
    stopping = true;
    serverState = 'stopping';
    startStopTimeout(proc, prevState);
    try {
      await writeServerCommand(proc, 'stop');
    } catch (err) {
      clearStopTimer();
      if (child === proc) {
        stopping = false;
        serverState = prevState;
      }
      throw err;
    }
    return { ok: true };
  }
  if (action === 'backup' || action === 'restore') {
    if (action === 'restore' && (typeof data.source !== 'string' || !path.isAbsolute(data.source))) {
      throw Error('Enter an absolute backup source');
    }
    if (child || serverState === 'starting' || serverState === 'running' || serverState === 'stopping') {
      throw Error('Stop the managed server before copying');
    }
    if (typeof data.destination !== 'string' || !path.isAbsolute(data.destination)) {
      throw Error('Enter an absolute new destination path');
    }
    const warnings = [];
    const onWarning = (w) => warnings.push(w);
    if (action === 'backup') {
      const backedUp = await backup(selected, data.destination, {
        onWarning,
        allowLiveWarning: data.allowLiveWarning === true,
      });
      return { path: backedUp, warnings };
    }
    const restored = await restore(data.source, data.destination, {
      allowUnverified: data.allowUnverified === true,
      onWarning,
    });
    return { path: restored, warnings };
  }
  throw Error('Unknown action');
}

async function api(action, data, access) {
  if (!access.owner) authorizeDesktopAction(access.principal, action, data, selected);
  const selfManagedMutation = [
    'lab-clone-start', 'lab-repair-start', 'lab-update-start', 'lab-revision-verify',
    'lab-candidate-import', 'lab-candidate-download',
    'lab-cleanup', 'lab-recover-stale', 'lab-resolve-repair-start',
    'lab-isolate-start', 'lab-boot-verify-start', 'lab-update-stage-verify-start',
    'lab-deploy-apply', 'lab-deploy-rollback', 'lab-deploy-recover',
    'lab-job-status', 'lab-job-cancel',
    'content-execute', 'content-toggle', 'content-remove', 'modpack-install', 'server-migrate', 'worlds-region-delete',
  ].includes(action);
  const exclusive = (!access.owner && !selfManagedMutation) || [
    'select',
    'server-registry-upsert',
    'server-registry-remove',
    'auto-restart-configure',
    'start',
    'restart',
    'stop',
    'backup',
    'restore',
    'backup-retention-preview',
    'backup-retention-apply',
    'backup-retention-quarantine-list',
    'backup-retention-quarantine-restore',
    'backup-retention-quarantine-purge',
    'automation-rule-create',
    'automation-rule-resume',
    'lab-list',
    'lab-usage',
    'lab-diagnose-deps',
    'lab-resolve-deps',
    'lab-update-check',
    'lab-deploy-list',
    'lab-deploy-preview',
    'lab-candidate-options',
    'benchmark-capture',
    'benchmark-list',
    'benchmark-compare',
    'docker-preview',
    'docker-enroll',
    'docker-info',
    'docker-remove',
    'docker-manage',
    'machine-preview',
    'machine-enroll',
    'machine-list',
    'machine-remove',
    'machine-manage',
    'plugin-connect',
    'plugin-disconnect',
    'property',
    'property-undo',
    'schedule-save',
    'schedule-disable',
    'tuning-apply',
    'repair-apply',
    'remote-dashboard-configure',
    'remote-dashboard-revoke',
    ...remoteActions,
  ].includes(action);
  if (!exclusive) return apiImpl(action, data, access);
  if (mutationInProgress) throw Error('Another server operation is in progress');
  mutationInProgress = true;
  try {
    if (!access.owner) authorizeDesktopAction(access.principal, action, data, selected);
    const result = await apiImpl(action, data, access);
    return access.owner ? result : restrictDesktopResult(action, result);
  } finally {
    mutationInProgress = false;
  }
}

const scheduleTimer = setInterval(async () => {
  if (!selected || child || mutationInProgress || !schedule.due()) return;
  mutationInProgress = true;
  try {
    await schedule.run();
  } catch (error) {
    console.error('Could not persist backup schedule:', error.message);
  } finally {
    mutationInProgress = false;
  }
}, 1000);
scheduleTimer.unref();

export const hasRunningServer = () =>
  !!child || serverState === 'starting' || serverState === 'running' || serverState === 'stopping' || mutationInProgress;
export const getInterfaceLanguage = () => interfaceLanguage;
export async function shutdownManagedServer({ timeoutMs = 5000 } = {}) {
  if (autoRestartTimer) {
    clearTimeout(autoRestartTimer);
    autoRestartTimer = null;
  }
  await Promise.allSettled([experienceRouter.shutdown(), registryReady.then((reg) => reg.flush()), labService.shutdown(), backupJobs.shutdown(), securityJobs.shutdown(), automationReady.then(({ service }) => service?.shutdown()), machinesReady.then(({ service }) => service?.close()), benchmarkReady.then(({ service }) => service?.close())]);
  clearStopTimer();
  const proc = child;
  if (!proc) {
    clearInterval(scheduleTimer);
    if (activeLock) await activeLock.release();
    return;
  }
  const prevState = serverState === 'starting' ? 'starting' : 'running';
  stopping = true;
  serverState = 'stopping';
  const exited = new Promise((resolve) => {
    if (proc.exitCode !== null || proc.signalCode !== null) resolve();
    else {
      proc.once('exit', resolve);
    }
  });
  try {
    if (proc.stdin?.writable) {
      proc.stdin.write('stop\n');
    } else {
      proc.kill('SIGTERM');
    }
  } catch {
    try {
      proc.kill('SIGTERM');
    } catch {}
  }
  let timer;
  await Promise.race([
    exited,
    new Promise((resolve) => {
      timer = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {}
        resolve();
      }, timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 500))]);
  if (proc.exitCode === null && proc.signalCode === null) {
    if (child === proc) {
      stopping = false;
      serverState = prevState;
    }
    automationReady = makeAutomationReady();
    labService = makeLabService();
    machinesReady = makeMachinesReady();
    benchmarkReady = makeBenchmarkReady();
    throw Error('Managed server did not exit; stop it before closing VoxelHelm');
  }
  clearInterval(scheduleTimer);
  if (proc._vhLockRelease) {
    await proc._vhLockRelease();
  } else if (activeLock) {
    await activeLock.release();
  }
}
export { token };

export const server = http.createServer((req, res) => handleApiOrStaticRequest(req, res, { isRemote: false }));

server.listen(runtimeOpts.port, runtimeOpts.host, () => {
  if (process.versions.electron) return;
  const port = server.address().port;
  if (runtimeOpts.headless) {
    const fullUrl = `http://127.0.0.1:${port}/#${token}`;
    const urlFile = path.join(stateRoot, 'headless-url.txt');
    void fs
      .mkdir(stateRoot, { recursive: true, mode: 0o700 })
      .then(() => fs.writeFile(urlFile, fullUrl + '\n', { mode: 0o600 }))
      .catch(() => {})
      .finally(() => {
        if (runtimeOpts.noTokenLog) {
          console.log(`VoxelHelm headless: http://127.0.0.1:${port}/ (session URL written to ${urlFile})`);
        } else {
          console.log('VoxelHelm headless: ' + fullUrl);
        }
      });
    return;
  }
  if (runtimeOpts.openBrowser || process.argv.includes('--open')) {
    bootstrapCode = randomBytes(16).toString('hex');
    bootstrapExpiresAt = Date.now() + 30_000;
    const launchUrl = `http://127.0.0.1:${port}/?launch=${bootstrapCode}`;
    console.log(`VoxelHelm: http://127.0.0.1:${port}/ (single-use browser session launched)`);
    const launcher =
      process.platform === 'win32'
        ? execFile(windowsSystemExe('rundll32.exe'), ['url.dll,FileProtocolHandler', launchUrl])
        : process.platform === 'darwin'
        ? execFile('open', [launchUrl])
        : execFile('xdg-open', [launchUrl]);
    launcher.on('error', () => {});
  } else {
    const url = `http://127.0.0.1:${port}/#${token}`;
    console.log('VoxelHelm: ' + url);
  }
});

server.once('close', () => {
  if (autoRestartTimer) {
    clearTimeout(autoRestartTimer);
    autoRestartTimer = null;
  }
  clearInterval(scheduleTimer);
  void registryReady.then((reg) => reg.flush()).catch(() => {});
  void experienceRouter.shutdown().catch(() => {});
  if (remoteServer) {
    remoteServer.close(() => {});
    remoteServer = null;
  }
  dockerService.shutdown();
  pluginService.shutdown();
  void labService.shutdown();
  void desktopHealth.shutdown();
  void backupJobs.shutdown();
  void securityJobs.shutdown();
  void benchmarkReady.then(({ service }) => service?.close()).catch(() => {});
  void machinesReady.then(({ service }) => service?.close()).catch(() => {});
  void automationReady.then(({ service }) => service?.shutdown()).catch(() => {});
  void accessReady.then(({ store }) => store?.close()).catch(() => {});
});
process.on('exit', () => {
  if (activeLock) activeLock.releaseSync();
});
let terminating = false;
process.on('SIGTERM', () => {
  if (terminating) return;
  terminating = true;
  const forceExit = setTimeout(() => process.exit(0), 2500);
  forceExit.unref();
  Promise.resolve(shutdownManagedServer({ timeoutMs: 2000 }))
    .catch((error) => {
      console.error(error?.message || String(error));
    })
    .finally(() => {
      remoteServer?.closeAllConnections?.();
      server.closeAllConnections?.();
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 500).unref();
    });
});
process.on('SIGINT', () => {
  if (hasRunningServer()) {
    console.log('Wait for the operation to finish and stop the server before closing.');
    return;
  }
  server.close();
});
