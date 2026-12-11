import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createModrinthCandidates } from '../src/modrinth-candidates.js';

test('Live Modrinth candidate list and SHA-512 verified download', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-live-cand-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const modrinth = createModrinthCandidates();
  let versions;
  try {
    // Lithium project ID on Modrinth: gvQqBUqZ
    versions = await modrinth.list({ projectId: 'gvQqBUqZ', minecraft: '1.21.4', allowNetwork: true });
  } catch (err) {
    t.skip(`Offline or Modrinth unreachable: ${err.message}`);
    return;
  }

  assert.ok(versions.length > 0, 'Expected live Modrinth Fabric versions for Lithium 1.21.4');
  const chosen = versions[0];
  const file = chosen.files[0];
  assert.match(file.sha512, /^[a-f0-9]{128}$/);

  const downloaded = await modrinth.download(
    {
      projectId: 'gvQqBUqZ',
      versionId: chosen.versionId,
      minecraft: '1.21.4',
      expectedSha512: file.sha512,
      candidateName: 'lithium-live.jar',
      allowNetwork: true,
      confirmed: true,
      candidateRoot: dir,
    },
    { authorize: async () => {} }
  );

  assert.equal(downloaded.sha512, file.sha512);
  const st = await fs.lstat(path.join(dir, 'lithium-live.jar'));
  assert.equal(st.size, file.size);
});
