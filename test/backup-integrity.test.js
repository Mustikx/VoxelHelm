import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  BACKUP_FORMAT_VERSION,
  BACKUP_MANIFEST_FILE,
  backup,
  listBackups,
  restore,
  verifyBackup,
  verifyCopy,
} from '../src/backup.js';

async function makeTempDir(t, prefix = 'vh-backup-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function createSampleServer(root) {
  await fs.mkdir(path.join(root, 'world', 'region'), { recursive: true });
  await fs.writeFile(path.join(root, 'server.properties'), 'server-port=25565\nmotd=VoxelHelm\n');
  await fs.writeFile(path.join(root, 'world', 'level.dat'), Buffer.from([0x1f, 0x8b, 0x08, 0x00, 1, 2, 3, 4]));
  await fs.writeFile(path.join(root, 'world', 'region', 'r.0.0.mca'), Buffer.from('region-data-0-0'));
}

test('R2.2 #1: normal backup, verifyBackup, verifyCopy, and restore round-trip', async (t) => {
  const root = await makeTempDir(t);
  const src = path.join(root, 'server');
  const snap = path.join(root, 'backup-1');
  const restored = path.join(root, 'restored');
  await fs.mkdir(src);
  await createSampleServer(src);

  const actualSnap = await backup(src, snap);
  assert.equal(actualSnap, await fs.realpath(snap));

  const manifestRaw = await fs.readFile(path.join(actualSnap, BACKUP_MANIFEST_FILE), 'utf8');
  const manifest = JSON.parse(manifestRaw);
  assert.equal(manifest.formatVersion, BACKUP_FORMAT_VERSION);
  assert.equal(manifest.status, 'completed');
  assert.equal(manifest.algorithm, 'SHA-256');
  assert.ok(!Number.isNaN(Date.parse(manifest.createdAt)));
  assert.deepEqual(manifest.directories, ['world', 'world/region']);
  assert.equal(manifest.files.length, 3);
  assert.deepEqual(
    manifest.files.map((f) => f.path),
    ['server.properties', 'world/level.dat', 'world/region/r.0.0.mca']
  );
  for (const entry of manifest.files) {
    assert.match(entry.sha256, /^[0-9a-f]{64}$/);
    assert.ok(Number.isSafeInteger(entry.size) && entry.size > 0);
  }

  assert.deepEqual(await verifyCopy(src, actualSnap), { files: 3, algorithm: 'SHA-256' });

  const verification = await verifyBackup(actualSnap);
  assert.equal(verification.verified, true);
  assert.equal(verification.legacy, false);
  assert.equal(verification.warning, null);
  assert.equal(verification.files, 3);

  const actualRestored = await restore(actualSnap, restored);
  assert.equal(actualRestored, await fs.realpath(restored));
  assert.equal(
    await fs.readFile(path.join(actualRestored, 'server.properties'), 'utf8'),
    'server-port=25565\nmotd=VoxelHelm\n'
  );
  assert.deepEqual(
    await fs.readFile(path.join(actualRestored, 'world', 'level.dat')),
    Buffer.from([0x1f, 0x8b, 0x08, 0x00, 1, 2, 3, 4])
  );
  await assert.rejects(fs.lstat(path.join(actualRestored, BACKUP_MANIFEST_FILE)), { code: 'ENOENT' });
});

test('R2.2 #2: detects post-backup corrupted file and refuses restore without touching destination', async (t) => {
  const root = await makeTempDir(t);
  const src = path.join(root, 'server');
  const snap = path.join(root, 'backup');
  const dest = path.join(root, 'restored');
  await fs.mkdir(src);
  await createSampleServer(src);
  await backup(src, snap);

  await fs.writeFile(path.join(snap, 'world', 'region', 'r.0.0.mca'), Buffer.from('corrupted-bytes'));

  await assert.rejects(verifyBackup(snap), /hash mismatch|size mismatch/);
  await assert.rejects(restore(snap, dest), /hash mismatch|size mismatch/);
  await assert.rejects(fs.lstat(dest), { code: 'ENOENT' });
});

test('R2.2 #3: detects missing file in backup and refuses restore', async (t) => {
  const root = await makeTempDir(t);
  const src = path.join(root, 'server');
  const snap = path.join(root, 'backup');
  const dest = path.join(root, 'restored');
  await fs.mkdir(src);
  await createSampleServer(src);
  await backup(src, snap);

  await fs.rm(path.join(snap, 'world', 'level.dat'));

  await assert.rejects(verifyBackup(snap), /missing file/);
  await assert.rejects(restore(snap, dest), /missing file/);
  await assert.rejects(fs.lstat(dest), { code: 'ENOENT' });
});

test('R2.2 #4: detects extra file and unexpected directory in backup', async (t) => {
  const root = await makeTempDir(t);
  const src = path.join(root, 'server');
  const snap = path.join(root, 'backup');
  const dest = path.join(root, 'restored');
  await fs.mkdir(src);
  await createSampleServer(src);
  await backup(src, snap);

  const extraFile = path.join(snap, 'world', 'injected.txt');
  await fs.writeFile(extraFile, 'surprise');
  await assert.rejects(verifyBackup(snap), /unexpected file/);
  await assert.rejects(restore(snap, dest), /unexpected file/);
  await assert.rejects(fs.lstat(dest), { code: 'ENOENT' });
  await fs.rm(extraFile);

  await fs.mkdir(path.join(snap, 'unexpected-dir'));
  await assert.rejects(verifyBackup(snap), /unexpected directory/);
  await assert.rejects(restore(snap, dest), /unexpected directory/);
  await assert.rejects(fs.lstat(dest), { code: 'ENOENT' });
});

test('R2.2 #5: rejects tampered manifest hashes, traversal paths, case collisions, and incomplete status', async (t) => {
  const root = await makeTempDir(t);
  const src = path.join(root, 'server');
  const snap = path.join(root, 'backup');
  const dest = path.join(root, 'restored');
  await fs.mkdir(src);
  await createSampleServer(src);
  await backup(src, snap);

  const manifestPath = path.join(snap, BACKUP_MANIFEST_FILE);
  const original = JSON.parse(await fs.readFile(manifestPath, 'utf8'));

  // Tampered digest
  const badHash = structuredClone(original);
  badHash.files[0].sha256 = '0'.repeat(64);
  await fs.writeFile(manifestPath, JSON.stringify(badHash));
  await assert.rejects(verifyBackup(snap), /hash mismatch/);
  await assert.rejects(restore(snap, dest), /hash mismatch/);

  // Traversal / invalid POSIX path patterns
  for (const badPath of ['../evil.txt', 'world/../../evil.txt', '/abs.txt', 'C:drive.txt', 'world\\bad.txt', './rel.txt', 'bad\0.txt']) {
    const badPathManifest = structuredClone(original);
    badPathManifest.files.push({ path: badPath, size: 1, sha256: 'a'.repeat(64) });
    await fs.writeFile(manifestPath, JSON.stringify(badPathManifest));
    await assert.rejects(verifyBackup(snap), /Backup manifest is corrupt/);
  }

  // Case-insensitive collision
  const caseCollision = structuredClone(original);
  caseCollision.files.push({ path: 'WORLD/LEVEL.DAT', size: 8, sha256: original.files[1].sha256 });
  await fs.writeFile(manifestPath, JSON.stringify(caseCollision));
  await assert.rejects(verifyBackup(snap), /Backup manifest is corrupt/);

  // Incomplete status
  const incomplete = structuredClone(original);
  incomplete.status = 'incomplete';
  await fs.writeFile(manifestPath, JSON.stringify(incomplete));
  await assert.rejects(verifyBackup(snap), /Backup is incomplete/);
  await assert.rejects(restore(snap, dest), /Backup is incomplete/);

  // verifyCopy compares manifests when both source and destination contain manifest
  await fs.writeFile(manifestPath, JSON.stringify(original));
  const snap2 = path.join(root, 'backup-copy');
  await fs.cp(snap, snap2, { recursive: true });
  await fs.writeFile(path.join(snap2, BACKUP_MANIFEST_FILE), JSON.stringify(badHash));
  await assert.rejects(verifyCopy(snap, snap2), /verification failed/);

  await assert.rejects(fs.lstat(dest), { code: 'ENOENT' });
});

test('R2.2 #6: rejects corrupt manifest JSON and malformed structure cleanly', async (t) => {
  const root = await makeTempDir(t);
  const src = path.join(root, 'server');
  const snap = path.join(root, 'backup');
  const dest = path.join(root, 'restored');
  await fs.mkdir(src);
  await createSampleServer(src);
  await backup(src, snap);

  const manifestPath = path.join(snap, BACKUP_MANIFEST_FILE);
  for (const payload of ['{not-json', '[]', '"string"', JSON.stringify({ formatVersion: 99, status: 'completed' })]) {
    await fs.writeFile(manifestPath, payload);
    await assert.rejects(verifyBackup(snap), /Backup manifest is corrupt/);
    await assert.rejects(restore(snap, dest), /Backup manifest is corrupt/);
  }
  await assert.rejects(fs.lstat(dest), { code: 'ENOENT' });
});

test('R2.2 #7: legacy manifestless backup emits explicit warning, never auto-trusts, requires explicit allowUnverified', async (t) => {
  const root = await makeTempDir(t);
  const legacy = path.join(root, 'legacy-backup');
  const destRejected = path.join(root, 'dest-rejected');
  const destAllowed = path.join(root, 'dest-allowed');
  await fs.mkdir(legacy);
  await createSampleServer(legacy);

  const status = await verifyBackup(legacy);
  assert.equal(status.verified, false);
  assert.equal(status.legacy, true);
  assert.equal(status.warning, 'Legacy backup has no integrity manifest; files could not be verified before restore.');
  assert.equal(status.files, 3);

  await assert.rejects(restore(legacy, destRejected), /Unverified legacy backup requires explicit confirmation/);
  await assert.rejects(fs.lstat(destRejected), { code: 'ENOENT' });

  const warnings = [];
  const restored = await restore(legacy, destAllowed, {
    allowUnverified: true,
    onWarning: (w) => warnings.push(w),
  });
  assert.equal(restored, await fs.realpath(destAllowed));
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].code, 'legacy-unverified-backup');
  assert.match(warnings[0].message, /could not be verified/);
  assert.equal((await verifyBackup(legacy)).verified, false);
});

test('R2.2 #8: rejects symlinks, Windows junctions, and pre-existing root manifest in source', async (t) => {
  const root = await makeTempDir(t);
  const srcWithManifest = path.join(root, 'src-reserved');
  await fs.mkdir(srcWithManifest);
  await fs.writeFile(path.join(srcWithManifest, BACKUP_MANIFEST_FILE), '{}');
  await assert.rejects(backup(srcWithManifest, path.join(root, 'out-reserved')), /Source directory cannot already contain \.voxelhelm-manifest\.json/);

  const srcWithMixedCaseManifest = path.join(root, 'src-reserved-mixed');
  await fs.mkdir(srcWithMixedCaseManifest);
  await fs.writeFile(path.join(srcWithMixedCaseManifest, '.VoxelHelm-Manifest.json'), '{}');
  await assert.rejects(backup(srcWithMixedCaseManifest, path.join(root, 'out-reserved-mixed')), /Source directory cannot already contain \.voxelhelm-manifest\.json/);

  const outside = path.join(root, 'outside');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'secret.txt'), 'secret');

  if (process.platform === 'win32') {
    const juncSrc = path.join(root, 'junc-src');
    await fs.mkdir(juncSrc);
    await fs.symlink(outside, path.join(juncSrc, 'link'), 'junction');
    await assert.rejects(backup(juncSrc, path.join(root, 'junc-backup')), /Symlinks/);
    await assert.rejects(verifyBackup(juncSrc), /Symlinks/);
  } else {
    const symSrc = path.join(root, 'sym-src');
    await fs.mkdir(symSrc);
    await fs.symlink(outside, path.join(symSrc, 'link'), 'dir');
    await assert.rejects(backup(symSrc, path.join(root, 'sym-backup')), /Symlinks/);
    await assert.rejects(verifyBackup(symSrc), /Symlinks/);
  }
});

test('R2.2 #9 & #10: interrupted restore and I/O error during restore clean up staging and leave destination untouched', async (t) => {
  const root = await makeTempDir(t);
  const src = path.join(root, 'server');
  const snap = path.join(root, 'backup');
  const destInterrupted = path.join(root, 'dest-interrupted');
  const destIoErr = path.join(root, 'dest-io-err');
  await fs.mkdir(src);
  await createSampleServer(src);
  await backup(src, snap);

  let copiedCount = 0;
  await assert.rejects(
    restore(snap, destInterrupted, {
      hooks: {
        afterCopyEntry({ type }) {
          if (type === 'file') {
            copiedCount += 1;
            if (copiedCount === 1) {
              throw Error('Simulated crash mid-restore');
            }
          }
        },
      },
    }),
    /Simulated crash mid-restore/
  );
  await assert.rejects(fs.lstat(destInterrupted), { code: 'ENOENT' });

  await assert.rejects(
    restore(snap, destIoErr, {
      hooks: {
        beforePromote() {
          const err = Error('Input/output error');
          err.code = 'EIO';
          throw err;
        },
      },
    }),
    (err) => err.code === 'EIO' && /Restore incomplete/.test(err.message)
  );
  await assert.rejects(fs.lstat(destIoErr), { code: 'ENOENT' });

  const rootEntries = await fs.readdir(root);
  assert.ok(!rootEntries.some((name) => name.startsWith('.vh-restore-staging-')));
});

test('R2.3: ENOSPC BigInt preflight, mid-backup failure cleanup, and in-flight source mutation detection', async (t) => {
  const root = await makeTempDir(t);
  const src = path.join(root, 'server');
  await fs.mkdir(src);
  await createSampleServer(src);

  // BigInt arithmetic check with huge available bytes (> Number.MAX_SAFE_INTEGER)
  const bigOkDest = path.join(root, 'big-ok');
  await backup(src, bigOkDest, {
    statfs: async () => ({ bsize: 4096n, bavail: 10n ** 15n }),
  });
  assert.equal((await verifyBackup(bigOkDest)).verified, true);

  // ENOSPC preflight rejects before creating destination or staging dirs
  const noSpaceDest = path.join(root, 'no-space');
  await assert.rejects(
    backup(src, noSpaceDest, {
      statfs: async () => ({ bsize: 4096, bavail: 0 }),
    }),
    (err) => err.code === 'ENOSPC' && err.message === 'Insufficient disk space for backup'
  );
  await assert.rejects(fs.lstat(noSpaceDest), { code: 'ENOENT' });

  // In-flight mutation during backup caught by re-verify before manifest write
  const mutatedDest = path.join(root, 'mutated-dest');
  await assert.rejects(
    backup(src, mutatedDest, {
      hooks: {
        async beforeVerify() {
          await fs.writeFile(path.join(src, 'world', 'region', 'r.0.0.mca'), Buffer.from('mutated-in-flight'));
        },
      },
    }),
    /Backup verification failed: contents differ/
  );
  await assert.rejects(fs.lstat(mutatedDest), { code: 'ENOENT' });

  const entries = await fs.readdir(root);
  assert.ok(!entries.some((name) => name.startsWith('.vh-staging-')));
});

test('R2.3: concurrent backups to distinct targets succeed and racing backups on same target preserve single atomic winner', async (t) => {
  const root = await makeTempDir(t);
  const srcA = path.join(root, 'server-a');
  const srcB = path.join(root, 'server-b');
  await fs.mkdir(srcA);
  await fs.mkdir(srcB);
  await createSampleServer(srcA);
  await createSampleServer(srcB);
  await fs.writeFile(path.join(srcB, 'server.properties'), 'server-port=25566\nmotd=Second\n');

  const outA = path.join(root, 'distinct-a');
  const outB = path.join(root, 'distinct-b');
  await Promise.all([backup(srcA, outA), backup(srcB, outB)]);
  assert.equal((await verifyBackup(outA)).verified, true);
  assert.equal((await verifyBackup(outB)).verified, true);

  // Race two backups against the exact same target path
  const racedTarget = path.join(root, 'raced-target');
  let releaseFirst;
  let firstReadyResolve;
  const firstReady = new Promise((r) => { firstReadyResolve = r; });
  const gate = new Promise((r) => { releaseFirst = r; });

  const p1 = backup(srcA, racedTarget, {
    hooks: {
      async beforePromote() {
        firstReadyResolve();
        await gate;
      },
    },
  });
  await firstReady;
  const p2 = backup(srcB, racedTarget);
  releaseFirst();

  const settled = await Promise.allSettled([p1, p2]);
  const fulfilled = settled.filter((r) => r.status === 'fulfilled');
  const rejected = settled.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal((await verifyBackup(racedTarget)).verified, true);

  const entries = await fs.readdir(root);
  assert.ok(!entries.some((name) => name.startsWith('.vh-staging-')));
});

test('R2.3: listBackups excludes staging, incomplete, symlinks, and corrupt backups', async (t) => {
  const root = await makeTempDir(t);
  const src = path.join(root, 'server');
  const backupsRoot = path.join(root, 'backups');
  await fs.mkdir(src);
  await fs.mkdir(backupsRoot);
  await createSampleServer(src);

  const validDir = path.join(backupsRoot, 'vh-valid');
  await backup(src, validDir);

  const legacyDir = path.join(backupsRoot, 'legacy-copy');
  await fs.mkdir(legacyDir);
  await createSampleServer(legacyDir);

  const corruptDir = path.join(backupsRoot, 'vh-corrupt');
  await backup(src, corruptDir);
  await fs.writeFile(path.join(corruptDir, BACKUP_MANIFEST_FILE), '{broken');

  const incompleteDir = path.join(backupsRoot, 'vh-incomplete-manifest');
  await backup(src, incompleteDir);
  const incManifest = JSON.parse(await fs.readFile(path.join(incompleteDir, BACKUP_MANIFEST_FILE), 'utf8'));
  incManifest.status = 'incomplete';
  await fs.writeFile(path.join(incompleteDir, BACKUP_MANIFEST_FILE), JSON.stringify(incManifest));

  await fs.mkdir(path.join(backupsRoot, '.vh-incomplete-123'));
  await fs.mkdir(path.join(backupsRoot, '.vh-staging-456'));
  await fs.mkdir(path.join(backupsRoot, '.vh-restore-staging-789'));

  if (process.platform === 'win32') {
    await fs.symlink(validDir, path.join(backupsRoot, 'junction-link'), 'junction');
  }

  const listed = await listBackups(backupsRoot);
  assert.deepEqual(
    listed.map((b) => ({ name: b.name, verified: b.verified, legacy: b.legacy })),
    [
      { name: 'legacy-copy', verified: false, legacy: true },
      { name: 'vh-valid', verified: true, legacy: false },
    ]
  );
});

test('R2.3: session.lock emits explicit advisory live-server warning without fabricating guarantees', async (t) => {
  const root = await makeTempDir(t);
  const src = path.join(root, 'server');
  const dest = path.join(root, 'live-backup');
  await fs.mkdir(src);
  await createSampleServer(src);
  await fs.writeFile(path.join(src, 'world', 'session.lock'), Buffer.from([0, 0, 0, 1]));

  const warnings = [];
  await backup(src, dest, {
    onWarning: (w) => warnings.push(w),
  });
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].code, 'live-server-warning');
  assert.match(warnings[0].message, /session\.lock/);
  assert.match(warnings[0].message, /not guaranteed consistent/);
});
