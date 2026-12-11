import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promises as fs, constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { verifyRevision } from './revision-integrity.js';
import { inspectServer } from './inspect.js';
import { redact } from './doctor.js';

const execute = promisify(execFile);
const fail = (code, message) => { throw Object.assign(Error(message), { code }); };
const SAFE_IMMUTABLE_IMAGE = /^[a-z0-9][a-z0-9._\/-]{1,120}(?::[a-zA-Z0-9._-]{1,64})?@sha256:[a-f0-9]{64}$/;
export const DEFAULT_ISOLATED_IMAGE = 'eclipse-temurin:21-jre-alpine@sha256:20f48e2112a6c7b5c9f3f87ef9703c8f882124b698ad830c025f6d6c31f92a11';

async function hashExecutable(filePath) {
  const st = await fs.lstat(filePath);
  if (st.isSymbolicLink() || !st.isFile() || st.size === 0 || st.size > 512 * 1024 * 1024) {
    fail('INVALID_CONFIG', 'Runtime executable must be a regular non-symlink binary');
  }
  const handle = await fs.open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const hash = createHash('sha256');
    const buf = Buffer.allocUnsafe(64 * 1024);
    for (;;) {
      const { bytesRead } = await handle.read(buf, 0, buf.length, null);
      if (!bytesRead) break;
      hash.update(buf.subarray(0, bytesRead));
    }
    return hash.digest('hex');
  } finally {
    await handle.close();
  }
}

export async function probeIsolatedRuntime({ runtimePath = '', expectedRuntimeSha256 = '', runner = execute } = {}) {
  if (expectedRuntimeSha256 && !/^[a-f0-9]{64}$/.test(expectedRuntimeSha256)) {
    fail('INVALID_ARGUMENT', 'expectedRuntimeSha256 must be a lowercase 64-char hex SHA-256 digest');
  }
  const candidates = runtimePath
    ? [runtimePath]
    : process.platform === 'win32'
    ? ['C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe']
    : ['/usr/bin/docker', '/usr/local/bin/docker', '/usr/bin/podman'];

  for (const candidate of candidates) {
    if (!path.isAbsolute(candidate) || /\.(?:cmd|bat)$/i.test(candidate)) continue;
    try {
      const runtimeSha256 = await hashExecutable(candidate);
      if (expectedRuntimeSha256 && runtimeSha256 !== expectedRuntimeSha256) {
        return {
          available: false,
          runtimeKind: null,
          runtimePath: candidate,
          runtimeSha256,
          reason: 'RUNTIME_HASH_MISMATCH',
        };
      }
      const env = process.platform === 'win32' && process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {};
      const { stdout } = await runner(candidate, ['version', '--format', '{{.Client.Version}}'], {
        shell: false,
        timeout: 5000,
        windowsHide: true,
        env,
      });
      return {
        available: true,
        runtimeKind: path.basename(candidate).toLowerCase().includes('podman') ? 'podman' : 'docker',
        runtimePath: candidate,
        runtimeSha256,
        version: String(stdout || '').trim(),
      };
    } catch {
      // Try next candidate
    }
  }
  return {
    available: false,
    runtimeKind: null,
    runtimePath: null,
    runtimeSha256: null,
    reason: 'ISOLATED_RUNTIME_UNAVAILABLE',
  };
}

async function copyVerifiedJar(srcPath, dstPath, expectedSize, expectedSha256) {
  const handle = await fs.open(srcPath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  const hash = createHash('sha256');
  let out;
  let size = 0;
  try {
    out = await fs.open(dstPath, 'wx', 0o600);
    const buf = Buffer.allocUnsafe(64 * 1024);
    for (;;) {
      const { bytesRead } = await handle.read(buf, 0, buf.length, null);
      if (!bytesRead) break;
      size += bytesRead;
      if (size > expectedSize) fail('REVISION_CHANGED', 'Source file grew during copy');
      hash.update(buf.subarray(0, bytesRead));
      let offset = 0;
      while (offset < bytesRead) {
        const w = await out.write(buf, offset, bytesRead - offset, null);
        if (!w.bytesWritten) fail('IO_ERROR', 'Trial workspace write failed');
        offset += w.bytesWritten;
      }
    }
    await out.sync();
    const digest = hash.digest('hex');
    if (size !== expectedSize || digest !== expectedSha256) {
      fail('REVISION_CHANGED', 'Source file hash mismatch during trial copy');
    }
  } finally {
    await out?.close();
    await handle.close();
  }
}

async function prepareSubsetTrialWorkspace({ sourceDir, verified, mods, signal }) {
  if (!Array.isArray(mods) || mods.length > 256) {
    fail('INVALID_ARGUMENT', 'Invalid mod subset specification');
  }
  for (const m of mods) {
    if (typeof m !== 'string' || !m || m.length > 256 || /[<>:"/\\|?*\x00-\x1f]/.test(m) || m.includes('..')) {
      fail('INVALID_ARGUMENT', 'Unsafe mod subset identifier');
    }
  }
  const inspected = await inspectServer(sourceDir, { offline: true });
  const itemsById = new Map();
  const itemsByFile = new Map();
  for (const item of inspected.items || []) {
    if (!item?.file) continue;
    itemsByFile.set(item.file.toLowerCase(), item);
    if (item.meta?.id && !item.meta.nestedIn) {
      itemsById.set(String(item.meta.id).toLowerCase(), item);
    }
  }

  const chosenFiles = new Set();
  for (const idOrFile of mods) {
    const key = idOrFile.toLowerCase();
    const matched = itemsById.get(key) || itemsByFile.get(key);
    if (!matched) {
      fail('INVALID_ARGUMENT', `Requested isolation mod "${idOrFile}" not found in artifact inventory`);
    }
    chosenFiles.add(matched.file);
  }

  const trialSrv = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-iso-srv-'));
  try {
    await fs.mkdir(path.join(trialSrv, 'mods'), { mode: 0o700 });
    const manifestFiles = [];
    const srvEntry = verified.files.find((f) => f.path === verified.serverJar);
    if (!srvEntry) fail('INVALID_REVISION', 'Server JAR missing from verified source');
    await copyVerifiedJar(
      path.join(sourceDir, srvEntry.path),
      path.join(trialSrv, srvEntry.path),
      srvEntry.size,
      srvEntry.sha256
    );
    manifestFiles.push(srvEntry);

    for (const modFile of [...chosenFiles].sort()) {
      const rel = `mods/${modFile}`;
      const entry = verified.files.find((f) => f.path.toLowerCase() === rel.toLowerCase());
      if (!entry) fail('INVALID_REVISION', `Mod entry ${rel} missing from verified source manifest`);
      await copyVerifiedJar(
        path.join(sourceDir, ...entry.path.split('/')),
        path.join(trialSrv, ...entry.path.split('/')),
        entry.size,
        entry.sha256
      );
      manifestFiles.push(entry);
    }

    await fs.writeFile(
      path.join(trialSrv, 'sandbox-manifest.json'),
      JSON.stringify({ version: 1, serverJar: verified.serverJar, files: manifestFiles }),
      { flag: 'wx', mode: 0o600, flush: true }
    );
    const verifiedTrial = await verifyRevision(trialSrv, { signal });
    return {
      trialSrv,
      testedMods: [...mods],
      testedFiles: verifiedTrial.files.map((f) => f.path),
    };
  } catch (err) {
    await fs.rm(trialSrv, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

/**
 * Hardened isolated container boot runner for untrusted Minecraft revisions.
 * NEVER falls back to running untrusted mods directly on the host.
 * Requires explicit recorded EULA acceptance and immutable digest-pinned images.
 */
export function createContainerBootRunner({
  runtimePath,
  expectedRuntimeSha256 = '',
  image = DEFAULT_ISOLATED_IMAGE,
  resolveRevisionDir,
  resolveArtifactDir,
  spawner = spawn,
  runner = execute,
  memoryLimit = '1536m',
  cpuLimit = '2',
  pidsLimit = 256,
  timeoutMs = 90_000,
} = {}) {
  if (typeof resolveRevisionDir !== 'function' && typeof resolveArtifactDir !== 'function') {
    fail('INVALID_ARGUMENT', 'resolveRevisionDir or resolveArtifactDir is required');
  }
  if (!SAFE_IMMUTABLE_IMAGE.test(image)) fail('INVALID_ARGUMENT', 'Container image must use an immutable @sha256:<digest> reference');

  return async function runInVerifiedSandbox({
    serverId,
    revisionId,
    artifactKind = 'revision',
    revisionDigest,
    mods,
    eulaAccepted,
    eulaAcceptedBy,
    eulaAcceptedAt,
    signal,
  } = {}) {
    if (signal?.aborted) fail('CANCELLED', 'Isolated boot cancelled before start');
    if (eulaAccepted !== true) {
      fail('EULA_REQUIRED', 'Explicit user acceptance of the Minecraft EULA is required before isolated execution');
    }
    if (!['revision', 'clone'].includes(artifactKind)) {
      fail('INVALID_ARGUMENT', 'artifactKind must be revision or clone');
    }
    const recordedEula = {
      accepted: true,
      acceptedBy: typeof eulaAcceptedBy === 'string' && eulaAcceptedBy.trim() ? eulaAcceptedBy.trim().slice(0, 128) : 'explicit-user',
      acceptedAt: typeof eulaAcceptedAt === 'string' && !Number.isNaN(Date.parse(eulaAcceptedAt)) ? eulaAcceptedAt : new Date().toISOString(),
    };

    const probed = await probeIsolatedRuntime({ runtimePath, expectedRuntimeSha256, runner });
    if (!probed.available) {
      fail(probed.reason === 'RUNTIME_HASH_MISMATCH' ? 'RUNTIME_HASH_MISMATCH' : 'ISOLATED_RUNTIME_UNAVAILABLE', 'No verified container runtime is available; refusing host fallback');
    }

    const revDir = typeof resolveArtifactDir === 'function'
      ? await resolveArtifactDir({ serverId, artifactKind, artifactId: revisionId })
      : await resolveRevisionDir(serverId, revisionId);
    const verified = await verifyRevision(revDir, { signal });
    if (verified.revisionDigest !== revisionDigest) {
      fail('REVISION_CHANGED', 'Revision digest mismatch before isolated boot');
    }

    let trialWorkspace = null;
    const scratchWork = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-boot-work-'));
    const containerName = `vh-boot-${randomUUID().slice(0, 12)}`;
    const env = process.platform === 'win32' && process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {};

    try {
      if (mods !== undefined) {
        trialWorkspace = await prepareSubsetTrialWorkspace({ sourceDir: revDir, verified, mods, signal });
      }
      const mountSrvDir = trialWorkspace ? trialWorkspace.trialSrv : revDir;

      await fs.writeFile(path.join(scratchWork, 'eula.txt'), `# Explicit user acceptance by ${recordedEula.acceptedBy} at ${recordedEula.acceptedAt}\neula=true\n`, 'utf8');
      await fs.writeFile(path.join(scratchWork, '.vh-eula-acceptance.json'), JSON.stringify(recordedEula), { mode: 0o600 });
      await fs.writeFile(
        path.join(scratchWork, 'server.properties'),
        'online-mode=false\nlevel-type=flat\nview-distance=2\nspawn-npcs=false\nspawn-animals=false\n',
        'utf8'
      );

      const modsSubdir = path.join(mountSrvDir, 'mods');
      const hasModsSubdir = await fs.lstat(modsSubdir).then((st) => st.isDirectory() && !st.isSymbolicLink()).catch(() => false);
      if (hasModsSubdir) {
        await fs.mkdir(path.join(scratchWork, 'mods'), { mode: 0o755 });
      }
      const args = [
        'run',
        '--rm',
        '--name', containerName,
        '--network=none',
        '--read-only',
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges',
        '--user=65534:65534',
        `--pids-limit=${pidsLimit}`,
        `--memory=${memoryLimit}`,
        `--cpus=${cpuLimit}`,
        '--tmpfs', '/tmp:rw,noexec,nosuid,size=128m',
        '-v', `${mountSrvDir}:/srv:ro`,
        '-v', `${scratchWork}:/work:rw`,
        ...(hasModsSubdir ? ['-v', `${modsSubdir}:/work/mods:ro`] : []),
        '-w', '/work',
        image,
        'java', '-Xms256M', '-Xmx1024M', '-jar', `/srv/${verified.serverJar}`, 'nogui',
      ];

      let readyWhileAlive = false;
      let excerpt = '';
      let exited = false;
      let exitCode = null;
      let exitSignal = null;
      let timedOut = false;
      let aborted = false;

      await new Promise((resolve, reject) => {
        const proc = spawner(probed.runtimePath, args, {
          stdio: ['pipe', 'pipe', 'pipe'],
          shell: false,
          windowsHide: true,
          env,
        });

        const cleanupContainer = () => {
          runner(probed.runtimePath, ['rm', '-f', containerName], { shell: false, timeout: 5000, windowsHide: true, env }).catch(() => {});
          try { proc.kill('SIGKILL'); } catch {}
        };

        const runTimer = setTimeout(() => {
          timedOut = true;
          cleanupContainer();
        }, timeoutMs);
        runTimer.unref?.();

        const onAbort = () => {
          aborted = true;
          cleanupContainer();
        };
        signal?.addEventListener('abort', onAbort, { once: true });

        const onChunk = (buf) => {
          const text = redact(buf.toString('utf8'));
          excerpt = (excerpt + text).slice(-8192);
          if (!exited && !readyWhileAlive && /Done \([^)]+\)!|For help, type|Listening on /i.test(excerpt)) {
            readyWhileAlive = true;
            try { proc.stdin?.write('stop\n'); } catch {}
            setTimeout(() => {
              if (!exited) {
                runner(probed.runtimePath, ['stop', '--time', '5', containerName], { shell: false, timeout: 8000, windowsHide: true, env }).catch(() => {});
              }
            }, 2500).unref?.();
          }
        };

        proc.stdout?.on('data', onChunk);
        proc.stderr?.on('data', onChunk);
        proc.once('error', (err) => {
          clearTimeout(runTimer);
          signal?.removeEventListener('abort', onAbort);
          cleanupContainer();
          reject(err);
        });
        proc.once('exit', (code, sig) => {
          clearTimeout(runTimer);
          exited = true;
          exitCode = code;
          exitSignal = sig || null;
          signal?.removeEventListener('abort', onAbort);
          resolve();
        });
      });

      const postVerify = await verifyRevision(revDir, { signal }).catch(() => null);
      if (!postVerify || postVerify.revisionDigest !== revisionDigest) {
        fail('REVISION_CHANGED', 'Revision digest drifted during isolated boot');
      }

      if (aborted) fail('CANCELLED', 'Isolated boot cancelled');

      const shutdownVerified = Boolean(readyWhileAlive && !timedOut && exitCode === 0 && !exitSignal);
      if (shutdownVerified) {
        return {
          status: 'ready',
          ready: true,
          processRunning: !exited,
          exited,
          shutdownVerified: true,
          exitCode: 0,
          isolated: true,
          eulaRecorded: true,
          eulaAcceptedBy: recordedEula.acceptedBy,
          eulaAcceptedAt: recordedEula.acceptedAt,
          revisionDigest: postVerify.revisionDigest,
          runtimeKind: probed.runtimeKind,
          runtimeSha256: probed.runtimeSha256,
          image,
          testedMods: trialWorkspace ? trialWorkspace.testedMods : undefined,
          testedFiles: trialWorkspace ? trialWorkspace.testedFiles : verified.files.map((f) => f.path),
          diagnosticExcerpt: excerpt,
        };
      }

      return {
        status: timedOut ? 'timeout' : 'crashed',
        ready: false,
        processRunning: !exited,
        exited,
        shutdownVerified: false,
        exitCode,
        exitSignal,
        isolated: true,
        eulaRecorded: true,
        revisionDigest: postVerify.revisionDigest,
        runtimeKind: probed.runtimeKind,
        runtimeSha256: probed.runtimeSha256,
        image,
        testedMods: trialWorkspace ? trialWorkspace.testedMods : undefined,
        testedFiles: trialWorkspace ? trialWorkspace.testedFiles : verified.files.map((f) => f.path),
        diagnosticExcerpt: excerpt,
      };
    } finally {
      await fs.rm(scratchWork, { recursive: true, force: true }).catch(() => {});
      if (trialWorkspace?.trialSrv) {
        await fs.rm(trialWorkspace.trialSrv, { recursive: true, force: true }).catch(() => {});
      }
    }
  };
}

/**
 * Trusted HMAC-bound boot receipt registry.
 * Receipts can ONLY be issued from a verified isolated boot outcome.
 */
export function createBootReceiptRegistry({ secret = randomBytes(32), ttlMs = 15 * 60 * 1000, clock = Date.now } = {}) {
  const keyBuf = Buffer.isBuffer(secret) ? secret : Buffer.from(String(secret), 'utf8');
  if (keyBuf.length < 16) fail('INVALID_ARGUMENT', 'Receipt signing secret must be at least 16 bytes');
  const receipts = new Map();

  function signPayload(payload) {
    const body = JSON.stringify({
      verificationId: payload.verificationId,
      serverId: payload.serverId,
      revisionName: payload.revisionName,
      revisionDigest: payload.revisionDigest,
      isolated: true,
      status: 'verified',
      expiresAt: payload.expiresAt,
    });
    return createHmac('sha256', keyBuf).update(body).digest('hex');
  }

  return {
    issue({ serverId, revisionName, revisionDigest, verificationResult, runtimeKind = 'container' } = {}) {
      if (
        !verificationResult ||
        verificationResult.status !== 'verified' ||
        verificationResult.revisionDigest !== revisionDigest ||
        verificationResult.isolated === false
      ) {
        fail('VERIFICATION_REQUIRED', 'Cannot issue boot receipt without verified isolated boot result');
      }
      const now = clock();
      const verificationId = randomUUID();
      const payload = {
        verificationId,
        serverId,
        revisionName,
        revisionDigest,
        status: 'verified',
        isolated: true,
        runtimeKind,
        issuedAt: now,
        expiresAt: now + ttlMs,
      };
      payload.signature = signPayload(payload);
      receipts.set(verificationId, payload);
      while (receipts.size > 256) receipts.delete(receipts.keys().next().value);
      return structuredClone(payload);
    },

    async resolveVerification({ serverId, revisionName, revisionDigest, verificationId } = {}) {
      const record = receipts.get(verificationId);
      if (!record) return null;
      const expectedSig = Buffer.from(signPayload(record), 'hex');
      const actualSig = Buffer.from(String(record.signature || ''), 'hex');
      if (expectedSig.length !== actualSig.length || !timingSafeEqual(expectedSig, actualSig)) {
        return null;
      }
      if (record.serverId !== serverId || record.revisionName !== revisionName || record.revisionDigest !== revisionDigest) {
        return null;
      }
      if (record.expiresAt <= clock()) return null;
      return structuredClone(record);
    },
  };
}
