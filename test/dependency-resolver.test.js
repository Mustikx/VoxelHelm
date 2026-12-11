import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSandboxCloneService } from '../src/sandbox-clone.js';
import { diagnoseDependenciesOffline, createDependencyResolver } from '../src/dependency-resolver.js';

const operator = { id: 'owner', grants: [{ role: 'operator', serverId: 'srv-dep' }] };

function fabricJar(metadata) {
  const name = Buffer.from('fabric.mod.json'), body = Buffer.from(JSON.stringify(metadata));
  const local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(body.length, 22); local.writeUInt16LE(name.length, 26);
  central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(body.length, 20); central.writeUInt32LE(body.length, 24); central.writeUInt16LE(name.length, 28);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + name.length, 12); end.writeUInt32LE(30 + name.length + body.length, 16);
  return Buffer.concat([local, name, body, central, name, end]);
}

test('DependencyResolver diagnoses missing deps, resolves compatible Modrinth candidate, verifies hash, and repairs revision', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-depres-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const productionRoot = path.join(root, 'prod');
  const sandboxRoot = path.join(root, 'clones');
  const revisionRoot = path.join(root, 'revisions');
  const candidateRoot = path.join(root, 'candidates');
  await Promise.all([
    fs.mkdir(path.join(productionRoot, 'mods'), { recursive: true }),
    fs.mkdir(sandboxRoot),
    fs.mkdir(revisionRoot),
    fs.mkdir(candidateRoot),
  ]);
  await fs.writeFile(path.join(productionRoot, 'server.jar'), 'server');
  await fs.writeFile(path.join(productionRoot, 'mods', 'app.jar'), fabricJar({ id: 'appmod', version: '1.0.0', depends: { libcore: '>=2.0.0' } }));

  const libJar = fabricJar({ id: 'libcore', version: '2.3.0' });
  const libSha512 = createHash('sha512').update(libJar).digest('hex');

  const resolvePrincipal = async () => operator;
  const resolveRoots = async () => ({ productionRoot, sandboxRoot, revisionRoot, candidateRoot });
  const clone = createSandboxCloneService({ resolveRoots: async () => ({ serverRoot: productionRoot, sandboxRoot }), resolvePrincipal });
  await clone({ principal: operator, serverId: 'srv-dep', serverJar: 'server.jar', cloneName: 'base' });

  const offlineDiag = await diagnoseDependenciesOffline(path.join(sandboxRoot, 'base'));
  assert.equal(offlineDiag.loader, 'fabric');
  assert.equal(offlineDiag.missing.length, 1);
  assert.equal(offlineDiag.missing[0].dependency, 'libcore');

  const mockFetch = async (url) => {
    const u = String(url);
    if (u.startsWith('https://api.modrinth.com/v2/search')) {
      return new Response(JSON.stringify({ hits: [{ project_id: 'LIB12345', slug: 'libcore', server_side: 'required' }] }));
    }
    if (u.startsWith('https://api.modrinth.com/v2/project/LIB12345/version')) {
      return new Response(JSON.stringify([
        {
          id: 'VER10000',
          project_id: 'LIB12345',
          version_number: '1.5.0', // incompatible with >=2.0.0!
          status: 'listed',
          loaders: ['fabric'],
          game_versions: ['1.21.4'],
          files: [{ primary: true, filename: 'libcore-1.5.0.jar', url: 'https://cdn.modrinth.com/data/LIB12345/versions/VER10000/libcore-1.5.0.jar', size: libJar.length, hashes: { sha512: libSha512 } }],
        },
        {
          id: 'VER23000',
          project_id: 'LIB12345',
          version_number: '2.3.0', // compatible!
          status: 'listed',
          loaders: ['fabric'],
          game_versions: ['1.21.4'],
          files: [{ primary: true, filename: 'libcore-2.3.0.jar', url: 'https://cdn.modrinth.com/data/LIB12345/versions/VER23000/libcore-2.3.0.jar', size: libJar.length, hashes: { sha512: libSha512 } }],
        },
      ]));
    }
    if (u === 'https://api.modrinth.com/v2/version/VER23000') {
      return new Response(JSON.stringify({
        id: 'VER23000',
        project_id: 'LIB12345',
        version_number: '2.3.0',
        status: 'listed',
        loaders: ['fabric'],
        game_versions: ['1.21.4'],
        files: [{ primary: true, filename: 'libcore-2.3.0.jar', url: 'https://cdn.modrinth.com/data/LIB12345/versions/VER23000/libcore-2.3.0.jar', size: libJar.length, hashes: { sha512: libSha512 } }],
      }));
    }
    if (u === 'https://cdn.modrinth.com/data/LIB12345/versions/VER23000/libcore-2.3.0.jar') {
      return new Response(libJar, { status: 200 });
    }
    throw Error('Unexpected URL: ' + u);
  };

  const resolver = createDependencyResolver({ resolveRoots, resolvePrincipal, fetcher: mockFetch });
  await assert.rejects(() => resolver.analyzeAndResolve({ principal: operator, serverId: 'srv-dep', cloneName: 'base', minecraft: '1.21.4', allowNetwork: false }), { code: 'CONSENT_REQUIRED' });

  const analysis = await resolver.analyzeAndResolve({
    principal: operator,
    serverId: 'srv-dep',
    cloneName: 'base',
    minecraft: '1.21.4',
    allowNetwork: true,
    providers: ['modrinth'],
  });
  assert.equal(analysis.status, 'resolved');
  assert.equal(analysis.resolutions[0].versionId, 'VER23000'); // Must skip incompatible 1.5.0

  const repaired = await resolver.downloadAndRepairRevision({
    principal: operator,
    serverId: 'srv-dep',
    cloneName: 'base',
    revisionName: 'repaired-v1',
    minecraft: '1.21.4',
    resolution: analysis.resolutions[0],
    allowNetwork: true,
    confirmed: true,
  });
  assert.equal(repaired.dependency, 'libcore');
  assert.equal(repaired.findings.filter((f) => f.kind === 'potential-missing').length, 0);
});

test('DependencyResolver refuses incompatible versions and blocks when breaks/conflicts exist', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-depblk-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const productionRoot = path.join(root, 'prod');
  const sandboxRoot = path.join(root, 'clones');
  await Promise.all([fs.mkdir(path.join(productionRoot, 'mods'), { recursive: true }), fs.mkdir(sandboxRoot)]);
  await fs.writeFile(path.join(productionRoot, 'server.jar'), 'server');
  await fs.writeFile(path.join(productionRoot, 'mods', 'a.jar'), fabricJar({ id: 'moda', version: '1.0', breaks: { modb: '*' } }));
  await fs.writeFile(path.join(productionRoot, 'mods', 'b.jar'), fabricJar({ id: 'modb', version: '1.0' }));

  const resolvePrincipal = async () => operator;
  const clone = createSandboxCloneService({ resolveRoots: async () => ({ serverRoot: productionRoot, sandboxRoot }), resolvePrincipal });
  await clone({ principal: operator, serverId: 'srv-dep', serverJar: 'server.jar', cloneName: 'base' });

  const resolver = createDependencyResolver({
    resolveRoots: async () => ({ productionRoot, sandboxRoot, revisionRoot: root, candidateRoot: root }),
    resolvePrincipal,
    fetcher: async () => { throw Error('Should not hit network when conflicts exist'); },
  });

  const res = await resolver.analyzeAndResolve({ principal: operator, serverId: 'srv-dep', cloneName: 'base', minecraft: '1.21.4', allowNetwork: true });
  assert.equal(res.status, 'blocked_conflicts');
});
