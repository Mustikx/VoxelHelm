import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSandboxCloneService } from '../src/sandbox-clone.js';
import { verifyRevision } from '../src/revision-integrity.js';
import { createBootVerification } from '../src/boot-verification.js';
import { probeIsolatedRuntime, createContainerBootRunner, createBootReceiptRegistry } from '../src/isolated-runtime.js';

const operator = { id: 'owner', grants: [{ role: 'operator', serverId: 'srv-boot' }] };

test('probeIsolatedRuntime fails closed without host fallback when Docker/Podman is missing', async () => {
  const probe = await probeIsolatedRuntime({ runtimePath: 'C:\\nonexistent\\docker.exe' });
  assert.equal(probe.available, false);
  assert.equal(probe.reason, 'ISOLATED_RUNTIME_UNAVAILABLE');
});

test('createContainerBootRunner refuses host fallback, enforces hardened container flags, and detects ready vs crashed', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-isoboot-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const serverRoot = path.join(root, 'prod');
  const sandboxRoot = path.join(root, 'revisions');
  const fakeBin = path.join(root, 'docker.exe');
  await Promise.all([fs.mkdir(path.join(serverRoot, 'mods'), { recursive: true }), fs.mkdir(sandboxRoot), fs.writeFile(fakeBin, 'stub')]);
  await fs.writeFile(path.join(serverRoot, 'server.jar'), 'server');

  const clone = createSandboxCloneService({
    resolveRoots: async () => ({ serverRoot, sandboxRoot }),
    resolvePrincipal: async () => operator,
  });
  await clone({ principal: operator, serverId: 'srv-boot', serverJar: 'server.jar', cloneName: 'rev-1' });
  const revDir = path.join(sandboxRoot, 'rev-1');
  const verified = await verifyRevision(revDir);

  // 1. Fail-closed when runtime unavailable (even if revision is valid)
  const unavailRunner = createContainerBootRunner({
    runtimePath: path.join(root, 'missing-docker.exe'),
    resolveRevisionDir: async () => revDir,
  });
  await assert.rejects(
    () => unavailRunner({ serverId: 'srv-boot', revisionId: 'rev-1', revisionDigest: verified.revisionDigest, eulaAccepted: true, eulaAcceptedBy: operator.id }),
    { code: 'ISOLATED_RUNTIME_UNAVAILABLE' }
  );

  // 2. Hardened container args + ready startup detection (controlled spawner)
  let capturedArgs = null;
  let capturedExe = null;
  const mockSpawn = (exe, args) => {
    capturedExe = exe;
    capturedArgs = args;
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.stdin = { write: () => proc.emit('exit', 0) };
    setTimeout(() => proc.stdout.emit('data', Buffer.from('[12:00:00] [Server thread/INFO]: Done (1.23s)! For help, type "help"\n')), 15);
    return proc;
  };
  const mockExec = async () => ({ stdout: '27.0.0\n', stderr: '' });

  const containerRunner = createContainerBootRunner({
    runtimePath: fakeBin,
    resolveRevisionDir: async () => revDir,
    spawner: mockSpawn,
    runner: mockExec,
  });

  const bv = createBootVerification({
    runInVerifiedSandbox: containerRunner,
    resolvePrincipal: async () => operator,
  });

  await assert.rejects(
    () => bv.verify({
      principal: operator,
      serverId: 'srv-boot',
      revisionId: 'rev-1',
      revisionDigest: verified.revisionDigest,
    }),
    { code: 'EULA_REQUIRED' }
  );

  const res = await bv.verify({
    principal: operator,
    serverId: 'srv-boot',
    revisionId: 'rev-1',
    revisionDigest: verified.revisionDigest,
    eulaAccepted: true,
    eulaAcceptedBy: operator.id,
  });

  assert.equal(res.status, 'verified');
  assert.equal(capturedExe, fakeBin);
  assert.ok(capturedArgs.includes('--network=none'));
  assert.ok(capturedArgs.includes('--read-only'));
  assert.ok(capturedArgs.includes('--cap-drop=ALL'));
  assert.ok(capturedArgs.includes('--security-opt=no-new-privileges'));

  // 3. Receipt issuance + tamper rejection
  const registry = createBootReceiptRegistry();
  const receipt = registry.issue({
    serverId: 'srv-boot',
    revisionName: 'rev-1',
    revisionDigest: verified.revisionDigest,
    verificationResult: res,
  });
  assert.ok(await registry.resolveVerification({
    serverId: 'srv-boot',
    revisionName: 'rev-1',
    revisionDigest: verified.revisionDigest,
    verificationId: receipt.verificationId,
  }));
  assert.equal(
    await registry.resolveVerification({
      serverId: 'srv-boot',
      revisionName: 'rev-1',
      revisionDigest: 'f'.repeat(64),
      verificationId: receipt.verificationId,
    }),
    null
  );

  // 4. Crash detection yields inconclusive (never verified)
  const crashRunner = createContainerBootRunner({
    runtimePath: fakeBin,
    resolveRevisionDir: async () => revDir,
    runner: mockExec,
    spawner: () => {
      const proc = new EventEmitter();
      proc.stdout = new EventEmitter();
      proc.stderr = new EventEmitter();
      proc.stdin = { write: () => {} };
      setTimeout(() => {
        proc.stderr.emit('data', Buffer.from('Fatal mod loading error\n'));
        proc.emit('exit', 1);
      }, 15);
      return proc;
    },
  });
  const bvCrash = createBootVerification({ runInVerifiedSandbox: crashRunner, resolvePrincipal: async () => operator });
  const crashed = await bvCrash.verify({
    principal: operator,
    serverId: 'srv-boot',
    revisionId: 'rev-1',
    revisionDigest: verified.revisionDigest,
    eulaAccepted: true,
    eulaAcceptedBy: operator.id,
  });
  assert.equal(crashed.status, 'inconclusive');
});

test('createContainerBootRunner mounts subset /srv/mods at /work/mods:ro so Java loaders in /work discover intended mods', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-isoboot-mods-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const serverRoot = path.join(root, 'prod');
  const sandboxRoot = path.join(root, 'revisions');
  const fakeBin = path.join(root, 'docker.exe');
  await Promise.all([fs.mkdir(path.join(serverRoot, 'mods'), { recursive: true }), fs.mkdir(sandboxRoot), fs.writeFile(fakeBin, 'stub')]);
  await fs.writeFile(path.join(serverRoot, 'server.jar'), 'server');
  await fs.writeFile(path.join(serverRoot, 'mods', 'good.jar'), 'good-mod');
  await fs.writeFile(path.join(serverRoot, 'mods', 'excluded.jar'), 'excluded-mod');

  const clone = createSandboxCloneService({
    resolveRoots: async () => ({ serverRoot, sandboxRoot }),
    resolvePrincipal: async () => operator,
  });
  await clone({ principal: operator, serverId: 'srv-boot', serverJar: 'server.jar', cloneName: 'rev-mods' });
  const revDir = path.join(sandboxRoot, 'rev-mods');
  const verified = await verifyRevision(revDir);

  let capturedModsMount = null;
  let mountedFiles = [];
  const runner = createContainerBootRunner({
    runtimePath: fakeBin,
    resolveRevisionDir: async () => revDir,
    runner: async () => ({ stdout: '27.0.0\n', stderr: '' }),
    spawner: (_exe, args) => {
      capturedModsMount = args.find((a) => typeof a === 'string' && a.endsWith(':/work/mods:ro')) || null;
      const proc = new EventEmitter();
      proc.stdout = new EventEmitter();
      proc.stderr = new EventEmitter();
      proc.stdin = { write: () => proc.emit('exit', 0) };
      setImmediate(async () => {
        if (capturedModsMount) {
          const hostModsDir = capturedModsMount.slice(0, -':/work/mods:ro'.length);
          mountedFiles = await fs.readdir(hostModsDir);
        }
        proc.stdout.emit('data', Buffer.from('[Server] Done (0.5s)! For help\n'));
      });
      return proc;
    },
  });

  const res = await runner({
    serverId: 'srv-boot',
    revisionId: 'rev-mods',
    revisionDigest: verified.revisionDigest,
    mods: ['good.jar'],
    eulaAccepted: true,
    eulaAcceptedBy: operator.id,
  });

  assert.equal(res.ready, true);
  assert.ok(capturedModsMount, 'Expected :/work/mods:ro bind mount in container args');
  assert.deepEqual(mountedFiles, ['good.jar']);
});
