import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { extractTarGzSafely } from '../src/java-manager.js';
import { readModJar } from '../src/archive.js';

function tarHeaderWithPrefix({ name, prefix = '', size = 0, type = '0', mode = 0o644, rawSizeField = null, corruptChecksum = false }) {
  const h = Buffer.alloc(512, 0);
  Buffer.from(name, 'utf8').copy(h, 0);
  Buffer.from(mode.toString(8).padStart(7, '0'), 'ascii').copy(h, 100);
  Buffer.from('0000000', 'ascii').copy(h, 108);
  Buffer.from('0000000', 'ascii').copy(h, 116);
  if (rawSizeField) {
    Buffer.from(rawSizeField).copy(h, 124);
  } else {
    Buffer.from(size.toString(8).padStart(11, '0'), 'ascii').copy(h, 124);
  }
  Buffer.from('00000000000', 'ascii').copy(h, 136);
  h.fill(0x20, 148, 156);
  h[156] = type.charCodeAt(0);
  Buffer.from('ustar', 'ascii').copy(h, 257);
  Buffer.from('00', 'ascii').copy(h, 263);
  if (prefix) Buffer.from(prefix, 'utf8').copy(h, 345);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += h[i];
  if (corruptChecksum) sum += 1;
  Buffer.from(sum.toString(8).padStart(6, '0') + '\0 ', 'ascii').copy(h, 148);
  return h;
}

function packEntry(opts, body = Buffer.alloc(0)) {
  const h = tarHeaderWithPrefix({ ...opts, size: opts.rawSizeField ? 0 : body.length });
  const pad = (512 - (body.length % 512)) % 512;
  return Buffer.concat([h, body, Buffer.alloc(pad, 0)]);
}

function makeStoredZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, content } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const local = Buffer.alloc(30 + nameBuf.length + data.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    data.copy(local, 30 + nameBuf.length);
    locals.push(local);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centrals.push(central);
    offset += local.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

for (const [label, opts, regex] of [
  ['character device entry (type 3)', { name: 'dev/null', type: '3' }, /Unsupported link or device/],
  ['block device entry (type 4)', { name: 'dev/sda', type: '4' }, /Unsupported link or device/],
  ['FIFO pipe entry (type 6)', { name: 'dev/fifo', type: '6' }, /Unsupported link or device/],
  ['GNU LongLink entry (type K)', { name: 'sub/link', type: 'K' }, /Unsupported link or device/],
  ['USTAR prefix traversal', { name: 'java', prefix: '../outside' }, /Unsafe archive entry/],
  ['Windows drive-letter segment', { name: 'C:/Windows/evil.txt' }, /Unsafe archive entry/],
  ['non-octal size field corruption', { name: 'bad.txt', rawSizeField: Buffer.from('not-octal!!\0') }, /Invalid tar header field/],
  ['base-256 >MAX_SAFE_INTEGER size overflow', { name: 'huge.bin', rawSizeField: Buffer.from([0x80, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]) }, /exceeds safe bounds/],
  ['checksum off-by-one corruption', { name: 'badsum.txt', corruptChecksum: true }, /checksum/i],
]) {
  test(`TAR negative guard rejects ${label}`, async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-tar-neg-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const tgz = path.join(dir, 'case.tar.gz');
    await fs.writeFile(tgz, gzipSync(Buffer.concat([packEntry(opts), Buffer.alloc(1024)])));
    await assert.rejects(extractTarGzSafely(tgz, path.join(dir, 'out')), regex);
  });
}

test('TAR rejects directory colliding over an existing extracted file', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-tar-dircol-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const tgz = path.join(dir, 'dircol.tar.gz');
  await fs.writeFile(
    tgz,
    gzipSync(
      Buffer.concat([
        packEntry({ name: 'jdk/bin', type: '0' }, Buffer.from('binary')),
        packEntry({ name: 'jdk/bin/', type: '5' }),
        Buffer.alloc(1024),
      ])
    )
  );
  await assert.rejects(extractTarGzSafely(tgz, path.join(dir, 'out')), /Duplicate or colliding/);
});

test('TAR rejects file colliding over an existing extracted directory', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-tar-filecol-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const tgz = path.join(dir, 'filecol.tar.gz');
  await fs.writeFile(
    tgz,
    gzipSync(
      Buffer.concat([
        packEntry({ name: 'jdk/bin/', type: '5' }),
        packEntry({ name: 'jdk/bin', type: '0' }, Buffer.from('file')),
        Buffer.alloc(1024),
      ])
    )
  );
  await assert.rejects(extractTarGzSafely(tgz, path.join(dir, 'out')), /Duplicate or colliding/);
});

test('TAR rejects PAX negative size and spoofed oversized PAX declaration', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-tar-paxsz-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const negBody = '12 size=-5\n';
  const negPax = `${Buffer.byteLength(negBody) + 3} ${negBody}`;
  const tgzNeg = path.join(dir, 'neg-pax.tar.gz');
  await fs.writeFile(
    tgzNeg,
    gzipSync(
      Buffer.concat([
        packEntry({ name: 'pax', type: 'x' }, Buffer.from(negPax, 'utf8')),
        packEntry({ name: 'file.txt', type: '0' }, Buffer.from('ok')),
        Buffer.alloc(1024),
      ])
    )
  );
  // Note: calculate exact record length for 'size=-5\n' (length 8 -> '11 size=-5\n' is 11 chars!)
  await fs.writeFile(
    tgzNeg,
    gzipSync(
      Buffer.concat([
        packEntry({ name: 'pax', type: 'x' }, Buffer.from('11 size=-5\n', 'utf8')),
        packEntry({ name: 'file.txt', type: '0' }, Buffer.from('ok')),
        Buffer.alloc(1024),
      ])
    )
  );
  await assert.rejects(extractTarGzSafely(tgzNeg, path.join(dir, 'out-neg')), /exceeds safe bounds|Malformed/);

  const bigPax = path.join(dir, 'big-pax.tar.gz');
  const rec = 'size=999999999\n';
  const paxRec = `${Buffer.byteLength(rec) + 3} ${rec}`;
  await fs.writeFile(
    bigPax,
    gzipSync(
      Buffer.concat([
        packEntry({ name: 'pax', type: 'x' }, Buffer.from(paxRec, 'utf8')),
        packEntry({ name: 'file.txt', type: '0' }, Buffer.from('ok')),
        Buffer.alloc(1024),
      ])
    )
  );
  await assert.rejects(extractTarGzSafely(bigPax, path.join(dir, 'out-big'), { maxBytes: 4096 }), /exceeds safe bounds|exceeds maximum/);
});

test('TAR rejects corrupt gzip streams cleanly and accepts empty zero-terminated archive', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-tar-empty-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const corruptGz = path.join(dir, 'corrupt.tar.gz');
  await fs.writeFile(corruptGz, Buffer.from('not-a-gzip-file'));
  await assert.rejects(extractTarGzSafely(corruptGz, path.join(dir, 'out-bad')));

  const emptyTar = path.join(dir, 'empty.tar.gz');
  await fs.writeFile(emptyTar, gzipSync(Buffer.alloc(1024, 0)));
  await extractTarGzSafely(emptyTar, path.join(dir, 'out-empty'));
  assert.deepEqual(await fs.readdir(path.join(dir, 'out-empty')), []);
});

test('archive readModJar rejects YAML anchor bombs, malformed Fabric metadata, missing nested jars, and >4096 entries', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-jar-neg-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const yamlBomb = path.join(dir, 'yaml-bomb.jar');
  await fs.writeFile(
    yamlBomb,
    makeStoredZip([
      {
        name: 'plugin.yml',
        content: 'name: test\nversion: 1.0\na: &a ["x"]\nb: *a\n',
      },
    ])
  );
  await assert.rejects(readModJar(yamlBomb), /alias/i);

  const missingNested = path.join(dir, 'missing-nested.jar');
  await fs.writeFile(
    missingNested,
    makeStoredZip([
      {
        name: 'fabric.mod.json',
        content: JSON.stringify({ id: 'mod', version: '1.0', jars: [{ file: 'META-INF/jars/missing.jar' }] }),
      },
    ])
  );
  await assert.rejects(readModJar(missingNested), /missing/i);

  const badFabric = path.join(dir, 'bad-fabric.jar');
  await fs.writeFile(
    badFabric,
    makeStoredZip([{ name: 'fabric.mod.json', content: JSON.stringify({ id: 123 }) }])
  );
  await assert.rejects(readModJar(badFabric), /Invalid Fabric metadata/);

  const zipMany = path.join(dir, 'many.jar');
  const entries = [];
  for (let i = 0; i < 4098; i++) entries.push({ name: `c/${i}.class`, content: 'x' });
  await fs.writeFile(zipMany, makeStoredZip(entries));
  await assert.rejects(readModJar(zipMany), /Too many archive entries/);
});

test('archive readModJar enforces nested JAR depth limit (depth > 3)', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-jar-depth-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  let inner = makeStoredZip([{ name: 'fabric.mod.json', content: JSON.stringify({ id: 'leaf', version: '1.0' }) }]);
  for (let lvl = 4; lvl >= 0; lvl--) {
    inner = makeStoredZip([
      { name: 'fabric.mod.json', content: JSON.stringify({ id: `lvl${lvl}`, version: '1.0', jars: [{ file: `META-INF/jars/n${lvl}.jar` }] }) },
      { name: `META-INF/jars/n${lvl}.jar`, content: inner },
    ]);
  }
  const jarPath = path.join(dir, 'deep.jar');
  await fs.writeFile(jarPath, inner);
  await assert.rejects(readModJar(jarPath), /depth limit/);
});
