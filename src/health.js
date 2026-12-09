const MAX_TICK_AGE_MS = 120_000;
const MAX_STARTUP_MS = 120_000;

/** Classify only observations supplied by the lifecycle manager; never probe or mutate a server. */
export function assessServerHealth({ state, started, processUsage, tickMetrics }, now = Date.now()) {
  if (!Number.isFinite(now)) throw Object.assign(new Error('Invalid observation time'), { code: 'INVALID_ARGUMENT' });
  if (state === 'crashed') return { status: 'critical', reasons: ['SERVER_CRASHED'] };
  if (state === 'stopped') return { status: 'stopped', reasons: [] };
  if (state === 'stopping') return { status: 'stopping', reasons: [] };
  if (state === 'starting') {
    const startedAt = typeof started === 'string' ? Date.parse(started) : NaN;
    if (Number.isFinite(startedAt) && startedAt <= now && now - startedAt > MAX_STARTUP_MS) {
      return { status: 'degraded', reasons: ['STARTUP_DELAYED'] };
    }
    return { status: 'starting', reasons: [] };
  }
  if (state !== 'running') return { status: 'unknown', reasons: ['LIFECYCLE_UNAVAILABLE'] };
  if (!processUsage || !Number.isSafeInteger(processUsage.pid) || processUsage.pid <= 0 ||
      !Number.isFinite(processUsage.cpu) || processUsage.cpu < 0 ||
      !Number.isFinite(processUsage.memory) || processUsage.memory < 0) {
    return { status: 'unknown', reasons: ['PROCESS_METRICS_UNAVAILABLE'] };
  }
  const measuredAt = tickMetrics?.measuredAt;
  if (tickMetrics?.status !== 'ready' || !Number.isFinite(measuredAt) || measuredAt > now ||
      !Number.isFinite(tickMetrics.tps1m) || tickMetrics.tps1m < 0 || tickMetrics.tps1m > 25 ||
      (tickMetrics.p95Mspt1m !== undefined && (!Number.isFinite(tickMetrics.p95Mspt1m) || tickMetrics.p95Mspt1m < 0))) {
    return { status: 'unknown', reasons: ['TICK_METRICS_UNAVAILABLE'] };
  }
  if (now - measuredAt > MAX_TICK_AGE_MS) return { status: 'unknown', reasons: ['TICK_METRICS_STALE'] };
  const reasons = [];
  if (tickMetrics.tps1m < 18) reasons.push('LOW_TPS');
  if (Number.isFinite(tickMetrics.p95Mspt1m) && tickMetrics.p95Mspt1m > 50) reasons.push('HIGH_P95_MSPT');
  return { status: reasons.length ? 'degraded' : 'healthy', reasons };
}
