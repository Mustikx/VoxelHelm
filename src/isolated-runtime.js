import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { verifyRevision } from './revision-integrity.js';
import { redact } from './doctor.js';

const execute = promisify(execFile);
const fail = (code, message) => { throw Object.assign(Error(message), { code }); };
const SAFE_IMAGE = /^[a-z0-9][a-z0-9._\/-]{1,120}:[a-zA-Z0-9._-]{1,64}$/;

export async function probeIsolatedRuntime({ runtimePath = '', runner = execute } = {}) {
  const candidates = runtimePath
    ? [runtimePath]
    : process.platform === 'win32'
    ? ['C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe']
    : ['/usr/bin/docker', '/usr/local/bin/docker', '/usr/bin/podman'];

  for (const candidate of candidates) {
    if (!path.isAbsolute(candidate) || /\.(?:cmd|bat)$/i.test(candidate)) continue;
    try {
      const st = await fs.lstat(candidate);
      if (st.isSymbolicLink() || !st.isFile()) continue;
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
    reason: 'ISOLATED_RUNTIME_UNAVAILABLE',
  };
}

/**
 * Hardened isolated container boot runner for untrusted Minecraft revisions.
 * NEVER falls back to running untrusted mods directly on the host.
 */
export function createContainerBootRunner({
  runtimePath,
  image = 'eclipse-temurin:21-jre-alpine',
  resolveRevisionDir,
  spawner = spawn,
  runner = execute,
  memoryLimit = '1536m',
  cpuLimit = '2',
  pidsLimit = 256,
} = {}) {
  if (typeof resolveRevisionDir !== 'function') fail('INVALID_ARGUMENT', 'resolveRevisionDir is required');
  if (!SAFE_IMAGE.test(image)) fail('INVALID_ARGUMENT', 'Invalid container image tag');

  return async function runInVerifiedSandbox({ serverId, revisionId, revisionDigest, signal } = {}) {
    if (signal?.aborted) fail('CANCELLED', 'Isolated boot cancelled before start');
    const probed = await probeIsolatedRuntime({ runtimePath, runner });
    if (!probed.available) {
      fail('ISOLATED_RUNTIME_UNAVAILABLE', 'No verified container runtime is available; refusing host fallback');
    }

    const revDir = await resolveRevisionDir(serverId, revisionId);
    const verified = await verifyRevision(revDir, { signal });
    if (verified.revisionDigest !== revisionDigest) {
      fail('REVISION_CHANGED', 'Revision digest mismatch before isolated boot');
    }

    const scratchWork = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-boot-work-'));
    const containerName = `vh-boot-${randomUUID().slice(0, 12)}`;
    const env = process.platform === 'win32' && process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {};

    try {
      await fs.writeFile(path.join(scratchWork, 'eula.txt'), 'eula=true\n', 'utf8');
      await fs.writeFile(
        path.join(scratchWork, 'server.properties'),
        'online-mode=false\nlevel-type=flat\nview-distance=2\nspawn-npcs=false\nspawn-animals=false\n',
        'utf8'
      );

      const args = [
        'run',
        '--rm',
        '--name', containerName,
        '--network=none',
        '--read-only',
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges',
        `--pids-limit=${pidsLimit}`,
        `--memory=${memoryLimit}`,
        `--cpus=${cpuLimit}`,
        '--tmpfs', '/tmp:rw,noexec,nosuid,size=128m',
        '-v', `${revDir}:/srv:ro`,
        '-v', `${scratchWork}:/work:rw`,
        '-w', '/work',
        image,
        'java', '-Xms256M', '-Xmx1024M', '-jar', `/srv/${verified.serverJar}`, 'nogui',
      ];

      let ready = false;
      let excerpt = '';
      let exited = false;
      let exitCode = null;

      await new Promise((resolve, reject) => {
        const proc = spawner(probed.runtimePath, args, {
          stdio: ['pipe', 'pipe', 'pipe'],
          shell: false,
          windowsHide: true,
          env,
        });

        const onAbort = () => {
          runner(probed.runtimePath, ['rm', '-f', containerName], { shell: false, timeout: 5000, windowsHide: true, env }).catch(() => {});
          try { proc.kill('SIGKILL'); } catch {}
        };
        signal?.addEventListener('abort', onAbort, { once: true });

        const onChunk = (buf) => {
          const text = redact(buf.toString('utf8'));
          excerpt = (excerpt + text).slice(-8192);
          if (!ready && /Done \([^)]+\)!|For help, type|Listening on /i.test(excerpt)) {
            ready = true;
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
          signal?.removeEventListener('abort', onAbort);
          reject(err);
        });
        proc.once('exit', (code) => {
          exited = true;
          exitCode = code;
          signal?.removeEventListener('abort', onAbort);
          resolve();
        });
      });

      if (ready) {
        return {
          status: 'ready',
          ready: true,
          processRunning: true,
          revisionDigest: verified.revisionDigest,
          runtimeKind: probed.runtimeKind,
          diagnosticExcerpt: excerpt,
        };
      }

      return {
        status: 'crashed',
        ready: false,
        processRunning: false,
        exitCode,
        revisionDigest: verified.revisionDigest,
        runtimeKind: probed.runtimeKind,
        diagnosticExcerpt: excerpt,
      };
    } finally {
      await fs.rm(scratchWork, { recursive: true, force: true }).catch(() => {});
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
      if (!verificationResult || verificationResult.status !== 'verified' || verificationResult.revisionDigest !== revisionDigest) {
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
