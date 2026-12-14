import os from 'node:os';

const MIB = 1024 * 1024;
const STEP_MIB = 256;
const MIN_HEAP_MIB = 1024;
function invalid(message) { return Object.assign(new Error(message), { code: 'INVALID_ARGUMENT' }); }
function validBytes(value) { return Number.isSafeInteger(value) && value >= 0; }

/** A point-in-time reading; a JVM started later can see different available memory. */
export function readHardwareMemory() {
  const totalBytes = os.totalmem();
  const freeBytes = os.freemem();
  const rawConstrained = typeof process.constrainedMemory === 'function' ? process.constrainedMemory() : 0;
  // Unconstrained Linux cgroups v2 / libuv can report 0, undefined, or sentinel values > MAX_SAFE_INTEGER.
  const constrained = Number.isSafeInteger(rawConstrained) && rawConstrained > 0 ? rawConstrained : 0;
  const rawAvailable = typeof process.availableMemory === 'function' ? process.availableMemory() : null;
  const available = rawAvailable !== null && Number.isSafeInteger(rawAvailable) && rawAvailable >= 0 ? rawAvailable : null;
  return { totalBytes, freeBytes, constrainedBytes: constrained, availableBytes: available, measuredAt: Date.now() };
}

/** Advisory heap estimate, not a guarantee of capacity or a configuration change. */
export function recommendJvmMemory(workload, memory) {
  if (!workload || typeof workload !== 'object' || Array.isArray(workload)) throw invalid('Invalid workload');
  const { expectedPlayers, modCount } = workload;
  if (!Number.isSafeInteger(expectedPlayers) || expectedPlayers < 0 || expectedPlayers > 10_000 ||
      !Number.isSafeInteger(modCount) || modCount < 0 || modCount > 10_000) throw invalid('Invalid workload counts');
  if (!memory || !validBytes(memory.totalBytes) || memory.totalBytes === 0 || !validBytes(memory.freeBytes) ||
      !validBytes(memory.constrainedBytes) || (memory.availableBytes !== null && !validBytes(memory.availableBytes)) ||
      !Number.isSafeInteger(memory.measuredAt) || memory.measuredAt < 0) throw invalid('Invalid memory sample');
  const physicalTotalMiB = Math.floor(memory.totalBytes / MIB);
  const systemFreeMiB = Math.floor(memory.freeBytes / MIB);
  const processLimitMiB = memory.constrainedBytes > 0 ? Math.floor(memory.constrainedBytes / MIB) : null;
  const processAvailableMiB = memory.availableBytes === null ? null : Math.floor(memory.availableBytes / MIB);
  const effectiveTotalMiB = Math.min(physicalTotalMiB, processLimitMiB ?? physicalTotalMiB);
  const effectiveFreeMiB = Math.min(systemFreeMiB, processAvailableMiB ?? systemFreeMiB, effectiveTotalMiB);
  const reserveMiB = Math.max(1024, Math.ceil(effectiveTotalMiB * 0.15));
  // Leave 20% of remaining headroom for JVM native memory in addition to the OS reserve.
  const maxHeapBudgetMiB = Math.max(0, Math.floor(Math.max(0, effectiveFreeMiB - reserveMiB) * 0.8 / STEP_MIB) * STEP_MIB);
  const desiredMiB = Math.ceil((1024 + expectedPlayers * 32 + modCount * 32) / STEP_MIB) * STEP_MIB;
  const heapMiB = maxHeapBudgetMiB >= MIN_HEAP_MIB ? Math.min(maxHeapBudgetMiB, desiredMiB) : null;
  const initialMiB = heapMiB === null ? null : Math.max(512, Math.floor(heapMiB / 2 / STEP_MIB) * STEP_MIB);
  return {
    status: heapMiB === null ? 'insufficient-headroom' : heapMiB < desiredMiB ? 'constrained' : 'recommended',
    expectedPlayers, modCount, desiredMiB, initialHeapMiB: initialMiB, maximumHeapMiB: heapMiB,
    suggestedArgs: heapMiB === null ? [] : [`-Xms${initialMiB}M`, `-Xmx${heapMiB}M`],
    memory: { physicalTotalMiB, systemFreeMiB, processLimitMiB, processAvailableMiB, effectiveTotalMiB, effectiveFreeMiB, reserveMiB, maxHeapBudgetMiB, measuredAt: memory.measuredAt },
  };
}
