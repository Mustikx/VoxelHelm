import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { PROPERTY_SCHEMA, findSimpleProperty, readPropertyFile, replacePropertyFile } from './properties.js';

const freshness = 5 * 60_000;
const distanceKeys = ['simulation-distance', 'view-distance'];

export function readTuningHardware() {
  const threads = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  const total = os.totalmem();
  const rawLimit = typeof process.constrainedMemory === 'function' ? process.constrainedMemory() : 0;
  const limit = Number.isSafeInteger(rawLimit) && rawLimit > 0 ? rawLimit : 0;
  if (!Number.isSafeInteger(threads) || threads < 1 || !Number.isSafeInteger(total) || total < 1) return null;
  return { logicalCpus: threads, memoryMiB: Math.floor(Math.min(total, limit || total) / (1024 * 1024)) };
}

export function recommendTuning(text, metrics, now = Date.now(), hardware = null) {
  if (metrics?.status !== 'ready' || !Number.isFinite(metrics.measuredAt) ||
      now < metrics.measuredAt || now - metrics.measuredAt > freshness) return { reason: 'tuningNeedsSample' };
  const { tps1m, medianMspt1m, p95Mspt1m } = metrics;
  if (!Number.isFinite(tps1m) || tps1m < 0 || tps1m > 25 || !Number.isFinite(medianMspt1m) || medianMspt1m < 0 || !Number.isFinite(p95Mspt1m) || p95Mspt1m < medianMspt1m || p95Mspt1m > 3_600_000) {
    return { reason: 'tuningNeedsSample' };
  }
  if (tps1m >= 19.5 || p95Mspt1m < 50) return { reason: 'tuningNoPressure' };
  if (hardware !== null && (!Number.isSafeInteger(hardware.logicalCpus) || hardware.logicalCpus < 1 || !Number.isSafeInteger(hardware.memoryMiB) || hardware.memoryMiB < 1)) return { reason: 'tuningNeedsHardware' };
  const lowCpu = hardware !== null && hardware.logicalCpus <= 2;
  const lowMemory = hardware !== null && hardware.memoryMiB <= 4096;
  const key = lowCpu && medianMspt1m >= 35 ? distanceKeys[0] : lowMemory && medianMspt1m < 55 ? distanceKeys[1] : medianMspt1m >= 45 ? distanceKeys[0] : distanceKeys[1];
  const limit = key === 'simulation-distance' ? 6 : 8;
  const property = findSimpleProperty(text, key);
  if (!property || !/^\d+$/.test(property.value)) return { reason: 'tuningNoSafeChange' };
  const current = Number(property.value);
  if (current <= limit || current > 32) return { reason: 'tuningNoSafeChange' };
  return { key, current, proposed: Math.max(limit, current - 2), property, ...(hardware ? { hardware: { ...hardware }, hardwareSignals: [ ...(lowCpu ? ['LOW_PARALLELISM'] : []), ...(lowMemory ? ['LOW_TOTAL_MEMORY'] : []) ] } : {}) };
}

export async function tuningChange(server, metrics, { approval, record, hardware = readTuningHardware() } = {}) {
  const file = path.join(server, 'server.properties');
  const { contents } = await readPropertyFile(file);
  const text = contents.toString('utf8');
  if (!Buffer.from(text).equals(contents)) return { reason: 'tuningNoSafeChange' };
  if (!hardware) return { reason: 'tuningNeedsHardware' };
  const { property, reason, ...change } = recommendTuning(text, metrics, Date.now(), hardware);
  if (!property) return { reason };
  return previewOrApply(server, contents, text, property, change, ['tuning', metrics.measuredAt, metrics.tps1m, metrics.medianMspt1m, metrics.p95Mspt1m, hardware.logicalCpus, hardware.memoryMiB], { approval, record });
}

async function previewOrApply(server, contents, text, property, change, context, { approval, record }) {
  const ticket = createHash('sha256').update(server).update('\0').update(contents)
    .update(JSON.stringify([context, change.key, change.proposed])).digest('hex');
  if (approval === undefined) return { ...change, ticket };
  if (ticket !== approval) throw Error('The preview is stale; inspect the current recommendation');
  const rows = text.split(/(\r\n|\n|\r)/);
  rows[property.index] = property.prefix + change.proposed;
  const backup = await replacePropertyFile(path.join(server, 'server.properties'), contents, Buffer.from(rows.join('')), record(change.key));
  return { backup };
}

export async function repairDistances(server, { key, approval, record } = {}) {
  const { contents } = await readPropertyFile(path.join(server, 'server.properties'));
  const text = contents.toString('utf8');
  const changes = [];
  if (Buffer.from(text).equals(contents)) {
    for (const distance of distanceKeys) {
      const [min, max] = PROPERTY_SCHEMA.intRanges[distance];
      const property = findSimpleProperty(text, distance);
      if (!property || /\\/.test(property.value)) continue;
      const numeric = /^[+-]?\d+$/.test(property.value) ? Number(property.value) : NaN;
      if (Number.isInteger(numeric) && numeric >= min && numeric <= max) continue;
      const proposed = Number.isSafeInteger(numeric) ? Math.min(max, Math.max(min, numeric)) : 10;
      changes.push({ property, change: { key: distance, current: property.value.slice(0, 100), proposed } });
    }
  }
  if (approval === undefined) {
    return Promise.all(changes.map(({ property, change }) =>
      previewOrApply(server, contents, text, property, change, 'repair', {})));
  }
  const candidate = changes.find(({ change }) => change.key === key);
  if (!candidate) throw Error('The repair no longer applies; inspect the current configuration');
  return previewOrApply(server, contents, text, candidate.property, candidate.change, 'repair', { approval, record });
}
