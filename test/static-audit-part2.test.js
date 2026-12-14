import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { createDependencyResolver } from '../src/dependency-resolver.js';
import { createBootReceiptRegistry, createContainerBootRunner } from '../src/isolated-runtime.js';
import { createSafeModUpdatePipeline } from '../src/safe-mod-update.js';

const temps = [];
afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true }).catch(() => {})));
});

async function mkTmp(prefix) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function fabricJar(meta) {
  const name = Buffer.from('fabric.mod.json'), body = Buffer.from(JSON.stringify(meta));
  const local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(body.length, 22); local.writeUInt16LE(name.length, 26);
  central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(body.length, 20); central.writeUInt32LE(body.length, 24); central.writeUInt16LE(name.length, 28);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + name.length, 12); end.writeUInt32LE(30 + name.length + body.length, 16);
  return Buffer.concat([local, name, body, central, name, end]);
}

async function seedManifestDir(dir, serverJarName = 'server.jar', modFiles = {}) {
  await fs.mkdir(path.join(dir, 'mods'), { recursive: true });
  const jarData = Buffer.from('jar');
  await fs.writeFile(path.join(dir, serverJarName), jarData);
  const files = [
    {
      path: serverJarName,
      size: jarData.length,
      sha256: createHash('sha256').update(jarData).digest('hex'),
    },
  ];
  for (const [name, buf] of Object.entries(modFiles)) {
    await fs.writeFile(path.join(dir, 'mods', name), buf);
    files.push({
      path: `mods/${name}`,
      size: buf.length,
      sha256: createHash('sha256').update(buf).digest('hex'),
    });
  }
  await fs.writeFile(
    path.join(dir, 'sandbox-manifest.json'),
    JSON.stringify({ version: 1, serverJar: serverJarName, files }),
    'utf8'
  );
}

async function seedLabFixture(root) {
  const productionRoot = path.join(root, 'prod');
  const sandboxRoot = path.join(root, 'sandbox');
  const revisionRoot = path.join(root, 'revisions');
  const candidateRoot = path.join(root, 'candidates');
  const backupRoot = path.join(root, 'backups');
  for (const d of [productionRoot, sandboxRoot, revisionRoot, candidateRoot, backupRoot]) {
    await fs.mkdir(d, { recursive: true });
  }
  const cloneDir = path.join(sandboxRoot, 'clone-1');
  await fs.mkdir(path.join(productionRoot, 'mods'), { recursive: true });
  await fs.writeFile(path.join(productionRoot, 'server.jar'), Buffer.from('jar'));
  await seedManifestDir(cloneDir);
  return { productionRoot, sandboxRoot, revisionRoot, candidateRoot, backupRoot, cloneDir };
}

const CORE_LAB_ROOT = path.resolve(import.meta.dirname, '..');
const EXP_ROOT = CORE_LAB_ROOT;
const OWNED_MODULES = [
  'src/sandbox-lab-manager.js',
  'src/mod-isolation.js',
  'src/dependency-resolver.js',
  'src/isolated-runtime.js',
  'src/repair-deployment.js',
  'src/safe-mod-update.js',
];

test('Static 11: owned core-lab modules contain zero dangerous sinks or hardcoded secrets', async () => {
  const forbidden = [
    { name: 'eval', re: /\beval\s*\(/ },
    { name: 'new Function', re: /\bnew\s+Function\s*\(/ },
    { name: 'shell: true', re: /\bshell\s*:\s*true\b/ },
    { name: 'innerHTML/document.write', re: /\b(?:innerHTML|outerHTML|document\.write)\s*[=(]/ },
    { name: 'hardcoded secret token', re: /(?:cf-|ghp_|sk-|AIza)[A-Za-z0-9_-]{16,}/ },
  ];
  for (const rel of OWNED_MODULES) {
    const src = await fs.readFile(path.join(CORE_LAB_ROOT, rel), 'utf8');
    for (const rule of forbidden) {
      assert.equal(rule.re.test(src), false, `${rel} matched forbidden pattern: ${rule.name}`);
    }
  }
});

test('Static 12: all src and test modules pass node --check syntax verification', async () => {
  for (const folder of ['src', 'test']) {
    const entries = await fs.readdir(path.join(CORE_LAB_ROOT, folder));
    for (const name of entries) {
      if (!name.endsWith('.js')) continue;
      execFileSync(process.execPath, ['--check', path.join(CORE_LAB_ROOT, folder, name)], { stdio: 'pipe' });
    }
  }
});

test('Static 13: integration branch preserves shared module safety and ancestry from dev/v2-core and dev/v2-core-lab', async () => {
  const hasRef = (ref) => {
    try {
      execFileSync('git', ['show-ref', '--verify', '--quiet', `refs/heads/${ref}`], { cwd: CORE_LAB_ROOT, stdio: 'pipe' });
      return true;
    } catch {
      return false;
    }
  };
  if (hasRef('dev/v2-core') && hasRef('dev/v2-core-lab')) {
    const coreBase = execFileSync('git', ['merge-base', 'HEAD', 'dev/v2-core'], { cwd: CORE_LAB_ROOT, encoding: 'utf8' }).trim();
    const labBase = execFileSync('git', ['merge-base', 'HEAD', 'dev/v2-core-lab'], { cwd: CORE_LAB_ROOT, encoding: 'utf8' }).trim();
    assert.ok(coreBase.length >= 40 && labBase.length >= 40, 'Integration branch must share git ancestry with core and lab');
  } else {
    for (const rel of [...OWNED_MODULES, 'src/experience-api.js', 'src/backup.js']) {
      const content = await fs.readFile(path.join(CORE_LAB_ROOT, rel), 'utf8');
      assert.match(content, /export\s+/, `${rel} must remain present in CI checkout`);
    }
  }
});

test('Static 14: dependency-resolver aborts oversized downloads via Content-Length/stream without calling arrayBuffer and validates cloneName', async () => {
  const root = await mkTmp('vh-st14-');
  const dirs = await seedLabFixture(root);
  const jar = fabricJar({
    schemaVersion: 1,
    id: 'demo',
    version: '1.0.0',
    depends: { 'fabric-api': '>=0.100.0' },
  });
  await fs.writeFile(path.join(dirs.cloneDir, 'mods', 'demo.jar'), jar);

  const principal = { id: 'admin', grants: [{ role: 'administrator', serverId: 'srv-1' }] };
  let readChunks = 0;
  let arrayBufferCalled = false;

  const resolver = createDependencyResolver({
    resolveRoots: async () => dirs,
    resolvePrincipal: async () => principal,
    fetcher: async (url) => {
      const s = String(url);
      if (s.includes('api.curseforge.com/v1/mods/search')) {
        return new Response(JSON.stringify({ data: [{ id: 306612, slug: 'fabric-api', allowModDistribution: true }] }), { status: 200 });
      }
      if (s.includes('api.curseforge.com/v1/mods/306612/files')) {
        return new Response(JSON.stringify({
          data: [{
            id: 999,
            fileName: 'fabric-api-0.110.0.jar',
            gameVersions: ['1.21.4', 'Fabric'],
            downloadUrl: 'https://edge.forgecdn.net/files/1/fabric-api.jar',
            hashes: [{ algo: 1, value: 'a'.repeat(40) }],
          }],
        }), { status: 200 });
      }
      return {
        ok: true,
        status: 200,
        headers: { get: (h) => (h.toLowerCase() === 'content-length' ? String(80 * 1024 * 1024) : null) },
        body: {
          getReader() {
            return {
              async read() {
                readChunks += 1;
                return { done: false, value: new Uint8Array(1024 * 1024) };
              },
              async cancel() {},
            };
          },
        },
        async arrayBuffer() {
          arrayBufferCalled = true;
          return new ArrayBuffer(0);
        },
      };
    },
  });

  await assert.rejects(
    () => resolver.analyzeAndResolve({
      principal,
      serverId: 'srv-1',
      cloneName: '../prod',
      minecraft: '1.21.4',
      allowNetwork: true,
    }),
    (err) => err.code === 'INVALID_ARGUMENT'
  );

  // Forged client-only resolution without server-side resolutionId MUST fail closed
  await assert.rejects(
    () => resolver.downloadAndRepairRevision({
      principal,
      serverId: 'srv-1',
      cloneName: 'clone-1',
      revisionName: 'rev-1',
      allowNetwork: true,
      confirmed: true,
      resolution: {
        status: 'resolved',
        provider: 'curseforge',
        dependency: 'fabric-api',
        url: 'http://insecure.example/fabric-api.jar',
        sha1: 'a'.repeat(40),
      },
    }),
    (err) => err.code === 'INCOMPATIBLE_CANDIDATE'
  );

  const authAnalysis = await resolver.analyzeAndResolve({
    principal,
    serverId: 'srv-1',
    cloneName: 'clone-1',
    minecraft: '1.21.4',
    providers: ['curseforge'],
    curseforgeApiKey: 'test-cf-key',
    allowNetwork: true,
  });
  assert.equal(authAnalysis.status, 'resolved');

  await assert.rejects(
    () => resolver.downloadAndRepairRevision({
      principal,
      serverId: 'srv-1',
      cloneName: 'clone-1',
      revisionName: 'rev-1',
      resolutionId: authAnalysis.resolutions[0].resolutionId,
      allowNetwork: true,
      confirmed: true,
    }),
    (err) => err.code === 'LIMIT_EXCEEDED'
  );

  assert.equal(arrayBufferCalled, false, 'Oversized response must not buffer via res.arrayBuffer()');
  assert.equal(readChunks, 0, 'Content-Length > 64 MiB should reject before streaming');
});

test('Static 15: safe-mod-update rejects cloneName path traversal and ignores -sources secondary jars when checking updates', async () => {
  const root = await mkTmp('vh-st15-');
  const dirs = await seedLabFixture(root);
  const modBuf = fabricJar({ schemaVersion: 1, id: 'lithium', version: '0.14.0' });
  const modSha = createHash('sha512').update(modBuf).digest('hex');
  await seedManifestDir(dirs.cloneDir, 'server.jar', { 'lithium.jar': modBuf });

  const principal = { id: 'admin', grants: [{ role: 'administrator', serverId: 'srv-1' }] };
  const pipeline = createSafeModUpdatePipeline({
    resolveRoots: async () => dirs,
    resolvePrincipal: async () => principal,
    runInVerifiedSandbox: async () => ({ status: 'crashed', ready: false }),
    serverStopped: async () => true,
    fetcher: async (url) => {
      const s = String(url);
      if (s.includes('/version_file/')) {
        return {
          ok: true,
          status: 200,
          async json() { return { project_id: 'proj-lithium' }; },
        };
      }
      if (s.includes('/project/proj-lithium/version')) {
        return {
          ok: true,
          status: 200,
          async json() {
            return [
              {
                id: 'ver-same',
                version_number: '0.14.0',
                loaders: ['fabric'],
                game_versions: ['1.21.4'],
                version_type: 'release',
                files: [
                  { primary: false, filename: 'lithium-sources.jar', url: 'https://cdn.modrinth.com/src.jar', size: 10, hashes: { sha512: 'f'.repeat(128) } },
                  { primary: true, filename: 'lithium.jar', url: 'https://cdn.modrinth.com/main.jar', size: 10, hashes: { sha512: modSha } },
                ],
              },
            ];
          },
        };
      }
      throw new Error(`Unexpected fetch: ${s}`);
    },
  });

  await assert.rejects(
    () => pipeline.checkCompatibleUpdates({
      principal,
      serverId: 'srv-1',
      cloneName: '../prod',
      minecraft: '1.21.4',
      allowNetwork: true,
    }),
    (err) => err.code === 'INVALID_ARGUMENT'
  );

  const check = await pipeline.checkCompatibleUpdates({
    principal,
    serverId: 'srv-1',
    cloneName: 'clone-1',
    minecraft: '1.21.4',
    allowNetwork: true,
  });
  assert.equal(check.updates.length, 0, 'Same primary version with different -sources.jar must not be flagged as an update');
});

test('Static 16: isolated-runtime validates malformed receipt inputs, pre-aborted signals, and split-chunk Done banners', async () => {
  const reg = createBootReceiptRegistry({ clock: () => 1_000_000 });
  assert.equal(await reg.resolveVerification({ verificationId: null }), null);
  assert.equal(await reg.resolveVerification({ verificationId: 12345 }), null);
  assert.equal(await reg.resolveVerification({ verificationId: { bad: true } }), null);

  const root = await mkTmp('vh-st16-');
  const revDir = path.join(root, 'rev-1');
  await seedManifestDir(revDir, 'server.jar');
  const { verifyRevision } = await import('../src/revision-integrity.js');
  const verified = await verifyRevision(revDir);

  let spawned = false;
  const fakeRuntime = path.join(root, process.platform === 'win32' ? 'docker.exe' : 'docker');
  await fs.writeFile(fakeRuntime, 'stub-binary');

  const bootRunner = createContainerBootRunner({
    runtimePath: fakeRuntime,
    resolveRevisionDir: async () => revDir,
    runner: async () => ({ code: 0, stdout: '26.1.0\n', stderr: '' }),
    spawner: () => {
      spawned = true;
      const proc = new EventEmitter();
      proc.stdout = new EventEmitter();
      proc.stderr = new EventEmitter();
      proc.stdin = { write() {} };
      proc.kill = () => {};
      setImmediate(() => {
        proc.stdout.emit('data', Buffer.from('[Server] Done '));
        proc.stdout.emit('data', Buffer.from('(1.42s)! For help\n'));
        proc.emit('exit', 0);
      });
      return proc;
    },
  });

  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () => bootRunner({
      serverId: 'srv-1',
      revisionId: 'rev-1',
      revisionDigest: verified.revisionDigest,
      eulaAccepted: true,
      eulaAcceptedBy: 'test',
      signal: ac.signal,
    }),
    (err) => err.code === 'CANCELLED'
  );
  assert.equal(spawned, false, 'Pre-aborted signal must cancel before spawning container');

  const splitRes = await bootRunner({
    serverId: 'srv-1',
    revisionId: 'rev-1',
    revisionDigest: verified.revisionDigest,
    eulaAccepted: true,
    eulaAcceptedBy: 'test',
  });
  assert.equal(splitRes.ready, true, 'Split Done (...) banner across chunks must be detected');
  assert.equal(splitRes.processRunning, false, 'Exited container must accurately report processRunning: false');
  assert.equal(splitRes.shutdownVerified, true);
});

test('Static 17: dev/v2-experience UI avoids unsafe DOM XSS sinks', async () => {
  for (const rel of ['src/ui/index.html', 'src/ui/app.js', 'src/ui/v2-views.js']) {
    const src = await fs.readFile(path.join(EXP_ROOT, rel), 'utf8');
    assert.equal(/\beval\s*\(/.test(src), false, `${rel} uses eval`);
    assert.equal(/\bnew\s+Function\s*\(/.test(src), false, `${rel} uses new Function`);
    assert.equal(/\bdocument\.write\s*\(/.test(src), false, `${rel} uses document.write`);
    if (rel !== 'src/ui/index.html') {
      assert.equal(/\.outerHTML\s*=/.test(src), false, `${rel} assigns outerHTML`);
    }
  }
});

test('Static 18: dev/v2-experience EN/TR/RU localization dictionaries have full key parity', async () => {
  const modUrl = new URL(`file:///${path.join(EXP_ROOT, 'src/ui/strings.js').replace(/\\/g, '/')}`).href;
  const { dict, propertyDescriptions } = await import(modUrl);
  const enKeys = Object.keys(dict.en).sort();
  const trKeys = Object.keys(dict.tr).sort();
  const ruKeys = Object.keys(dict.ru).sort();
  assert.deepEqual(trKeys, enKeys, 'TR dict keys differ from EN');
  assert.deepEqual(ruKeys, enKeys, 'RU dict keys differ from EN');
  assert.deepEqual(Object.keys(propertyDescriptions.tr).sort(), Object.keys(propertyDescriptions.en).sort(), 'TR propertyDescriptions keys differ from EN');
  assert.deepEqual(Object.keys(propertyDescriptions.ru).sort(), Object.keys(propertyDescriptions.en).sort(), 'RU propertyDescriptions keys differ from EN');
  assert.equal(Object.hasOwn(dict, '__proto__'), false);
});

test('Static 19: dev/v2-experience content-manager & server-creator reject unsafe filenames & use atomic promoteStagedTree', async () => {
  const cmSrc = await fs.readFile(path.join(EXP_ROOT, 'src/content-manager.js'), 'utf8');
  const scSrc = await fs.readFile(path.join(EXP_ROOT, 'src/server-creator.js'), 'utf8');
  assert.match(cmSrc, /function assertSafeFilename/);
  assert.match(cmSrc, /planId/);
  assert.match(scSrc, /async function promoteStagedTree/);
  const idx = scSrc.indexOf('export async function installModpack(');
  assert.notEqual(idx, -1, 'installModpack export not found');
  const promoBody = scSrc.slice(idx);
  assert.equal(/\bfs\.cp\b/.test(promoBody), false, 'installModpack must not use non-atomic fs.cp');
  assert.match(promoBody, /await promoteStagedTree\(/);
});

test('Static 20: lab-handoff.md and lab-verification-matrix.md match real module paths and exports', async () => {
  const handoff = await fs.readFile(path.join(CORE_LAB_ROOT, 'docs/integration/lab-handoff.md'), 'utf8');
  const matrix = await fs.readFile(path.join(CORE_LAB_ROOT, 'docs/integration/lab-verification-matrix.md'), 'utf8');

  const labMgr = await import('../src/sandbox-lab-manager.js');
  const modIso = await import('../src/mod-isolation.js');
  const depRes = await import('../src/dependency-resolver.js');
  const isoRun = await import('../src/isolated-runtime.js');
  const repDep = await import('../src/repair-deployment.js');
  const safeUpd = await import('../src/safe-mod-update.js');

  const expectedExports = [
    [labMgr, 'createSandboxLabManager'],
    [modIso, 'createModIsolation'],
    [depRes, 'extractDependencyGraph'],
    [depRes, 'diagnoseDependenciesOffline'],
    [depRes, 'createDependencyResolver'],
    [isoRun, 'probeIsolatedRuntime'],
    [isoRun, 'createContainerBootRunner'],
    [isoRun, 'createBootReceiptRegistry'],
    [repDep, 'createRepairDeployment'],
    [safeUpd, 'createSafeModUpdatePipeline'],
  ];
  for (const [mod, name] of expectedExports) {
    assert.equal(typeof mod[name], 'function', `Missing export ${name}`);
    assert.equal(handoff.includes(name), true, `lab-handoff.md missing ${name}`);
  }
  for (const rel of OWNED_MODULES) {
    assert.equal(handoff.includes(rel), true, `lab-handoff.md missing ${rel}`);
    const base = path.basename(rel);
    assert.equal(matrix.includes(base), true, `lab-verification-matrix.md missing ${base}`);
  }
});
