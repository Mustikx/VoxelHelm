import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { createModrinthCandidates } from '../src/modrinth-candidates.js';

const bytes = Buffer.from('controlled JAR fixture');
const sha512 = createHash('sha512').update(bytes).digest('hex');
const projectId = 'Abc12345', versionId = 'Vid12345', minecraft = '1.20.1';
const file = { filename: 'lib.jar', hashes: { sha512 }, size: bytes.length, file_type: null, url: `https://cdn.modrinth.com/data/${projectId}/versions/${versionId}/lib.jar` };
const version = { id: versionId, project_id: projectId, version_number: '2.1', status: 'listed', loaders: ['fabric'], game_versions: [minecraft], files: [file] };
async function fixture(t, mutate = value => value, content = bytes) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-modrinth-candidate-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const calls = [];
  const client = createModrinthCandidates({ fetcher: async (url, options) => {
    calls.push({ url: String(url), options });
    if (String(url).includes('/project/')) return new Response(JSON.stringify([mutate(structuredClone(version))]));
    if (String(url).includes('/v2/version/')) return new Response(JSON.stringify(mutate(structuredClone(version))));
    return new Response(content);
  } });
  return { root, client, calls };
}
const request = { projectId, versionId, minecraft, expectedSha512: sha512, candidateName: 'lib.jar', allowNetwork: true, confirmed: true };

test('reviews compatible metadata and downloads only the explicitly selected SHA-512', async t => {
  const f = await fixture(t);
  const options = await f.client.list({ projectId, minecraft, allowNetwork: true });
  assert.equal(options[0].files[0].sha512, sha512);
  assert.equal('url' in options[0].files[0], false);
  const phases = [];
  const result = await f.client.download({ ...request, candidateRoot: f.root }, { authorize: async () => {}, onProgress: event => phases.push(event.phase) });
  assert.equal(result.sha512, sha512);
  assert.ok(phases.includes('downloading') && phases.includes('verifying') && phases.includes('promoting'));
  assert.deepEqual(await fs.readFile(path.join(f.root, 'lib.jar')), bytes);
  assert.equal(f.calls.length, 3);
  assert.ok(f.calls.every(call => call.options.redirect === 'error' && call.options.credentials === 'omit'));
  await assert.rejects(f.client.download({ ...request, candidateRoot: f.root }, { authorize: async () => {} }), { code: 'EEXIST' });
});

test('rejects unapproved network, foreign URLs, wrong hashes and revoked authorization', async t => {
  const f = await fixture(t);
  await assert.rejects(f.client.list({ projectId, minecraft }), { code: 'CONSENT_REQUIRED' });
  assert.equal(f.calls.length, 0);
  const unsafe = await fixture(t, item => { item.files[0].url = 'https://127.0.0.1/private'; return item; });
  assert.deepEqual(await unsafe.client.list({ projectId, minecraft, allowNetwork: true }), []);
  await assert.rejects(unsafe.client.download({ ...request, candidateRoot: unsafe.root }, { authorize: async () => {} }), { code: 'SELECTION_CHANGED' });
  assert.equal(unsafe.calls.length, 2);
  const corrupted = await fixture(t, value => value, Buffer.from('tampered bytes'));
  await assert.rejects(corrupted.client.download({ ...request, candidateRoot: corrupted.root }, { authorize: async () => {} }), { code: 'HASH_MISMATCH' });
  assert.deepEqual(await fs.readdir(corrupted.root), []);
  let checks = 0;
  await assert.rejects(f.client.download({ ...request, candidateRoot: f.root }, { authorize: async () => { if (++checks === 2) throw Object.assign(Error('revoked'), { code: 'FORBIDDEN' }); } }), { code: 'FORBIDDEN' });
  assert.deepEqual(await fs.readdir(f.root), []);
});
