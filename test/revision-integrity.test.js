import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { verifyRevision } from '../src/revision-integrity.js';

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-revision-integrity-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'mods'));
  const files = [];
  for (const [name, text] of [['server.jar', 'server'], ['mods/lib.jar', 'mod']]) {
    const bytes = Buffer.from(text);
    await fs.writeFile(path.join(root, ...name.split('/')), bytes);
    files.push({ path: name, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  const manifest = { version: 1, serverJar: 'server.jar', files };
  await fs.writeFile(path.join(root, 'sandbox-manifest.json'), JSON.stringify(manifest));
  return { root, manifest };
}

test('revision digest binds every declared file and rejects content changes', async t => {
  const f = await fixture(t), first = await verifyRevision(f.root);
  assert.match(first.revisionDigest, /^[a-f0-9]{64}$/);
  assert.equal(first.files.length, 2);
  await fs.writeFile(path.join(f.root, 'mods', 'lib.jar'), 'tampered');
  await assert.rejects(verifyRevision(f.root), { code: 'VERIFY_FAILED' });
});

test('rejects extra files, unsafe manifest paths and cancellation', async t => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.root, 'eula.txt'), 'eula=true');
  await assert.rejects(verifyRevision(f.root), { code: 'INVALID_REVISION' });
  await fs.unlink(path.join(f.root, 'eula.txt'));
  f.manifest.files[1].path = '../outside.jar';
  await fs.writeFile(path.join(f.root, 'sandbox-manifest.json'), JSON.stringify(f.manifest));
  await assert.rejects(verifyRevision(f.root), { code: 'INVALID_REVISION' });
  const controller = new AbortController(); controller.abort();
  await assert.rejects(verifyRevision(f.root, { signal: controller.signal }), { code: 'CANCELLED' });
});

test('rejects a linked revision JAR', async t => {
  const f = await fixture(t), external = path.join(f.root, '..', 'vh-revision-link-' + Date.now());
  t.after(() => fs.rm(external, { force: true }));
  await fs.writeFile(external, 'mod');
  await fs.unlink(path.join(f.root, 'mods', 'lib.jar'));
  try { await fs.symlink(external, path.join(f.root, 'mods', 'lib.jar'), 'file'); }
  catch (error) { if (['EPERM', 'EACCES'].includes(error.code)) return t.skip('Symlink privilege unavailable'); throw error; }
  await assert.rejects(verifyRevision(f.root), { code: 'INVALID_REVISION' });
});
