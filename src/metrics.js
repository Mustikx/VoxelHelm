import pidusage from 'pidusage';

export async function getProcessUsage(pid, sampler = pidusage) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    const sample = await sampler(pid);
    if (!Number.isFinite(sample.cpu) || !Number.isFinite(sample.memory)) return null;
    return {cpu: Math.max(0, sample.cpu), memory: Math.max(0, sample.memory), pid};
  } catch {
    return null;
  }
}
