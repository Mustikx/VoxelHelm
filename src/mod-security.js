import { promises as fs, constants } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import yauzl from 'yauzl';
import { requirePermission } from './authorization.js';

const MAX_JAR = 64 * 1024 * 1024, MAX_FILES = 512, MAX_ENTRIES = 4096, MAX_COORDS = 256;
const MAX_NESTED = 16, MAX_NESTED_SIZE = 8 * 1024 * 1024, MAX_NESTED_TOTAL = 16 * 1024 * 1024;
const MAX_METADATA = 16 * 1024, MAX_RESPONSE = 2 * 1024 * 1024, MAX_PAGES = 3, MAX_VULNS = 500;
const ENDPOINT = 'https://api.osv.dev/v1/querybatch';
function failure(code, message) { return Object.assign(new Error(message), { code }); }
function cancelled(signal) { if (signal?.aborted) throw failure('CANCELLED', 'Security scan cancelled'); }
function sameFile(a, b) { return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs; }
async function readJar(file, stat, signal) {
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    if (!sameFile(stat, await handle.stat())) throw failure('SOURCE_CHANGED', 'JAR changed');
    const chunks = []; let size = 0; const hash = createHash('sha256');
    for (;;) {
      cancelled(signal);
      const buffer = Buffer.allocUnsafe(64 * 1024);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      size += bytesRead;
      if (size > MAX_JAR || size > stat.size) throw failure('SOURCE_CHANGED', 'JAR changed');
      const chunk = buffer.subarray(0, bytesRead); chunks.push(chunk); hash.update(chunk);
    }
    if (size !== stat.size || !sameFile(stat, await handle.stat()) || !sameFile(stat, await fs.lstat(file))) throw failure('SOURCE_CHANGED', 'JAR changed');
    return { buffer: Buffer.concat(chunks), sha256: hash.digest('hex') };
  } finally { await handle.close(); }
}
function coordinate(text, group, artifact) {
  const values = new Map();
  for (const line of text.split(/\r\n|\n|\r/)) {
    const clean = line.trim();
    if (!clean || clean.startsWith('#') || clean.startsWith('!')) continue;
    const match = /^([A-Za-z][A-Za-z0-9]*)\s*[:=]\s*(.*?)\s*$/.exec(clean);
    if (!match || values.has(match[1]) || match[2].includes('\\')) return null;
    values.set(match[1], match[2]);
  }
  const version = values.get('version');
  if (values.get('groupId') !== group || values.get('artifactId') !== artifact ||
      !/^[A-Za-z0-9][A-Za-z0-9_.+-]{0,127}$/.test(version || '')) return null;
  return { name: group + ':' + artifact, version };
}
async function extractCoordinates(buffer, signal, depth = 0, budget = { entries: 0, nestedBytes: 0 }) {
  const zip = await new Promise((resolve, reject) => yauzl.fromBuffer(buffer, { lazyEntries: true, autoClose: false, validateEntrySizes: true }, (err, value) => err ? reject(err) : resolve(value)));
  try {
    const entries = [], nestedEntries = [], names = new Set(), nestedNames = new Set(); let nested = false, nestedIncomplete = false;
    await new Promise((resolve, reject) => {
      let done = false;
      const finish = error => { if (done) return; done = true; error ? reject(error) : resolve(); };
      zip.on('error', finish);
      zip.on('end', () => finish());
      zip.on('entry', entry => {
        try {
          cancelled(signal);
          if (++budget.entries > MAX_ENTRIES) throw failure('LIMIT_EXCEEDED', 'Too many archive entries');
          if (entry.fileName.toLowerCase().endsWith('.jar')) {
            nested = true;
            if (depth > 0 || nestedNames.has(entry.fileName) || nestedEntries.length >= MAX_NESTED) nestedIncomplete = true;
            else { nestedNames.add(entry.fileName); nestedEntries.push(entry); }
          }
          const match = /^META-INF\/maven\/([A-Za-z0-9][A-Za-z0-9_.-]{0,127})\/([A-Za-z0-9][A-Za-z0-9_.-]{0,127})\/pom\.properties$/.exec(entry.fileName);
          if (match) {
            if (names.has(entry.fileName) || entries.length >= MAX_COORDS) throw failure('LIMIT_EXCEEDED', 'Too many or duplicate Maven descriptors');
            names.add(entry.fileName); entries.push({ entry, group: match[1], artifact: match[2] });
          }
          zip.readEntry();
        } catch (error) { finish(error); }
      });
      zip.readEntry();
    });
    const result = []; let invalid = false;
    for (const { entry, group, artifact } of entries) {
      cancelled(signal);
      if (entry.uncompressedSize > MAX_METADATA || entry.compressedSize > 64 * 1024) throw failure('LIMIT_EXCEEDED', 'Maven descriptor too large');
      const stream = await new Promise((resolve, reject) => zip.openReadStream(entry, (err, value) => err ? reject(err) : resolve(value)));
      const chunks = []; let size = 0;
      for await (const chunk of stream) {
        cancelled(signal); size += chunk.length;
        if (size > MAX_METADATA) { stream.destroy(); throw failure('LIMIT_EXCEEDED', 'Maven descriptor too large'); }
        chunks.push(chunk);
      }
      let text;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)); } catch { invalid = true; continue; }
      const value = coordinate(text, group, artifact);
      if (value) result.push(value); else invalid = true;
    }
    for (const entry of nestedEntries) {
      cancelled(signal);
      if (entry.uncompressedSize > MAX_NESTED_SIZE || entry.compressedSize > MAX_NESTED_SIZE || budget.nestedBytes + entry.uncompressedSize > MAX_NESTED_TOTAL) { nestedIncomplete = true; continue; }
      budget.nestedBytes += entry.uncompressedSize;
      try {
        const stream = await new Promise((resolve, reject) => zip.openReadStream(entry, (err, value) => err ? reject(err) : resolve(value)));
        const chunks = []; let size = 0;
        for await (const chunk of stream) {
          cancelled(signal); size += chunk.length;
          if (size > entry.uncompressedSize || size > MAX_NESTED_SIZE) { stream.destroy(); throw failure('LIMIT_EXCEEDED', 'Nested archive too large'); }
          chunks.push(chunk);
        }
        if (size !== entry.uncompressedSize) throw failure('INVALID_ARCHIVE', 'Nested archive changed');
        const child = await extractCoordinates(Buffer.concat(chunks), signal, depth + 1, budget);
        result.push(...child.coordinates); invalid ||= child.invalid;
        if (child.nested) nestedIncomplete = true;
        if (result.length > MAX_COORDS) throw failure('LIMIT_EXCEEDED', 'Too many Maven descriptors');
      } catch (error) {
        if (['CANCELLED', 'LIMIT_EXCEEDED'].includes(error?.code)) throw error;
        nestedIncomplete = true;
      }
    }
    return { coordinates: result, nested, invalid, nestedCoverage: nested ? (nestedIncomplete ? 'partial' : 'complete') : 'none' };
  } finally { zip.close(); }
}
async function responseJson(response, signal) {
  if (!response.body || typeof response.body[Symbol.asyncIterator] !== 'function') throw failure('INVALID_RESPONSE', 'Invalid advisory response');
  const chunks = []; let size = 0;
  for await (const chunk of response.body) {
    cancelled(signal); size += chunk.length;
    if (size > MAX_RESPONSE) { await response.body.cancel?.().catch(() => {}); throw failure('INVALID_RESPONSE', 'Advisory response too large'); }
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw failure('INVALID_RESPONSE', 'Invalid advisory response'); }
}
async function queryOsv(coordinates, fetcher, signal, emit, authorize) {
  const results = coordinates.map(coordinate => ({ ...coordinate, vulnerabilities: [], complete: true }));
  const seen = coordinates.map(() => new Set());
  let pending = coordinates.map((_, index) => ({ index, page: 0, token: null }));
  while (pending.length) {
    cancelled(signal);
    const batch = pending.splice(0, 16);
    const queries = batch.map(item => ({ package: { ecosystem: 'Maven', name: coordinates[item.index].name }, version: coordinates[item.index].version, ...(item.token ? { page_token: item.token } : {}) }));
    await authorize();
    cancelled(signal);
    const response = await fetcher(ENDPOINT, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'VoxelHelm/1.0.2' }, body: JSON.stringify({ queries }), redirect: 'error', credentials: 'omit', signal });
    if (!response.ok) { await response.body?.cancel?.().catch(() => {}); throw failure('ADVISORY_UNAVAILABLE', 'Advisory service unavailable'); }
    const data = await responseJson(response, signal);
    await authorize();
    cancelled(signal);
    if (!data || !Array.isArray(data.results) || data.results.length !== batch.length) throw failure('INVALID_RESPONSE', 'Invalid advisory response');
    for (let i = 0; i < batch.length; i++) {
      const row = data.results[i], item = batch[i];
      if (!row || typeof row !== 'object' || Array.isArray(row) || (row.vulns !== undefined && !Array.isArray(row.vulns))) throw failure('INVALID_RESPONSE', 'Invalid advisory result');
      for (const vuln of row.vulns || []) {
        if (!vuln || typeof vuln.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(vuln.id)) throw failure('INVALID_RESPONSE', 'Invalid advisory identifier');
        if (!seen[item.index].has(vuln.id)) {
          if (results[item.index].vulnerabilities.length < MAX_VULNS) {
            seen[item.index].add(vuln.id);
            results[item.index].vulnerabilities.push({ id: vuln.id, url: 'https://osv.dev/vulnerability/' + encodeURIComponent(vuln.id) });
          } else results[item.index].complete = false;
        }
      }
      if (row.next_page_token !== undefined) {
        if (typeof row.next_page_token !== 'string' || !row.next_page_token || row.next_page_token.length > 1024) throw failure('INVALID_RESPONSE', 'Invalid advisory page token');
        if (item.page + 1 < MAX_PAGES && results[item.index].complete) pending.push({ index: item.index, page: item.page + 1, token: row.next_page_token });
        else results[item.index].complete = false;
      }
    }
    emit('querying', coordinates.length - new Set(pending.map(item => item.index)).size, coordinates.length);
  }
  return results;
}

export function createModSecurityScanner({ resolveServerRoot, resolvePrincipal, fetcher = fetch }) {
  if (typeof resolveServerRoot !== 'function' || typeof resolvePrincipal !== 'function' || typeof fetcher !== 'function') throw failure('INVALID_ARGUMENT', 'Invalid scanner dependencies');
  async function inventory(request, options = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) throw failure('INVALID_ARGUMENT', 'Invalid scan options');
    const { signal, onProgress = () => {} } = options;
    if (!request || typeof request !== 'object' || Array.isArray(request) || typeof onProgress !== 'function') throw failure('INVALID_ARGUMENT', 'Invalid scan request');
    const { principal, serverId } = request;
    if (typeof serverId !== 'string' || !serverId.trim() || serverId === '*' || serverId.length > 256) throw failure('INVALID_ARGUMENT', 'Invalid server ID');
    requirePermission(principal, 'security.read', serverId);
    const emit = (phase, completed, total) => { try { Promise.resolve(onProgress({ serverId, phase, completed, total })).catch(() => {}); } catch {} };
    cancelled(signal);
    let current;
    try { current = await resolvePrincipal(principal.id); } catch { throw failure('FORBIDDEN', 'Authorization unavailable'); }
    if (!current || current.id !== principal.id) throw failure('FORBIDDEN', 'Authorization unavailable');
    requirePermission(current, 'security.read', serverId);
    cancelled(signal);
    const root = await resolveServerRoot(serverId);
    if (typeof root !== 'string' || !path.isAbsolute(root)) throw failure('INVALID_ARGUMENT', 'Invalid configured server root');
    const rootStat = await fs.lstat(root);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw failure('INVALID_ARGUMENT', 'Invalid configured server root');
    const server = await fs.realpath(root), mods = path.join(server, 'mods');
    let entries;
    try {
      const st = await fs.lstat(mods);
      if (!st.isDirectory() || st.isSymbolicLink()) throw failure('INVALID_ARGUMENT', 'Mods directory must be a real directory');
      entries = await fs.readdir(mods, { withFileTypes: true });
    } catch (error) { if (error.code === 'ENOENT') entries = []; else throw error; }
    const jars = entries.filter(entry => entry.name.toLowerCase().endsWith('.jar')).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    if (jars.length > MAX_FILES) throw failure('LIMIT_EXCEEDED', 'Too many mod JARs');
    const files = [], unique = new Map();
    emit('inventory', 0, jars.length);
    for (const [index, entry] of jars.entries()) {
      cancelled(signal);
      try { current = await resolvePrincipal(principal.id); } catch { throw failure('FORBIDDEN', 'Authorization unavailable'); }
      if (!current || current.id !== principal.id) throw failure('FORBIDDEN', 'Authorization unavailable');
      requirePermission(current, 'security.read', serverId);
      const file = path.join(mods, entry.name);
      try {
        const st = await fs.lstat(file);
        if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_JAR) throw failure('UNSCANNABLE', 'Not a bounded regular JAR');
        const { buffer, sha256 } = await readJar(file, st, signal);
        const metadata = await extractCoordinates(buffer, signal);
        for (const item of metadata.coordinates) unique.set(JSON.stringify([item.name, item.version]), item);
        if (unique.size > MAX_COORDS) throw failure('LIMIT_EXCEEDED', 'Too many distinct coordinates');
        files.push({ file: entry.name, sha256, status: metadata.coordinates.length ? 'identified' : 'unidentified', coordinates: metadata.coordinates, nestedJars: metadata.nested, nestedCoverage: metadata.nestedCoverage, invalidDescriptors: metadata.invalid });
      } catch (error) {
        if (['CANCELLED', 'LIMIT_EXCEEDED'].includes(error?.code)) throw error;
        files.push({ file: entry.name, sha256: null, status: 'unscannable', coordinates: [], nestedJars: false, nestedCoverage: 'unknown', invalidDescriptors: false });
      }
      emit('inventory', index + 1, jars.length);
    }
    try { current = await resolvePrincipal(principal.id); } catch { throw failure('FORBIDDEN', 'Authorization unavailable'); }
    if (!current || current.id !== principal.id) throw failure('FORBIDDEN', 'Authorization unavailable');
    requirePermission(current, 'security.read', serverId);
    cancelled(signal);
    return { files, coordinates: [...unique.values()], coverage: 'partial', limitations: ['MAVEN_METADATA_ONLY', 'NESTED_JAR_SCAN_BOUNDED', 'NO_MALWARE_DETECTION'] };
  }
  return {
    inventory,
    async scan(request, options = {}) {
      if (!options || typeof options !== 'object' || Array.isArray(options)) throw failure('INVALID_ARGUMENT', 'Invalid scan options');
      if (request?.allowNetwork !== true) throw failure('CONSENT_REQUIRED', 'Explicit advisory network consent required');
      const result = await inventory(request, options);
      cancelled(options.signal);
      let current;
      try { current = await resolvePrincipal(request.principal.id); } catch { throw failure('FORBIDDEN', 'Authorization unavailable'); }
      if (!current || current.id !== request.principal.id) throw failure('FORBIDDEN', 'Authorization unavailable');
      requirePermission(current, 'security.read', request.serverId);
      if (!result.coordinates.length) return { ...result, advisories: [], networkUsed: false };
      const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000);
      const emit = (phase, completed, total) => { try { Promise.resolve((options.onProgress || (() => {}))({ serverId: request.serverId, phase, completed, total })).catch(() => {}); } catch {} };
      const authorize = async () => {
        let principal;
        try { principal = await resolvePrincipal(request.principal.id); } catch { throw failure('FORBIDDEN', 'Authorization unavailable'); }
        if (!principal || principal.id !== request.principal.id) throw failure('FORBIDDEN', 'Authorization unavailable');
        requirePermission(principal, 'security.read', request.serverId);
      };
      try {
        const advisories = await queryOsv(result.coordinates, fetcher, signal, emit, authorize);
        return { ...result, advisories, networkUsed: true };
      } catch (error) {
        if (options.signal?.aborted) throw failure('CANCELLED', 'Security scan cancelled');
        if (['INVALID_RESPONSE', 'ADVISORY_UNAVAILABLE', 'FORBIDDEN'].includes(error?.code)) throw error;
        throw failure('ADVISORY_UNAVAILABLE', 'Advisory service unavailable');
      }
    },
  };
}
