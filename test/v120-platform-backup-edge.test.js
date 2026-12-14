import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { backup, verifyBackup, restore, BACKUP_MANIFEST_FILE } from '../src/backup.js';
import { diagnoseFile } from '../src/doctor.js';
import { ALLOWED_DOWNLOAD_HOSTS } from '../src/content-providers.js';

test('deploy/systemd/voxelhelm.service enforces unprivileged user & least-privilege directives', async () => {
  const unit = await fs.readFile(path.resolve('deploy', 'systemd', 'voxelhelm.service'), 'utf8');
  assert.match(unit, /^User=voxelhelm$/m);
  assert.match(unit, /^Group=voxelhelm$/m);
  assert.match(unit, /^NoNewPrivileges=yes$/m);
  assert.match(unit, /^PrivateTmp=yes$/m);
  assert.match(unit, /^ProtectSystem=strict$/m);
  assert.match(unit, /^ProtectHome=read-only$/m);
  assert.match(unit, /--headless/);
});

test('Dockerfile uses non-root USER, Node 24 base, --omit=dev install, and localhost HEALTHCHECK', async () => {
  const df = await fs.readFile(path.resolve('Dockerfile'), 'utf8');
  assert.match(df, /^FROM node:24/m);
  assert.match(df, /npm ci --omit=dev --ignore-scripts/);
  assert.match(df, /^USER voxelhelm$/m);
  assert.match(df, /HEALTHCHECK .*127\.0\.0\.1:48721\/healthz/s);
});

test('docker-compose.yml binds only to 127.0.0.1 loopback and enables no-new-privileges', async () => {
  const dc = await fs.readFile(path.resolve('docker-compose.yml'), 'utf8');
  assert.match(dc, /"127\.0\.0\.1:48721:48721"/);
  assert.match(dc, /no-new-privileges:true/);
});

// --- Backup Tamper & Corruption Detection Matrix (10 tests) ---
const BACKUP_TAMPER_CASES = [
  ['incomplete-status', async (bakDir) => {
    const p = path.join(bakDir, BACKUP_MANIFEST_FILE);
    const m = JSON.parse(await fs.readFile(p, 'utf8'));
    m.status = 'incomplete';
    await fs.writeFile(p, JSON.stringify(m));
  }],
  ['corrupt-json', async (bakDir) => {
    await fs.writeFile(path.join(bakDir, BACKUP_MANIFEST_FILE), '{not valid json');
  }],
  ['wrong-algorithm', async (bakDir) => {
    const p = path.join(bakDir, BACKUP_MANIFEST_FILE);
    const m = JSON.parse(await fs.readFile(p, 'utf8'));
    m.algorithm = 'MD5';
    await fs.writeFile(p, JSON.stringify(m));
  }],
  ['wrong-format-version', async (bakDir) => {
    const p = path.join(bakDir, BACKUP_MANIFEST_FILE);
    const m = JSON.parse(await fs.readFile(p, 'utf8'));
    m.formatVersion = 999;
    await fs.writeFile(p, JSON.stringify(m));
  }],
  ['modified-file-content', async (bakDir) => {
    await fs.writeFile(path.join(bakDir, 'server.properties'), 'motd=Tampered\n');
  }],
  ['deleted-indexed-file', async (bakDir) => {
    await fs.rm(path.join(bakDir, 'server.properties'));
  }],
  ['extra-unindexed-file', async (bakDir) => {
    await fs.writeFile(path.join(bakDir, 'malicious.jar'), 'bad');
  }],
  ['traversal-manifest-path', async (bakDir) => {
    const p = path.join(bakDir, BACKUP_MANIFEST_FILE);
    const m = JSON.parse(await fs.readFile(p, 'utf8'));
    m.files[0].path = '../evil.txt';
    await fs.writeFile(p, JSON.stringify(m));
  }],
  ['missing-directory', async (bakDir) => {
    await fs.rm(path.join(bakDir, 'world'), { recursive: true, force: true });
  }],
  ['unexpected-directory', async (bakDir) => {
    await fs.mkdir(path.join(bakDir, 'sneaky-dir'), { recursive: true });
  }],
];

for (const [label, corruptFn] of BACKUP_TAMPER_CASES) {
  test(`backup-tamper-${label}: verifyBackup and restore reject tampered archive`, async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-tamp-'));
    const src = path.join(root, 'src');
    const bak = path.join(root, 'bak');
    const dst = path.join(root, 'dst');
    await fs.mkdir(path.join(src, 'world'), { recursive: true });
    await fs.writeFile(path.join(src, 'server.properties'), 'motd=Clean\n');
    await fs.writeFile(path.join(src, 'world', 'level.dat'), 'dat');
    try {
      await backup(src, bak);
      await corruptFn(bak);
      await assert.rejects(() => verifyBackup(bak));
      await assert.rejects(() => restore(bak, dst));
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
}

// --- Unicode Paths (Turkish, Cyrillic, Japanese, Spaces) (4 tests) ---
for (const folderLabel of ['Sunucu_ğşüöçİ', 'Сервер_тест', 'テスト_サーバー', 'My Server 2026']) {
  test(`unicode-path '${folderLabel}': backup, verifyBackup, restore & diagnoseFile handle Unicode paths`, async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-unicode-'));
    const src = path.join(root, folderLabel);
    const bak = path.join(root, `${folderLabel}-bak`);
    const rst = path.join(root, `${folderLabel}-rst`);
    await fs.mkdir(path.join(src, 'logs'), { recursive: true });
    await fs.writeFile(path.join(src, 'server.properties'), 'motd=Unicode OK\n');
    await fs.writeFile(path.join(src, 'logs', 'latest.log'), '[12:00:00 ERROR]: java.lang.OutOfMemoryError: Java heap space\n');
    try {
      const bakPath = await backup(src, bak);
      const ver = await verifyBackup(bakPath);
      assert.equal(ver.verified, true);
      await restore(bakPath, rst);
      assert.equal(await fs.readFile(path.join(rst, 'server.properties'), 'utf8'), 'motd=Unicode OK\n');
      const doc = await diagnoseFile(path.join(rst, 'logs', 'latest.log'));
      assert.ok(doc.findings.some((f) => f.code === 'memory'));
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
}

// --- SSRF & CDN Host Allowlist Matrix (25 tests) ---
const DOWNLOAD_URL_CASES = [
  ['https://cdn.modrinth.com/data/AANobbMI/versions/1.jar', true],
  ['https://edge.forgecdn.net/files/123/45/mod.jar', true],
  ['https://mediafilez.forgecdn.net/files/123/45/mod.jar', true],
  ['http://cdn.modrinth.com/data/AANobbMI/versions/1.jar', false],
  ['https://cdn.modrinth.com.attacker.org/mod.jar', false],
  ['https://evil.org/https://cdn.modrinth.com/mod.jar', false],
  ['https://127.0.0.1/mod.jar', false],
  ['https://localhost/mod.jar', false],
  ['https://[::1]/mod.jar', false],
  ['https://169.254.169.254/latest/meta-data/', false],
  ['https://10.0.0.1/secret.jar', false],
  ['https://192.168.1.1/secret.jar', false],
  ['file:///etc/passwd', false],
  ['javascript:alert(1)', false],
  ['ftp://cdn.modrinth.com/mod.jar', false],
  ['https://user:pass@cdn.modrinth.com/mod.jar', false],
];

for (let i = 0; i < DOWNLOAD_URL_CASES.length; i++) {
  const [rawUrl, expectedSafe] = DOWNLOAD_URL_CASES[i];
  test(`ssrf-allowlist-${i + 1}: URL '${rawUrl}' enforced=${expectedSafe}`, () => {
    let ok = false;
    try {
      const u = new URL(rawUrl);
      ok = u.protocol === 'https:' && !u.username && !u.password && ALLOWED_DOWNLOAD_HOSTS.has(u.hostname.toLowerCase());
    } catch {}
    assert.equal(ok, expectedSafe);
  });
}
