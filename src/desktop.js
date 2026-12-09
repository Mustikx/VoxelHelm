import http from 'node:http';
import net from 'node:net';
import { promises as fs, lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFile } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { getProcessUsage } from './metrics.js';
import { assessServerHealth } from './health.js';
import { readHardwareMemory, recommendJvmMemory } from './jvm-memory.js';
import { createBenchmarkStore } from './benchmark.js';
import { createSparkSampler } from './spark.js';
import { createBackupSchedule } from './scheduler.js';
import { createDesktopBackupJobs } from './desktop-backup-jobs.js';
import { createDesktopSecurityJobs } from './desktop-security-jobs.js';
import { openCredentialStore } from './credential-store.js';
import { authorizeDesktopAction, desktopServerId, restrictDesktopResult } from './desktop-access.js';
import { acquireServerLock } from './server-lock.js';
import { readServerConfig, checkAdvisorySessionLock } from './world-lock.js';
import { propertyTransactions } from './transactions.js';
import { tuningChange, repairDistances } from './tuning.js';
import { remoteOperation } from './remote.js';
import { aiAdvice, listOllamaModels } from './ai.js';
import { compatibleVersions, versionByHash } from './modrinth.js';
import { resolveJavaStrict } from './environment.js';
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

const here = path.dirname(fileURLToPath(import.meta.url));
const token = randomBytes(24).toString('hex');
const tokenBuffer = Buffer.from(token, 'utf8');
let bootstrapCode = null;
let bootstrapExpiresAt = 0;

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
let activeLock = null;
let stopTimeoutTimer = null;
let prev = os.cpus().map((c) => c.times);
let dialogHandler = null;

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
const legacyRoot = path.join(os.homedir(), '.mineserver-toolkit');
const stateRoot = path.join(os.homedir(), '.voxelhelm');
const migrationReady = migrateLegacyData(legacyRoot, stateRoot).catch(() => ({ migrated: false }));
const accessReady = migrationReady.then(() => openCredentialStore(path.join(stateRoot, 'access'))).then(store => ({ store }), () => ({ store: null }));
const benchmarkStore = createBenchmarkStore({
  readSample() {
    if (!child || serverState !== 'running') return null;
    return spark.read();
  },
});
function localBenchmarkIdentity() {
  const serverId = createHash('sha256').update(selected).digest('hex');
  return { serverId, principal: { id: 'local-owner', grants: [{ role: 'administrator', serverId }] } };
}
const securityJobs = createDesktopSecurityJobs({ selectedServer: () => selected });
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
const transactions = () => propertyTransactions(path.join(stateRoot, 'transactions'), selected);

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
    }
    spark.consume(row);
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
  if (process.platform !== 'win32') {
    throw Error('Folder chooser is available on Windows; enter the path on other systems');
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

async function apiImpl(action, data) {
  await migrationReady;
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
      lines = [];
      pending = '';
      started = null;
      serverState = 'stopped';
      lastExitCode = null;
      lastFailureCode = null;
    }
    selected = d;
    return result;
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
    return {
      selected,
      running: !!child,
      serverState: state,
      lastExitCode,
      lastFailureCode,
      started,
      lines: lines.slice(-250),
      usage: systemUsage(),
      processUsage,
      tickMetrics,
      health: assessServerHealth({ state, started, processUsage, tickMetrics }),
      backupSchedule: schedule.status(),
      backupDeferred: !!child && !!schedule.due(),
      appMemory: process.memoryUsage().rss,
    };
  }
  if (action === 'access-context') return { serverId: desktopServerId(selected) };
  if (action === 'security-scan-status') return securityJobs.status(data.jobId);
  if (action === 'security-scan-cancel') return securityJobs.cancel(data.jobId);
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
  if (!selected) throw Error('Select a server folder first');
  if (action === 'security-scan-start') return securityJobs.start(data);
  if (action === 'backup-retention-preview') return backupJobs.retention(data);
  if (action === 'backup-recovery-start') return backupJobs.start(data);
  if (action === 'jvm-memory-recommendation') return recommendJvmMemory(data, readHardwareMemory());
  if (action === 'benchmark-capture') return benchmarkStore.capture({ ...localBenchmarkIdentity(), label: data.label });
  if (action === 'benchmark-compare') return benchmarkStore.compare({ ...localBenchmarkIdentity(), baselineId: data.baselineId, afterId: data.afterId });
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
    return diagnoseFile(path.join(logsDir, 'latest.log'));
  }
  if (action === 'analyze-file') {
    if (typeof data.path !== 'string' || !path.isAbsolute(data.path)) {
      throw Error('Enter an absolute log or crash report path');
    }
    return diagnoseFile(data.path);
  }
  if (action === 'start') {
    if (child !== null || serverState === 'starting' || serverState === 'running' || serverState === 'stopping') {
      throw Error('Server is already running');
    }
    const jar = cleanName(data.jar);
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
      java = await resolveJavaStrict();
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

      proc = spawn(java, ['-jar', jar, 'nogui'], {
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
        lock.release();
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
          } else if (!wasStopping && (code !== 0 || Boolean(signal))) {
            append('Unexpected server exit.\n');
            serverState = 'crashed';
            lastFailureCode = corruptJarDetected ? 'corrupt-jar' : 'unexpected-exit';
          } else {
            serverState = 'stopped';
            lastFailureCode = null;
          }
        }
      });
      return warnings.length ? { ok: true, warnings } : { ok: true };
    } catch (err) {
      if (!proc) {
        await lock.release();
      }
      throw err;
    }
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
  const exclusive = !access.owner || [
    'select',
    'start',
    'restart',
    'stop',
    'backup',
    'restore',
    'backup-retention-preview',
    'property',
    'property-undo',
    'schedule-save',
    'schedule-disable',
    'tuning-apply',
    'repair-apply',
    ...remoteActions,
  ].includes(action);
  if (!exclusive) return apiImpl(action, data);
  if (mutationInProgress) throw Error('Another server operation is in progress');
  mutationInProgress = true;
  try {
    if (!access.owner) authorizeDesktopAction(access.principal, action, data, selected);
    const result = await apiImpl(action, data);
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
  await Promise.all([backupJobs.shutdown(), securityJobs.shutdown()]);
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

export const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'none'"
  );
  res.setHeader('Cache-Control', 'no-store');
  try {
    const u = new URL(req.url, 'http://127.0.0.1');
    const port = server.address().port;
    const baseHost = `127.0.0.1:${port}`;
    if (req.headers.host !== baseHost) {
      res.writeHead(403);
      res.end();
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

    if (req.method === 'GET' && ['/', '/app.js', '/strings.js', '/translation.js', '/style.css'].includes(u.pathname)) {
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

    const headerToken = req.headers['x-vh-token'] ?? req.headers['x-mst-token'];
    const cookieToken = parseSessionCookie(req.headers.cookie);
    const owner = headerToken !== undefined ? safeTokenEqual(headerToken) : safeTokenEqual(cookieToken);
    let store = null, principal = null;
    if (!owner && typeof headerToken === 'string') {
      ({ store } = await accessReady);
      principal = store?.authenticate(headerToken) || null;
    }
    if (req.method !== 'POST' || u.pathname !== '/api' || (!owner && !principal) || req.headers.origin !== `http://${baseHost}`) {
      res.writeHead(403);
      res.end();
      return;
    }

    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > 16384) throw Error('Request too large');
      chunks.push(c);
    }
    const input = JSON.parse(Buffer.concat(chunks).toString());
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
      principal = store?.authenticate(headerToken) || null;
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
      result = await api(input.action, input.data || {}, { owner, principal });
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ result }));
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: e.message, code: e.code }));
  }
});

server.listen(0, '127.0.0.1', () => {
  if (process.versions.electron) return;
  const port = server.address().port;
  if (process.argv.includes('--open')) {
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

server.once('close', () => { clearInterval(scheduleTimer); void backupJobs.shutdown(); void securityJobs.shutdown(); void accessReady.then(({ store }) => store?.close()).catch(() => {}); });
process.on('exit', () => {
  if (activeLock) activeLock.releaseSync();
});
let terminating = false;
process.on('SIGTERM', () => {
  if (terminating) return;
  terminating = true;
  Promise.resolve(shutdownManagedServer({ timeoutMs: 2000 }))
    .then(() => {
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 500).unref();
    })
    .catch((error) => {
      terminating = false;
      console.error(error.message);
    });
});
process.on('SIGINT', () => {
  if (hasRunningServer()) {
    console.log('Wait for the operation to finish and stop the server before closing.');
    return;
  }
  server.close();
});
