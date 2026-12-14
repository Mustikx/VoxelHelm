#!/usr/bin/env node
import { analyzeFile, updateProperty, backup, restore, verifyBackup, searchModrinth, runServer } from './core.js';
import { readFileSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { resolveStateRoot } from './state-root.js';
import { acquireServerLock } from './server-lock.js';
import { readServerConfig, checkAdvisorySessionLock } from './world-lock.js';
import { diagnosis, technical } from './ui/translation.js';
import { stripControlChars } from './doctor.js';
import { readHardwareMemory, recommendJvmMemory } from './jvm-memory.js';
import { inspectServer } from './inspect.js';
import { discoverJavaInstallations, installManagedJava, recommendedJavaForMinecraft } from './java-manager.js';
import { createServerInstance } from './server-creator.js';

const rawArgs = process.argv.slice(2);
const stateRoot = resolveStateRoot({ argv: rawArgs, env: process.env });

const args = [];
let requested = 'en';
for (let i = 0; i < rawArgs.length; i++) {
  const cur = rawArgs[i];
  if (cur === '--lang' && i + 1 < rawArgs.length) {
    requested = rawArgs[++i];
  } else if (cur === '--data-dir' && i + 1 < rawArgs.length) {
    i++;
  } else if (cur.startsWith('--data-dir=')) {
    continue;
  } else {
    args.push(cur);
  }
}
const lang = ['en', 'tr', 'ru'].includes(requested) ? requested : 'en';
const [cmd, ...a] = args;
const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const glossary = {
  en: ['log', 'key', 'value', 'server-dir', 'new-backup-dir', 'backup-dir', 'new-target-dir', 'query', 'jar-filename', 'java-executable', 'Error'],
  tr: ['günlük', 'ayar', 'değer', 'sunucu-klasörü', 'yeni-yedek-klasörü', 'yedek-klasörü', 'yeni-hedef-klasörü', 'sorgu', 'jar-dosyası', 'java-programı', 'Hata'],
  ru: ['журнал', 'ключ', 'значение', 'папка-сервера', 'новая-папка-копии', 'папка-копии', 'новая-целевая-папка', 'запрос', 'имя-jar', 'программа-java', 'Ошибка'],
};
const [log, key, value, serverDir, newBackup, backupDir, target, query, jar, java, errorLabel] = glossary[lang];
const usage = `VoxelHelm ${version}
  voxelhelm [--lang en|tr|ru] [--data-dir <dir>] analyze <${log}>
  voxelhelm [--lang en|tr|ru] [--data-dir <dir>] doctor <${serverDir}>
  voxelhelm [--lang en|tr|ru] [--data-dir <dir>] set <server.properties> <${key}> <${value}>
  voxelhelm [--lang en|tr|ru] [--data-dir <dir>] backup <${serverDir}> <${newBackup}>
  voxelhelm [--lang en|tr|ru] [--data-dir <dir>] verify-backup <${backupDir}>
  voxelhelm [--lang en|tr|ru] [--data-dir <dir>] restore <${backupDir}> <${target}> [--allow-unverified]
  voxelhelm [--lang en|tr|ru] [--data-dir <dir>] modrinth <${query}>
  voxelhelm [--lang en|tr|ru] [--data-dir <dir>] jvm-memory <expected-players> <mod-count>
  voxelhelm [--lang en|tr|ru] [--data-dir <dir>] java-list
  voxelhelm [--lang en|tr|ru] [--data-dir <dir>] java-install <8|11|17|21>
  voxelhelm [--lang en|tr|ru] [--data-dir <dir>] create <${serverDir}> <distribution> [mcVersion] [--eula]
  voxelhelm [--lang en|tr|ru] [--data-dir <dir>] run <${serverDir}> <${jar}> [${java}]
  voxelhelm [--data-dir <dir>] headless [--port N] [--open]
  voxelhelm health-check [http://127.0.0.1:48721/healthz]`;
const diagnosticCodes = {
  'out-of-memory': 'memory',
  'java-version': 'java-version',
  'server-overloaded': 'lag',
  'port-in-use': 'port',
  'eula': 'eula',
  'fabric-mod-resolution': 'missing-dependency',
  'plugin-load': 'plugin',
};
function reportError(error) {
  console.error(errorLabel + ' · ' + stripControlChars(technical(error.message, lang, error.code)));
  process.exitCode = 1;
}
try {
  let result;
  if (cmd === 'analyze' && a.length === 1) {
    result = await analyzeFile(a[0]);
    if (lang !== 'en') {
      result = result.map((item) => ({
        ...item,
        advice: diagnosis({ code: diagnosticCodes[item.code], solution: item.advice }, lang)[1],
      }));
    }
  } else if (cmd === 'doctor' && a.length === 1) {
    const targetDir = path.resolve(a[0]);
    const inspected = await inspectServer(targetDir);
    const javaList = await discoverJavaInstallations({ stateRoot });
    let logFindings = [];
    const latestLog = path.join(targetDir, 'logs', 'latest.log');
    try {
      const logStat = await fs.lstat(latestLog);
      if (logStat.isFile() && !logStat.isSymbolicLink()) logFindings = await analyzeFile(latestLog);
    } catch {}
    result = {
      server: inspected,
      recommendedJava: recommendedJavaForMinecraft(inspected.version),
      installedJava: javaList,
      findings: logFindings,
    };
  } else if (cmd === 'java-list' && a.length === 0) {
    result = await discoverJavaInstallations({ stateRoot });
  } else if (cmd === 'java-install' && a.length === 1) {
    result = await installManagedJava(a[0], { stateRoot });
  } else if (cmd === 'create' && a.length >= 2) {
    const eulaAccepted = a.includes('--eula');
    const rest = a.filter((item) => item !== '--eula');
    result = await createServerInstance({
      targetDir: rest[0],
      distribution: rest[1],
      minecraftVersion: rest[2] || '',
      eulaAccepted,
    });
  } else if (cmd === 'health-check' && a.length <= 1) {
    const rawUrl = a[0] || `http://127.0.0.1:${process.env.VOXELHELM_PORT || '48721'}/healthz`;
    const parsed = new URL(rawUrl);
    if (!['127.0.0.1', 'localhost'].includes(parsed.hostname) || parsed.protocol !== 'http:') {
      throw Error('Health check only probes local loopback HTTP /healthz endpoints');
    }
    const res = await fetch(parsed, { redirect: 'error', signal: AbortSignal.timeout(4000) });
    if (!res.ok) throw Error(`Health check failed with HTTP ${res.status}`);
    result = await res.json();
  } else if (cmd === 'headless') {
    if (!process.argv.includes('--headless')) process.argv.push('--headless');
    await import('./desktop.js');
  } else if (cmd === 'set' && a.length === 3) {
    result = { backup: await updateProperty(...a) };
  } else if (cmd === 'backup' && a.length === 2) {
    const warnings = [];
    const created = await backup(a[0], a[1], { onWarning: (w) => warnings.push(w) });
    result = { backup: created, warnings };
  } else if (cmd === 'verify-backup' && a.length === 1) {
    result = await verifyBackup(a[0]);
  } else if (cmd === 'restore') {
    const allowUnverified = a.includes('--allow-unverified');
    const restArgs = a.filter((arg) => arg !== '--allow-unverified');
    if (restArgs.length !== 2) {
      console.error(usage);
      process.exitCode = 2;
    } else {
      const warnings = [];
      const restored = await restore(restArgs[0], restArgs[1], {
        allowUnverified,
        onWarning: (w) => warnings.push(w),
      });
      result = { restored, warnings };
    }
  } else if (cmd === 'modrinth' && a.length === 1) {
    result = await searchModrinth(a[0]);
  } else if (cmd === 'jvm-memory' && a.length === 2) {
    if (!a.every(item => /^(0|[1-9][0-9]{0,4})$/.test(item))) throw Error('Expected non-negative integer workload counts');
    result = recommendJvmMemory({ expectedPlayers: Number(a[0]), modCount: Number(a[1]) }, readHardwareMemory());
  } else if (cmd === 'run' && (a.length === 2 || a.length === 3)) {
    const [dir, jarName] = a;
    if (path.basename(jarName) !== jarName || !jarName.toLowerCase().endsWith('.jar')) {
      throw Error('JAR must be a filename in the server directory');
    }
    const st = await fs.lstat(path.join(dir, jarName));
    if (st.isSymbolicLink() || !st.isFile()) {
      throw Error('JAR must be a regular file');
    }
    const lock = await acquireServerLock(dir, stateRoot);
    try {
      const config = await readServerConfig(dir);
      const warning = await checkAdvisorySessionLock(dir, config.levelName);
      if (warning?.activeLock) throw Error('World session.lock is actively locked; stop the other server before starting');
      if (warning) console.error(technical(warning.message, lang));
      const child = runServer(...a);
      const outcome = await new Promise((resolve) => {
        child.once('error', (error) => resolve({ error }));
        child.once('exit', (code, signal) => resolve({ code, signal }));
      });
      if (outcome.error) reportError(outcome.error);
      else process.exitCode = outcome.code ?? (outcome.signal ? 1 : 0);
    } finally {
      await lock.release();
    }
  } else if (!cmd || cmd === 'help' || cmd === '--help') {
    console.log(usage);
  } else {
    console.error(usage);
    process.exitCode = 2;
  }
  if (result !== undefined) console.log(JSON.stringify(result, null, 2));
} catch (e) {
  reportError(e);
}


