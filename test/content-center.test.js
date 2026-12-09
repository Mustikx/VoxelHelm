import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  clearProviderCache,
  unifiedSearch,
  selectBestCompatibleVersion,
} from '../src/content-providers.js';
import {
  detectServerContext,
  resolveContentPlan,
  executeContentPlan,
  listInstalledContent,
  toggleContentEnabled,
  pinContent,
  removeContent,
} from '../src/content-manager.js';

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('unifiedSearch combines Modrinth and CurseForge, excludes client-only mods, and handles missing CF key', async () => {
  clearProviderCache();
  const mockFetch = async (url) => {
    const u = String(url);
    if (u.startsWith('https://api.modrinth.com/v2/search')) {
      return jsonResponse({
        total_hits: 2,
        hits: [
          {
            project_id: 'lithium1',
            slug: 'lithium',
            title: 'Lithium',
            description: 'Optimization mod',
            project_type: 'mod',
            downloads: 100000,
            client_side: 'optional',
            server_side: 'required',
            categories: ['fabric', 'optimization'],
            versions: ['1.21.4'],
          },
          {
            project_id: 'iris1',
            slug: 'iris',
            title: 'Iris Shaders',
            description: 'Client shaders',
            project_type: 'mod',
            downloads: 200000,
            client_side: 'required',
            server_side: 'unsupported',
            categories: ['fabric'],
            versions: ['1.21.4'],
          },
        ],
      });
    }
    throw Error('Unexpected URL: ' + u);
  };

  const res = await unifiedSearch(
    { query: 'lithium', provider: 'all', contentType: 'mod', loader: 'fabric', minecraftVersion: '1.21.4' },
    { fetcher: mockFetch }
  );

  assert.equal(res.providers.modrinth.hits.length, 1);
  assert.equal(res.providers.modrinth.hits[0].title, 'Lithium');
  assert.equal(res.providers.curseforge.apiKeyRequired, true);
  assert.equal(res.combined.length, 1);
});

test('unifiedSearch queries CurseForge when API key is provided and retries on 429', async () => {
  clearProviderCache();
  let cfAttempts = 0;
  const mockFetch = async (url, opts) => {
    const u = String(url);
    if (u.startsWith('https://api.modrinth.com/v2/search')) {
      return jsonResponse({ total_hits: 0, hits: [] });
    }
    if (u.startsWith('https://api.curseforge.com/v1/mods/search')) {
      assert.equal(opts.headers['x-api-key'], 'user-cf-key');
      cfAttempts++;
      if (cfAttempts === 1) return new Response('rate limit', { status: 429 });
      return jsonResponse({
        pagination: { totalCount: 1 },
        data: [
          {
            id: 12345,
            slug: 'jei',
            name: 'Just Enough Items',
            summary: 'Recipe viewer',
            downloadCount: 500000,
            allowModDistribution: false,
            links: { websiteUrl: 'https://www.curseforge.com/minecraft/mc-mods/jei' },
          },
        ],
      });
    }
    throw Error('Unexpected URL: ' + u);
  };

  const res = await unifiedSearch(
    { query: 'jei', provider: 'all', contentType: 'mod', curseforgeApiKey: 'user-cf-key', apiKey: 'user-cf-key' },
    { fetcher: mockFetch }
  );
  assert.equal(cfAttempts, 2);
  assert.equal(res.providers.curseforge.hits.length, 1);
  assert.equal(res.providers.curseforge.hits[0].allowModDistribution, false);
});

test('resolveContentPlan & executeContentPlan resolve dependencies, verify SHA-512, install, toggle, pin, and rollback on failure', async () => {
  clearProviderCache();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-content-'));
  try {
    await fs.writeFile(path.join(dir, 'fabric-server-launch.jar'), 'fake-jar');
    await fs.writeFile(path.join(dir, 'server.properties'), 'level-name=myworld\n');
    await fs.mkdir(path.join(dir, 'logs'), { recursive: true });
    await fs.writeFile(
      path.join(dir, 'logs', 'latest.log'),
      '[12:00:00] [main/INFO]: Loading Minecraft 1.21.4 with Fabric Loader 0.16.10\n'
    );
    await fs.mkdir(path.join(dir, 'mods'), { recursive: true });
    await fs.writeFile(path.join(dir, 'mods', 'manual-mod.jar'), 'manual');

    const modBytes = Buffer.from('lithium-jar-bytes');
    const modSha512 = createHash('sha512').update(modBytes).digest('hex');
    const depBytes = Buffer.from('fabric-api-jar-bytes');
    const depSha512 = createHash('sha512').update(depBytes).digest('hex');

    const mockFetch = async (url) => {
      const u = String(url);
      if (u === 'https://api.modrinth.com/v2/project/lithium') {
        return jsonResponse({ id: 'lithium', slug: 'lithium', title: 'Lithium', client_side: 'optional', server_side: 'required' });
      }
      if (u.startsWith('https://api.modrinth.com/v2/project/lithium/version')) {
        return jsonResponse([
          {
            id: 'ver-lit-1',
            project_id: 'lithium',
            version_number: '0.14.0',
            version_type: 'release',
            loaders: ['fabric'],
            game_versions: ['1.21.4'],
            dependencies: [{ project_id: 'fabric-api', type: 'required', dependency_type: 'required' }],
            files: [
              {
                primary: true,
                filename: 'lithium-0.14.0.jar',
                url: 'https://cdn.modrinth.com/data/lithium/lithium-0.14.0.jar',
                size: modBytes.length,
                hashes: { sha512: modSha512 },
              },
            ],
          },
        ]);
      }
      if (u === 'https://api.modrinth.com/v2/project/fabric-api') {
        return jsonResponse({ id: 'fabric-api', slug: 'fabric-api', title: 'Fabric API', client_side: 'optional', server_side: 'required' });
      }
      if (u.startsWith('https://api.modrinth.com/v2/project/fabric-api/version')) {
        return jsonResponse([
          {
            id: 'ver-fapi-1',
            project_id: 'fabric-api',
            version_number: '0.110.0',
            version_type: 'release',
            loaders: ['fabric'],
            game_versions: ['1.21.4'],
            dependencies: [],
            files: [
              {
                primary: true,
                filename: 'fabric-api-0.110.0.jar',
                url: 'https://cdn.modrinth.com/data/fabric-api/fabric-api-0.110.0.jar',
                size: depBytes.length,
                hashes: { sha512: depSha512 },
              },
            ],
          },
        ]);
      }
      if (u === 'https://cdn.modrinth.com/data/lithium/lithium-0.14.0.jar') {
        return new Response(modBytes, { status: 200 });
      }
      if (u === 'https://cdn.modrinth.com/data/fabric-api/fabric-api-0.110.0.jar') {
        return new Response(depBytes, { status: 200 });
      }
      throw Error('Unexpected URL: ' + u);
    };

    const ctx = await detectServerContext(dir);
    assert.equal(ctx.loader, 'fabric');
    assert.equal(ctx.minecraftVersion, '1.21.4');
    assert.equal(ctx.levelName, 'myworld');

    const plan = await resolveContentPlan({
      serverDir: dir,
      requests: [{ provider: 'modrinth', projectId: 'lithium', contentType: 'mod' }],
      fetcher: mockFetch,
    });
    assert.equal(plan.actions.length, 2);
    assert.equal(plan.actions[0].filename, 'lithium-0.14.0.jar');
    assert.equal(plan.actions[1].filename, 'fabric-api-0.110.0.jar');
    assert.equal(plan.actions[1].isDependency, true);

    const execRes = await executeContentPlan({ serverDir: dir, plan, fetcher: mockFetch });
    assert.equal(execRes.installed.length, 2);

    const listed = await listInstalledContent(dir);
    const manual = listed.items.find((i) => i.filename === 'manual-mod.jar');
    const lithium = listed.items.find((i) => i.filename === 'lithium-0.14.0.jar');
    assert.equal(manual.manual, true);
    assert.equal(lithium.manual, false);
    assert.equal(lithium.enabled, true);

    await toggleContentEnabled(dir, 'mod', 'lithium-0.14.0.jar', false);
    const afterDisable = await listInstalledContent(dir);
    assert.ok(afterDisable.items.some((i) => i.filename === 'lithium-0.14.0.jar.disabled' && !i.enabled));

    await pinContent(dir, 'lithium-0.14.0.jar.disabled', true);
    await assert.rejects(() => removeContent(dir, 'mod', 'lithium-0.14.0.jar.disabled', { confirmed: false }), /confirmation/i);
    await removeContent(dir, 'mod', 'lithium-0.14.0.jar.disabled', { confirmed: true });

    // Verify rollback on hash mismatch
    const badPlan = {
      actions: [
        {
          action: 'install',
          provider: 'modrinth',
          projectId: 'badmod',
          slug: 'badmod',
          title: 'Bad Mod',
          contentType: 'mod',
          versionId: 'v1',
          versionNumber: '1.0',
          filename: 'badmod.jar',
          targetDir: path.join(dir, 'mods'),
          targetPath: path.join(dir, 'mods', 'badmod.jar'),
          url: 'https://cdn.modrinth.com/data/lithium/lithium-0.14.0.jar',
          hashes: { sha512: '0'.repeat(128) },
        },
      ],
    };
    await assert.rejects(() => executeContentPlan({ serverDir: dir, plan: badPlan, fetcher: mockFetch }), /rolled back/i);
    const badExists = await fs.lstat(path.join(dir, 'mods', 'badmod.jar')).then(() => true).catch(() => false);
    assert.equal(badExists, false);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('selectBestCompatibleVersion prefers release over beta and matches loader/mc', () => {
  const chosen = selectBestCompatibleVersion(
    [
      { versionId: 'b', versionType: 'beta', loaders: ['fabric'], gameVersions: ['1.21.4'], datePublished: '2026-02-01' },
      { versionId: 'r', versionType: 'release', loaders: ['fabric'], gameVersions: ['1.21.4'], datePublished: '2026-01-01' },
    ],
    { loader: 'fabric', minecraftVersion: '1.21.4' }
  );
  assert.equal(chosen.versionId, 'r');
});
