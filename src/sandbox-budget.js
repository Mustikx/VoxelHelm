let held = false;
/** Serializes heavyweight sandbox workloads within this process. */
export function acquireSandboxSlot() {
  if (held) throw Object.assign(new Error('A sandbox workload is already active'), { code: 'BUSY' });
  held = true;
  let released = false;
  return () => { if (!released) { released = true; held = false; } };
}
