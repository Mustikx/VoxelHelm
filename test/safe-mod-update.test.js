import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSandboxCloneService } from '../src/sandbox-clone.js';
import { createBootReceiptRegistry } from '../src/isolated-runtime.js';
import { createSafeModUpdatePipeline } from '../src/safe-mod-update.js';
import { verifyBackup } from '../src/backup.js';

const admin = { id: 'owner', grants: [{ role: 'administrator', serverId: 'srv-upd' }] };

function fabricJar(metadata) {
  const name = Buffer.from('fabric.mod.json'), body = Buffer.from(JSON.stringify(metadata));
  const local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(body.length, 22); local.writeUInt16LE(name.length, 26);
  central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(body.length, 20); central.writeUInt32LE(body.length, 24); central.writeUInt16LE(name.length, 28);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + name.length, 12); end.writeUInt32LE(30 + name.length + body.length, 16);
  return Buffer.concat([local, name, body, central, name, end]);
}

test('SafeModUpdatePipeline checks compatible updates, stages in sandbox, verifies boot, creates pre-deploy backup, deploys, and rolls back', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-safeupd-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const serverRoot = path.join(root, 'prod');
  const sandboxRoot = path.join(root, 'clones');
  const revisionRoot = path.join(root, 'revisions');
  const candidateRoot = path.join(root, 'candidates');
  const stateRoot = path.join(root, 'state');
  const backupRoot = path.join(root, 'backups');
  await Promise.all([
    fs.mkdir(path.join(serverRoot, 'mods'), { recursive: true }),
    fs.mkdir(sandboxRoot),
    fs.mkdir(revisionRoot),
    fs.mkdir(candidateRoot),
    fs.mkdir(stateRoot, { mode: 0o700 }),
    fs.mkdir(backupRoot),
  ]);

  const oldJar = fabricJar({ id: 'lithium', version: '0.13.0' });
  const newJar = fabricJar({ id: 'lithium', version: '0.14.0' });
  const oldSha512 = createHash('sha512').update(oldJar).digest('hex');
  const newSha512 = createHash('sha512').update(newJar).digest('hex');

  await fs.writeFile(path.join(serverRoot, 'server.jar'), 'server-jar');
  await fs.writeFile(path.join(serverRoot, 'mods', 'lithium.jar'), oldJar);

  const resolvePrincipal = async () => admin;
  const resolveRoots = async () => ({ serverRoot, productionRoot: serverRoot, sandboxRoot, revisionRoot, candidateRoot, stateRoot, backupRoot });

  const clone = createSandboxCloneService({ resolveRoots: async () => ({ serverRoot, sandboxRoot }), resolvePrincipal });
  await clone({ principal: admin, serverId: 'srv-upd', serverJar: 'server.jar', cloneName: 'base' });

  const mockFetch = async (url) => {
    const u = String(url);
    if (u === `https://api.modrinth.com/v2/version_file/${oldSha512}?algorithm=sha512`) {
      return new Response(JSON.stringify({
        project_id: 'LITH1234',
        version_number: '0.13.0',
        loaders: ['fabric'],
        game_versions: ['1.21.4'],
        files: [{ hashes: { sha512: oldSha512 } }],
      }));
    }
    if (u.startsWith('https://api.modrinth.com/v2/project/LITH1234/version')) {
      return new Response(JSON.stringify([
        {
          id: 'VER14000',
          project_id: 'LITH1234',
          version_number: '0.14.0',
          status: 'listed',
          loaders: ['fabric'],
          game_versions: ['1.21.4'],
          files: [{ filename: 'lithium-0.14.0.jar', url: 'https://cdn.modrinth.com/data/LITH1234/versions/VER14000/lithium-0.14.0.jar', size: newJar.length, hashes: { sha512: newSha512 } }],
        },
      ]));
    }
    if (u === 'https://api.modrinth.com/v2/version/VER14000') {
      return new Response(JSON.stringify({
        id: 'VER14000',
        project_id: 'LITH1234',
        version_number: '0.14.0',
        status: 'listed',
        loaders: ['fabric'],
        game_versions: ['1.21.4'],
        files: [{ filename: 'lithium-0.14.0.jar', url: 'https://cdn.modrinth.com/data/LITH1234/versions/VER14000/lithium-0.14.0.jar', size: newJar.length, hashes: { sha512: newSha512 } }],
      }));
    }
    if (u === 'https://cdn.modrinth.com/data/LITH1234/versions/VER14000/lithium-0.14.0.jar') {
      return new Response(newJar, { status: 200 });
    }
    throw Error('Unexpected URL: ' + u);
  };

  let bootShouldPass = true;
  const registry = createBootReceiptRegistry();
  const pipeline = createSafeModUpdatePipeline({
    resolveRoots,
    resolvePrincipal,
    serverStopped: async () => true,
    fetcher: mockFetch,
    receiptRegistry: registry,
    runInVerifiedSandbox: async ({ revisionDigest }) =>
      bootShouldPass
        ? { status: 'ready', ready: true, processRunning: true, revisionDigest }
        : { status: 'crashed', ready: false, processRunning: false, revisionDigest },
  });

  // 1. Check compatible updates
  const checked = await pipeline.checkCompatibleUpdates({
    principal: admin,
    serverId: 'srv-upd',
    cloneName: 'base',
    minecraft: '1.21.4',
    allowNetwork: true,
  });
  assert.equal(checked.updates.length, 1);
  assert.equal(checked.updates[0].versionNumber, '0.14.0');

  // 2. Boot failure must refuse receipt & leave production untouched
  bootShouldPass = false;
  const failedStage = await pipeline.stageAndVerifyUpdate({
    principal: admin,
    serverId: 'srv-upd',
    cloneName: 'base',
    revisionName: 'upd-fail',
    targetName: 'lithium.jar',
    minecraft: '1.21.4',
    updateCandidate: checked.updates[0],
    allowNetwork: true,
    confirmed: true,
  });
  assert.equal(failedStage.status, 'verification_failed');
  assert.equal(failedStage.receipt, null);
  assert.deepEqual(await fs.readFile(path.join(serverRoot, 'mods', 'lithium.jar')), oldJar);

  // 3. Verified boot issues receipt and deploys with verified pre-deploy backup
  bootShouldPass = true;
  const okStage = await pipeline.stageAndVerifyUpdate({
    principal: admin,
    serverId: 'srv-upd',
    cloneName: 'base',
    revisionName: 'upd-ok',
    targetName: 'lithium.jar',
    minecraft: '1.21.4',
    updateCandidate: checked.updates[0],
    allowNetwork: true,
    confirmed: true,
  });
  assert.equal(okStage.status, 'verified');
  assert.ok(okStage.receipt.verificationId);

  const deployed = await pipeline.deployVerifiedUpdate({
    principal: admin,
    serverId: 'srv-upd',
    revisionName: 'upd-ok',
    verificationId: okStage.receipt.verificationId,
    confirmed: true,
  });
  assert.ok(deployed.applied.backupSnapshot);
  const backupCheck = await verifyBackup(path.join(backupRoot, deployed.applied.backupSnapshot));
  assert.equal(backupCheck.verified, true);
  assert.deepEqual(await fs.readFile(path.join(serverRoot, 'mods', 'lithium.jar')), newJar);

  // 4. Rollback restores original JAR bytes cleanly
  const rolled = await pipeline.rollback({
    principal: admin,
    serverId: 'srv-upd',
    transactionId: deployed.applied.transactionId,
    confirmed: true,
  });
  assert.equal(rolled.rolledBack, true);
  assert.deepEqual(await fs.readFile(path.join(serverRoot, 'mods', 'lithium.jar')), oldJar);
});
