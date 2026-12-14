import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const continuesProperty = /(?<!\\)(?:\\\\)*\\$/;

export const PROPERTY_SCHEMA = Object.freeze({
  booleanKeys: new Set([
    'pvp',
    'online-mode',
    'allow-flight',
    'allow-nether',
    'enable-command-block',
    'spawn-monsters',
    'spawn-animals',
    'spawn-npcs',
    'white-list',
    'enforce-whitelist',
    'hardcore',
    'force-gamemode',
    'generate-structures',
    'sync-chunk-writes',
    'prevent-proxy-connections',
    'hide-online-players',
    'enable-status',
    'enable-jmx-monitoring',
    'enable-rcon',
    'enable-query',
    'accepts-transfers',
    'broadcast-console-to-ops',
    'broadcast-rcon-to-ops',
    'enforce-secure-profile',
    'log-ips',
    'require-resource-pack',
    'snooper-enabled',
    'use-native-transport',
  ]),
  enumValues: Object.freeze({
    difficulty: Object.freeze(['peaceful', 'easy', 'normal', 'hard', '0', '1', '2', '3']),
    gamemode: Object.freeze(['survival', 'creative', 'adventure', 'spectator', '0', '1', '2', '3']),
  }),
  intRanges: Object.freeze({
    'view-distance': Object.freeze([2, 32]),
    'simulation-distance': Object.freeze([3, 32]),
    'max-players': Object.freeze([0, 100000]),
    'server-port': Object.freeze([1, 65535]),
    'rcon.port': Object.freeze([1, 65535]),
    'query.port': Object.freeze([1, 65535]),
    'spawn-protection': Object.freeze([0, 1000]),
    'max-tick-time': Object.freeze([-1, 600000]),
    'player-idle-timeout': Object.freeze([0, 10000]),
    'rate-limit': Object.freeze([0, 10000]),
    'network-compression-threshold': Object.freeze([-1, 65536]),
    'entity-broadcast-range-percentage': Object.freeze([10, 1000]),
    'max-world-size': Object.freeze([1, 29999984]),
    'op-permission-level': Object.freeze([0, 4]),
    'function-permission-level': Object.freeze([1, 4]),
    'max-chained-neighbor-updates': Object.freeze([-1, 10000000]),
  }),
});

const ENUM_SETS = Object.fromEntries(
  Object.entries(PROPERTY_SCHEMA.enumValues).map(([key, values]) => [key, new Set(values)])
);

export async function readPropertyFile(file) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Expected a regular file, not a symlink');
  if (stat.size > 2 * 1024 * 1024) throw Error('Property file exceeds 2 MiB');
  return { stat, contents: await fs.readFile(file) };
}

export async function replacePropertyFile(file, original, replacement, recordChange) {
  const current = await readPropertyFile(file);
  if (!current.contents.equals(original)) throw Error('Property file changed during edit; edit cancelled');
  const backup = file + '.vh-backup-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID();
  await fs.copyFile(file, backup, fs.constants.COPYFILE_EXCL);
  if (!(await readPropertyFile(backup)).contents.equals(original)) {
    throw Error('Property file changed while backup was created; edit cancelled');
  }
  const temp = path.join(path.dirname(file), '.vh-' + randomUUID() + '.tmp');
  try {
    await fs.writeFile(temp, replacement, { flag: 'wx', mode: current.stat.mode, flush: true });
    if (recordChange) await recordChange({ backup, original, replacement });
    if (!(await readPropertyFile(file)).contents.equals(original)) {
      throw Error('Property file changed during edit; edit cancelled');
    }
    await fs.rename(temp, file);
  } catch (error) {
    await fs.rm(temp, { force: true });
    throw error;
  }
  return backup;
}

export function findSimpleProperty(text, key) {
  const rows = text.split(/(\r\n|\n|\r)/);
  const name = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const definition = new RegExp('^[ \t\f]*' + name + '(?=[ \t\f=:]|$)');
  const simple = new RegExp('^([ \t\f]*' + name + '[ \t\f]*[=:][ \t\f]*)(.*)$');
  let property = null;
  for (let index = 0; index < rows.length; index += 2) {
    const line = rows[index];
    if (/^[ \t\f]*[#!]/.test(line)) continue;
    // A continuation or escaped key can hide another active definition.
    if (continuesProperty.test(line) || /\\/.test(line.split(/[=:]/, 1)[0])) return null;
    if (!definition.test(line)) continue;
    const match = simple.exec(line);
    if (!match || property) return null;
    property = { index, prefix: match[1], value: match[2] };
  }
  return property;
}

export function validatePropertyValue(key, value) {
  if (
    typeof key !== 'string' ||
    !/^[A-Za-z0-9_.-]+$/.test(key) ||
    typeof value !== 'string' ||
    value.length > 4096 ||
    /[\0\r\n]/.test(value) ||
    continuesProperty.test(value)
  ) {
    throw Error('Invalid property key or value');
  }

  if (PROPERTY_SCHEMA.booleanKeys.has(key)) {
    if (value !== 'true' && value !== 'false') throw Error('Invalid boolean property value');
  } else if (Object.hasOwn(ENUM_SETS, key)) {
    if (!ENUM_SETS[key].has(value)) throw Error('Invalid choice property value');
  } else if (Object.hasOwn(PROPERTY_SCHEMA.intRanges, key)) {
    const [min, max] = PROPERTY_SCHEMA.intRanges[key];
    if (!/^-?\d+$/.test(value)) throw Error('Invalid integer property value');
    const num = Number(value);
    if (!Number.isSafeInteger(num) || num < min || num > max) {
      throw Error('Integer property value is outside supported range');
    }
  } else if (key === 'level-name') {
    if (!value || value.length > 128 || /[\\/:]/.test(value) || value === '.' || value === '..') {
      throw Error('level-name must be a single safe folder name without path separators');
    }
  }
}

export async function updateProperty(file, key, value, recordChange) {
  validatePropertyValue(key, value);
  const { contents } = await readPropertyFile(file);
  const original = contents.toString('utf8');
  if (!Buffer.from(original).equals(contents)) throw Error('Expected valid UTF-8 in the property file');
  const property = findSimpleProperty(original, key);
  if (!property) throw Error('Property must exist exactly once in a simple key=value form');
  const rows = original.split(/(\r\n|\n|\r)/);
  rows[property.index] = property.prefix + value;
  return replacePropertyFile(file, contents, Buffer.from(rows.join('')), recordChange);
}
