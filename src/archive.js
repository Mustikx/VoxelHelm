import { createHash } from 'node:crypto';
import yauzl from 'yauzl';
import { parse as toml } from 'smol-toml';
import { parse as yaml } from 'yaml';
import { promises as fs } from 'node:fs';

const META = new Set([
  'fabric.mod.json',
  'quilt.mod.json',
  'META-INF/mods.toml',
  'META-INF/neoforge.mods.toml',
  'plugin.yml',
  'paper-plugin.yml',
  'META-INF/jarjar/metadata.json',
]);
const MAX_FILE = 64 * 1024 * 1024;
const MAX_META = 1024 * 1024;
const MAX_NESTED = 16 * 1024 * 1024;
const MAX_BUDGET = 32 * 1024 * 1024;

async function readArchive(buffer, budget, depth = 0) {
  if (depth > 3) throw Error('Nested JAR depth limit exceeded');
  const zip = await new Promise((resolve, reject) =>
    yauzl.fromBuffer(buffer, { lazyEntries: true, validateEntrySizes: true }, (e, z) => (e ? reject(e) : resolve(z)))
  );
  const entries = new Map();
  let count = 0;
  await new Promise((resolve, reject) => {
    zip.on('error', reject);
    zip.on('end', resolve);
    zip.on('entry', (entry) => {
      if (++count > 4096) {
        zip.close();
        return reject(Error('Too many archive entries'));
      }
      if (META.has(entry.fileName) || entry.fileName.toLowerCase().endsWith('.jar')) {
        if (entries.has(entry.fileName)) {
          zip.close();
          return reject(Error('Duplicate archive entry'));
        }
        entries.set(entry.fileName, entry);
      }
      zip.readEntry();
    });
    zip.readEntry();
  });

  const z = await new Promise((resolve, reject) =>
    yauzl.fromBuffer(buffer, { lazyEntries: true, autoClose: false, validateEntrySizes: true }, (e, x) =>
      e ? reject(e) : resolve(x)
    )
  );

  async function bytes(entry, limit) {
    if (entry.uncompressedSize > limit || entry.compressedSize > limit) throw Error('Archive entry exceeds size limit');
    if (budget.bytes + entry.uncompressedSize > MAX_BUDGET) throw Error('Archive analysis budget exceeded');
    const stream = await new Promise((resolve, reject) =>
      z.openReadStream(entry, (e, x) => (e ? reject(e) : resolve(x)))
    );
    const chunks = [];
    let n = 0;
    for await (const c of stream) {
      n += c.length;
      budget.bytes += c.length;
      if (n > limit) throw Error('Expanded entry exceeds size limit');
      if (budget.bytes > MAX_BUDGET) throw Error('Archive analysis budget exceeded');
      chunks.push(c);
    }
    return Buffer.concat(chunks);
  }

  const out = [];
  try {
    const get = async (n) => (entries.has(n) ? (await bytes(entries.get(n), MAX_META)).toString('utf8') : null);
    let text = await get('fabric.mod.json');
    let nested = [];
    if (text) {
      const m = JSON.parse(text);
      if (typeof m?.id !== 'string' || typeof m?.version !== 'string') throw Error('Invalid Fabric metadata');
      out.push({
        loader: 'fabric',
        id: m.id,
        version: m.version,
        environment: m.environment || '*',
        depends: m.depends || {},
        recommends: m.recommends || {},
        breaks: m.breaks || {},
        conflicts: m.conflicts || {},
        provides: Array.isArray(m.provides) ? m.provides : [],
      });
      nested = (Array.isArray(m.jars) ? m.jars : [])
        .map((x) => x?.file)
        .filter((x) => typeof x === 'string' && x.toLowerCase().endsWith('.jar'));
    }

    text = await get('quilt.mod.json');
    if (text) {
      const q = JSON.parse(text);
      const m = q?.quilt_loader;
      if (!m || typeof m.id !== 'string' || typeof m.version !== 'string') throw Error('Invalid Quilt metadata');
      out.push({
        loader: 'quilt',
        id: m.id,
        version: m.version,
        rawDepends: m.depends || [],
        environment: q.minecraft?.environment || '*',
      });
      nested.push(
        ...(Array.isArray(m.jars) ? m.jars : []).filter((x) => typeof x === 'string' && x.toLowerCase().endsWith('.jar'))
      );
    }

    for (const [name, loader] of [
      ['META-INF/mods.toml', 'forge'],
      ['META-INF/neoforge.mods.toml', 'neoforge'],
    ]) {
      text = await get(name);
      if (!text) continue;
      const t = toml(text);
      const modsList = Array.isArray(t?.mods) ? t.mods : [];
      for (const m of modsList) {
        if (!m || typeof m.modId !== 'string') throw Error('Invalid Forge metadata');
        out.push({
          loader,
          id: m.modId,
          version: String(m.version || 'unknown'),
          rawDepends: t.dependencies?.[m.modId] || [],
          loaderVersion: t.loaderVersion,
          javaVersion: t.features?.[m.modId]?.java_version,
        });
      }
    }

    for (const [name, loader] of [
      ['plugin.yml', 'bukkit'],
      ['paper-plugin.yml', 'paper'],
    ]) {
      text = await get(name);
      if (!text) continue;
      const m = yaml(text, { maxAliasCount: 0 });
      if (!m || typeof m.name !== 'string') throw Error('Invalid plugin metadata');
      out.push({
        loader,
        id: m.name,
        version: String(m.version || 'unknown'),
        dependsPlugins: Array.isArray(m.depend) ? m.depend : [],
        provides: Array.isArray(m.provides) ? m.provides : [],
        paperDependencies: m.dependencies || {},
        apiVersion: String(m['api-version'] || 'unknown'),
      });
    }

    text = await get('META-INF/jarjar/metadata.json');
    if (text && out.some((mod) => mod.loader === 'forge' || mod.loader === 'neoforge')) {
      const index = JSON.parse(text);
      if (!Array.isArray(index?.jars)) throw Error('Invalid Jar-in-Jar metadata');
      for (const entry of index.jars) {
        if (typeof entry?.path !== 'string' || !entry.path.startsWith('META-INF/jarjar/') || !entry.path.endsWith('.jar')) {
          throw Error('Invalid Jar-in-Jar path');
        }
        nested.push(entry.path);
      }
    }

    const clientParent = out.some((mod) => mod.loader === 'fabric' && mod.environment === 'client');
    for (const name of new Set(nested)) {
      if (!entries.has(name)) throw Error('Declared nested JAR missing: ' + name);
      const inner = await bytes(entries.get(name), MAX_NESTED);
      out.push(
        ...(await readArchive(inner, budget, depth + 1)).map((m) => ({
          ...m,
          nestedIn: m.nestedIn ? name + '!/' + m.nestedIn : name,
          parentClientOnly: clientParent || m.parentClientOnly || false,
        }))
      );
    }
    return out;
  } finally {
    z.close();
  }
}

export async function readModJar(file) {
  const st = await fs.lstat(file);
  if (!st.isFile() || st.isSymbolicLink()) throw Error('Expected regular JAR file');
  if (st.size > MAX_FILE) throw Error('JAR exceeds 64 MiB');
  const data = await fs.readFile(file);
  if (data.length > MAX_FILE) throw Error('JAR exceeds 64 MiB');
  const mods = await readArchive(data, { bytes: 0 });
  const sha512 = createHash('sha512').update(data).digest('hex');
  return mods.map((mod) => ({ ...mod, sha512 }));
}
