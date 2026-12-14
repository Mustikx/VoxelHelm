import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import yaml from 'yaml';
import { searchModrinth } from '../src/core.js';
import { compatibleVersions, versionByHash } from '../src/modrinth.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function readRepoFile(relativePath) {
  return readFile(path.join(ROOT, relativePath), 'utf8');
}

function hasTrigger(onSection, triggerName) {
  if (Array.isArray(onSection)) return onSection.includes(triggerName);
  if (typeof onSection === 'string') return onSection === triggerName;
  if (onSection && typeof onSection === 'object') {
    return Object.hasOwn(onSection, triggerName);
  }
  return false;
}

test('codeql.yml uses least-privilege permissions, v4 actions, active triggers, and no disabled rules', async () => {
  const raw = await readRepoFile('.github/workflows/codeql.yml');
  const parsed = yaml.parse(raw);

  assert.ok(parsed && typeof parsed === 'object' && !Array.isArray(parsed));
  assert.deepEqual(parsed.permissions, {});

  assert.ok(hasTrigger(parsed.on, 'push'), 'codeql.yml must keep push trigger');
  assert.ok(hasTrigger(parsed.on, 'pull_request'), 'codeql.yml must keep pull_request trigger');

  const analyze = parsed.jobs?.analyze;
  assert.ok(analyze && typeof analyze === 'object', 'analyze job must be defined');
  assert.deepEqual(analyze.permissions, {
    actions: 'read',
    contents: 'read',
    'security-events': 'write',
  });

  const steps = Array.isArray(analyze.steps) ? analyze.steps : [];
  const initStep = steps.find((step) => step?.uses === 'github/codeql-action/init@v4');
  const analyzeStep = steps.find((step) => step?.uses === 'github/codeql-action/analyze@v4');

  assert.ok(initStep, 'codeql.yml must use github/codeql-action/init@v4');
  assert.ok(analyzeStep, 'codeql.yml must use github/codeql-action/analyze@v4');

  const outdatedCodeqlStep = steps.find(
    (step) => typeof step?.uses === 'string' && /^github\/codeql-action\/.+@v[123](?:$|\.)/.test(step.uses)
  );
  assert.equal(outdatedCodeqlStep, undefined, 'codeql.yml must not use deprecated codeql-action v1-v3');

  assert.equal(initStep.with?.['disable-default-queries'], undefined);
  assert.equal(
    JSON.stringify(analyze).toLowerCase().includes('disable'),
    false,
    'codeql.yml analyze job must not disable rules'
  );
});

test('ci.yml uses least-privilege permissions and tests Ubuntu, Windows, macOS on Node 24 and 26', async () => {
  const raw = await readRepoFile('.github/workflows/ci.yml');
  const parsed = yaml.parse(raw);

  assert.ok(parsed && typeof parsed === 'object' && !Array.isArray(parsed));
  assert.deepEqual(parsed.permissions, {});

  const testJob = parsed.jobs?.test;
  const macosJob = parsed.jobs?.['test-macos'];
  const armJob = parsed.jobs?.['test-linux-arm64'];
  const packageJob = parsed.jobs?.['package-windows'];

  assert.ok(testJob && typeof testJob === 'object', 'test job must be defined');
  assert.ok(macosJob && typeof macosJob === 'object', 'test-macos job must be defined');
  assert.ok(armJob && typeof armJob === 'object', 'test-linux-arm64 job must be defined');
  assert.ok(packageJob && typeof packageJob === 'object', 'package-windows job must be defined');

  for (const [name, job] of Object.entries(parsed.jobs || {})) {
    assert.deepEqual(job?.permissions, { contents: 'read' }, `${name} must use least-privilege contents:read`);
  }

  const matrix = testJob.strategy?.matrix;
  assert.ok(matrix && typeof matrix === 'object', 'test job must define strategy.matrix');
  assert.deepEqual([...(matrix.os || [])].sort(), ['ubuntu-latest', 'windows-latest']);
  assert.deepEqual([...(matrix.node || [])].map(Number).sort((a, b) => a - b), [24, 26]);
  assert.match(String(macosJob['runs-on'] || ''), /^macos-/);
  assert.deepEqual([...(macosJob.strategy?.matrix?.node || [])].map(Number).sort((a, b) => a - b), [24, 26]);
  assert.equal(armJob['runs-on'], 'ubuntu-24.04-arm');
  assert.deepEqual([...(armJob.strategy?.matrix?.node || [])].map(Number).sort((a, b) => a - b), [24, 26]);
});

test('1.1.0 version parity across package manifests, UI badges, and User-Agent headers', async () => {
  const pkg = JSON.parse(await readRepoFile('package.json'));
  assert.equal(pkg.version, '1.1.0');

  const lock = JSON.parse(await readRepoFile('package-lock.json'));
  assert.equal(lock.version, '1.1.0');
  assert.equal(lock.packages?.['']?.version, '1.1.0');

  const html = await readRepoFile('src/ui/index.html');
  assert.match(
    html,
    /<span class="brand-text">[\s\S]*?<strong>VoxelHelm<\/strong>[\s\S]*?<small>v1\.1\.0<\/small>[\s\S]*?<\/span>/,
    'Sidebar brand badge must display v1.1.0'
  );
  assert.match(
    html,
    /data-view="settings"[\s\S]*?<span class="badge subtle">v1\.1\.0<\/span>/,
    'Settings badge must display v1.1.0'
  );
  assert.equal(html.includes('v1.0.0'), false, 'src/ui/index.html must not contain stale v1.0.0');
  assert.equal(html.includes('v1.0.1'), false, 'src/ui/index.html must not contain stale v1.0.1');
  assert.equal(html.includes('v1.0.2'), false, 'src/ui/index.html must not contain stale v1.0.2');

  const coreSrc = await readRepoFile('src/core.js');
  assert.ok(coreSrc.includes('VoxelHelm/1.1.0'), 'src/core.js must use VoxelHelm/1.1.0 User-Agent');
  assert.equal(coreSrc.includes('VoxelHelm/1.0.2'), false, 'src/core.js must not contain VoxelHelm/1.0.2');

  const modrinthSrc = await readRepoFile('src/modrinth.js');
  const modrinthUaMatches = modrinthSrc.match(/VoxelHelm\/1\.1\.0/g) || [];
  assert.equal(modrinthUaMatches.length, 2, 'src/modrinth.js must use VoxelHelm/1.1.0 in both endpoints');
  assert.equal(modrinthSrc.includes('VoxelHelm/1.0.2'), false, 'src/modrinth.js must not contain VoxelHelm/1.0.2');

  let coreUserAgent = null;
  await searchModrinth('fabric-api', async (_url, init) => {
    coreUserAgent = init?.headers?.['User-Agent'];
    return { ok: true, status: 200, json: async () => ({ hits: [] }) };
  });
  assert.match(coreUserAgent ?? '', /^VoxelHelm\/1\.1\.0\b/);

  const modrinthUserAgents = [];
  await compatibleVersions('fabric-api', 'fabric', '1.21.1', async (_url, init) => {
    modrinthUserAgents.push(init?.headers?.['User-Agent']);
    return { ok: true, status: 200, json: async () => [] };
  });
  await versionByHash('a'.repeat(128), async (_url, init) => {
    modrinthUserAgents.push(init?.headers?.['User-Agent']);
    return { ok: false, status: 404 };
  });
  assert.deepEqual(modrinthUserAgents, ['VoxelHelm/1.1.0', 'VoxelHelm/1.1.0']);
});
