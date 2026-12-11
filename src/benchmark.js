import { randomUUID } from 'node:crypto';
import { requirePermission } from './authorization.js';

const MAX_SAMPLES = 50;
const MAX_AGE_MS = 5 * 60_000, MAX_PROCESS_AGE_MS = 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function fail(code, message) { throw Object.assign(new Error(message), { code }); }
function serverIdValid(id) { return typeof id === 'string' && !!id.trim() && id !== '*' && id.length <= 256; }
function validProcess(item) {
  return Number.isFinite(item.processCpuPercent) && item.processCpuPercent >= 0 && Number.isSafeInteger(item.processRssBytes) && item.processRssBytes >= 0 && Number.isSafeInteger(item.processMeasuredAt) && item.processMeasuredAt >= 0 && item.processMeasuredAt <= item.capturedAt && item.capturedAt - item.processMeasuredAt <= MAX_PROCESS_AGE_MS;
}
function round(value) { const scaled = value * 100; return Number.isFinite(scaled) ? Math.round(scaled) / 100 : null; }
function delta(before, after, lowerIsBetter) {
  return { before, after, absolute: round(after - before), percent: before === 0 ? null : round((after - before) / before * 100), lowerIsBetter };
}

/** Captures only measurements returned by the trusted sampler, never request-provided metrics. */
export function createBenchmarkStore({ readSample, clock = Date.now, initialSamples = [] }) {
  if (typeof readSample !== 'function' || typeof clock !== 'function' || !Array.isArray(initialSamples) || initialSamples.length > MAX_SAMPLES) fail('INVALID_ARGUMENT', 'Invalid benchmark dependencies');
  const samples = new Map();
  for (const item of initialSamples) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || !['capturedAt,id,label,measuredAt,medianMspt1m,p95Mspt1m,serverId,tps1m', 'capturedAt,id,label,measuredAt,medianMspt1m,p95Mspt1m,processCpuPercent,processMeasuredAt,processRssBytes,serverId,tps1m'].includes(Object.keys(item).sort().join(',')) || (Object.hasOwn(item, 'processMeasuredAt') && !validProcess(item)) || !UUID.test(item.id) || samples.has(item.id) || !serverIdValid(item.serverId) || !['baseline', 'after'].includes(item.label) || !Number.isSafeInteger(item.measuredAt) || item.measuredAt < 0 || !Number.isSafeInteger(item.capturedAt) || item.capturedAt < item.measuredAt || item.capturedAt - item.measuredAt > MAX_AGE_MS || !Number.isFinite(item.tps1m) || item.tps1m < 0 || item.tps1m > 25 || !Number.isFinite(item.medianMspt1m) || item.medianMspt1m < 0 || !Number.isFinite(item.p95Mspt1m) || item.p95Mspt1m < item.medianMspt1m || item.p95Mspt1m > 3_600_000) fail('CORRUPT_STATE', 'Invalid benchmark state');
    samples.set(item.id, { ...item });
  }
  return {
    capture(request) {
      if (!request || typeof request !== 'object' || Array.isArray(request)) fail('INVALID_ARGUMENT', 'Invalid benchmark capture');
      const { principal, serverId, label } = request;
      if (!serverIdValid(serverId) || !['baseline', 'after'].includes(label)) fail('INVALID_ARGUMENT', 'Invalid benchmark capture');
      requirePermission(principal, 'server.read', serverId);
      const now = clock(), sample = readSample(serverId);
      if (!Number.isSafeInteger(now) || now < 0) fail('METRICS_UNAVAILABLE', 'Clock unavailable');
      if (!sample || sample.status !== 'ready' || !Number.isSafeInteger(sample.measuredAt) || sample.measuredAt < 0 || sample.measuredAt > now ||
          !Number.isFinite(sample.tps1m) || sample.tps1m < 0 || sample.tps1m > 25 ||
          !Number.isFinite(sample.medianMspt1m) || sample.medianMspt1m < 0 ||
          !Number.isFinite(sample.p95Mspt1m) || sample.p95Mspt1m < sample.medianMspt1m || sample.p95Mspt1m > 3_600_000) {
        fail('METRICS_UNAVAILABLE', 'A complete tick measurement is required');
      }
      if (now - sample.measuredAt > MAX_AGE_MS) fail('METRICS_STALE', 'Tick measurement is stale');
      const item = { id: randomUUID(), serverId, label, measuredAt: sample.measuredAt, capturedAt: now,
        tps1m: sample.tps1m, medianMspt1m: sample.medianMspt1m, p95Mspt1m: sample.p95Mspt1m };
      if (sample.process && validProcess({ ...sample.process, capturedAt: now })) { const { processCpuPercent, processRssBytes, processMeasuredAt } = sample.process; Object.assign(item, { processCpuPercent, processRssBytes, processMeasuredAt }); }
      if (samples.size >= MAX_SAMPLES) samples.delete(samples.keys().next().value);
      samples.set(item.id, item);
      return { ...item };
    },
    compare(request) {
      if (!request || typeof request !== 'object' || Array.isArray(request)) fail('INVALID_ARGUMENT', 'Invalid benchmark comparison');
      const { principal, serverId, baselineId, afterId } = request;
      if (!serverIdValid(serverId) || typeof baselineId !== 'string' || typeof afterId !== 'string') fail('INVALID_ARGUMENT', 'Invalid benchmark comparison');
      requirePermission(principal, 'server.read', serverId);
      const before = samples.get(baselineId), after = samples.get(afterId);
      if (!before || !after || before.serverId !== serverId || after.serverId !== serverId) fail('NOT_FOUND', 'Benchmark sample not found');
      if (before.label !== 'baseline' || after.label !== 'after' || after.measuredAt - before.measuredAt < 60_000) fail('SAMPLE_ORDER', 'Measurements must be at least one minute apart');
      const hasProcess = Object.hasOwn(before, 'processMeasuredAt') && Object.hasOwn(after, 'processMeasuredAt') && after.processMeasuredAt > before.processMeasuredAt;
      return {
        baseline: { ...before }, after: { ...after },
        metrics: { tps1m: delta(before.tps1m, after.tps1m, false), medianMspt1m: delta(before.medianMspt1m, after.medianMspt1m, true), p95Mspt1m: delta(before.p95Mspt1m, after.p95Mspt1m, true), ...(hasProcess ? { processCpuPercent: delta(before.processCpuPercent, after.processCpuPercent, null), processRssBytes: delta(before.processRssBytes, after.processRssBytes, null) } : {}) },
        limitations: ['WORKLOAD_NOT_CONTROLLED', hasProcess ? 'PROCESS_SNAPSHOT_ONLY' : 'TICK_METRICS_ONLY'],
      };
    },
    list({ principal, serverId }) {
      if (!serverIdValid(serverId)) fail('INVALID_ARGUMENT', 'Invalid benchmark scope');
      requirePermission(principal, 'server.read', serverId);
      return [...samples.values()].filter(item => item.serverId === serverId).map(item => ({ ...item })).sort((a, b) => b.capturedAt - a.capturedAt);
    },
    exportTrustedSnapshot() { return [...samples.values()].map(item => ({ ...item })); },
  };
}
