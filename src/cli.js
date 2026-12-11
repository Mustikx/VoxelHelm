#!/usr/bin/env node
import { analyzeFile, updateProperty, backup, restore, verifyBackup, searchModrinth, runServer } from './core.js';
import { readFileSync, promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { acquireServerLock } from './server-lock.js';
import { readServerConfig, checkAdvisorySessionLock } from './world-lock.js';
import { diagnosis, technical } from './ui/translation.js';
import { stripControlChars } from './doctor.js';
import { readHardwareMemory, recommendJvmMemory } from './jvm-memory.js';

const args = process.argv.slice(2);
const requested = args[0] === '--lang' ? args.splice(0, 2)[1] : 'en';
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
  voxelhelm [--lang en|tr|ru] analyze <${log}>
  voxelhelm [--lang en|tr|ru] set <server.properties> <${key}> <${value}>
  voxelhelm [--lang en|tr|ru] backup <${serverDir}> <${newBackup}>
  voxelhelm [--lang en|tr|ru] verify-backup <${backupDir}>
  voxelhelm [--lang en|tr|ru] restore <${backupDir}> <${target}> [--allow-unverified]
  voxelhelm [--lang en|tr|ru] modrinth <${query}>
  voxelhelm [--lang en|tr|ru] jvm-memory <expected-players> <mod-count>
  voxelhelm [--lang en|tr|ru] run <${serverDir}> <${jar}> [${java}]`;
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
    const lock = await acquireServerLock(dir, path.join(os.homedir(), '.voxelhelm'));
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


