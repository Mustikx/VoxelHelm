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

/**
 * Computes an overall weighted 0-100 operational server health score combining
 * lifecycle state, tick TPS/MSPT, host memory pressure, and latest Smart Doctor findings.
 */
export function computeWeightedHealthScore({ state, health, usage, tickMetrics, doctorSummary } = {}) {
  let score = state === 'crashed' ? 20 : state === 'running' ? 100 : 88;
  const factors = [];

  if (health?.status === 'degraded') {
    score -= 20;
    factors.push('health-degraded');
  } else if (health?.status === 'critical') {
    score -= 45;
    factors.push('health-critical');
  }

  if (Number.isFinite(tickMetrics?.tps1m) && tickMetrics.tps1m < 19.5) {
    const tpsPenalty = Math.min(25, Math.round((20 - tickMetrics.tps1m) * 4));
    score -= tpsPenalty;
    if (tpsPenalty > 0) factors.push('tps-drop');
  }

  if (Number.isFinite(tickMetrics?.p95Mspt1m) && tickMetrics.p95Mspt1m > 50) {
    const msptPenalty = Math.min(15, Math.round((tickMetrics.p95Mspt1m - 50) / 5));
    score -= msptPenalty;
    if (msptPenalty > 0) factors.push('mspt-spike');
  }

  const memPct = Number.isFinite(usage?.memUsedPercent) ? usage.memUsedPercent : usage?.ram;
  if (Number.isFinite(memPct) && memPct > 88) {
    score -= 10;
    factors.push('host-ram-pressure');
  }

  if (doctorSummary && Number.isFinite(doctorSummary.score) && doctorSummary.score < 100) {
    const docPenalty = Math.round((100 - doctorSummary.score) * 0.3);
    score -= docPenalty;
    if (docPenalty > 0) factors.push('doctor-findings');
  }

  const bounded = Math.max(0, Math.min(100, Math.round(score)));
  const grade = bounded >= 85 ? 'A' : bounded >= 70 ? 'B' : bounded >= 50 ? 'C' : 'D';
  return { score: bounded, grade, factors };
}
