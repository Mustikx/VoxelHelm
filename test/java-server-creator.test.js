import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recommendedJavaForMinecraft, parseJavaMajorVersion } from '../src/java-manager.js';
import { createServerInstance, listTemplates, saveTemplate, SUPPORTED_DISTRIBUTIONS } from '../src/server-creator.js';

test('recommendedJavaForMinecraft maps MC versions accurately', () => {
  assert.equal(recommendedJavaForMinecraft('1.21.4'), 21);
  assert.equal(recommendedJavaForMinecraft('1.20.5'), 21);
  assert.equal(recommendedJavaForMinecraft('1.20.4'), 17);
  assert.equal(recommendedJavaForMinecraft('1.18.2'), 17);
  assert.equal(recommendedJavaForMinecraft('1.16.5'), 8);
  assert.equal(parseJavaMajorVersion('openjdk version "21.0.5"'), 21);
  assert.equal(parseJavaMajorVersion('java version "1.8.0_412"'), 8);
});

test('createServerInstance downloads Paper JAR with SHA-256 verification and never auto-accepts EULA', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-srv-'));
  try {
    const jarBytes = Buffer.from('paper-jar-binary');
    const sha256 = createHash('sha256').update(jarBytes).digest('hex');

    const mockFetch = async (url) => {
      const u = String(url);
      if (u === 'https://fill.papermc.io/v3/projects/paper') {
        return new Response(JSON.stringify({ versions: { '1.21': ['1.21.4', '1.21.1'] } }), { status: 200 });
      }
      if (u === 'https://fill.papermc.io/v3/projects/paper/versions/1.21.4/builds') {
        return new Response(
          JSON.stringify([
            {
              id: 120,
              channel: 'STABLE',
              downloads: {
                'server:default': {
                  name: 'paper-1.21.4-120.jar',
                  checksums: { sha256 },
                  url: 'https://fill-data.papermc.io/v1/objects/abc/paper-1.21.4-120.jar',
                },
              },
            },
          ]),
          { status: 200 }
        );
      }
      if (u === 'https://fill-data.papermc.io/v1/objects/abc/paper-1.21.4-120.jar') {
        return new Response(jarBytes, { status: 200 });
      }
      throw Error('Unexpected URL: ' + u);
    };

    const created = await createServerInstance({
      targetDir: path.join(dir, 'my-paper'),
      name: 'My Paper',
      distribution: 'paper',
      minecraftVersion: '1.21.4',
      properties: { gamemode: 'survival' },
      eulaAccepted: false,
      fetcher: mockFetch,
    });

    assert.equal(created.distribution, 'paper');
    assert.equal(created.jar, 'paper-1.21.4-120.jar');
    const eulaExists = await fs.lstat(path.join(dir, 'my-paper', 'eula.txt')).then(() => true).catch(() => false);
    assert.equal(eulaExists, false);
    assert.ok(SUPPORTED_DISTRIBUTIONS.includes('velocity'));
    assert.ok(SUPPORTED_DISTRIBUTIONS.includes('bungeecord'));

    await assert.rejects(
      () => createServerInstance({ targetDir: path.join(dir, 'bad'), distribution: 'paper', eulaAccepted: 'auto', fetcher: mockFetch }),
      /Automatic EULA/i
    );

    const tpl = await saveTemplate(dir, { id: 'custom-smp', name: 'Custom SMP', distribution: 'purpur', memoryMb: 3072 });
    assert.equal(tpl.id, 'custom-smp');
    const allTemplates = await listTemplates(dir);
    assert.ok(allTemplates.some((t) => t.id === 'custom-smp' && !t.builtin));
    assert.ok(allTemplates.some((t) => t.id === 'vanilla-survival' && t.builtin));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
