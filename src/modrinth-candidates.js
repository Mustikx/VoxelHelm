import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { readBoundedJson } from './modrinth.js';

const MAX_BYTES = 64 * 1024 * 1024;
const ID = /^[A-Za-z0-9]{8}$/;
const SHA512 = /^[a-f0-9]{128}$/;
const VERSION = /^[A-Za-z0-9._-]{1,40}$/;
const fail = (code, message) => { throw Object.assign(Error(message), { code }); };
function nameValid(value) { return typeof value === 'string' && value.length > 0 && value.length <= 180 && !/[<>:"/\\|?*\x00-\x1f]/.test(value) && !/[. ]$/.test(value) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value) && value.toLowerCase().endsWith('.jar'); }
function check(signal) { if (signal?.aborted) fail('CANCELLED', 'Download cancelled'); }
function validateInput(projectId, minecraft) { if (!ID.test(projectId) || typeof minecraft !== 'string' || !VERSION.test(minecraft)) fail('INVALID_ARGUMENT', 'Invalid project or Minecraft version'); }
function fileInfo(file, projectId) {
  if (!file || !nameValid(file.filename) || !SHA512.test(file.hashes?.sha512) || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > MAX_BYTES || (file.file_type != null && file.file_type !== 'unknown')) return null;
  let url, segments;
  try { url = new URL(file.url); segments = url.pathname.split('/').filter(Boolean).map(decodeURIComponent); } catch { return null; }
  if (url.protocol !== 'https:' || url.hostname !== 'cdn.modrinth.com' || url.port || url.username || url.password || url.search || url.hash || segments.length !== 5 || segments[0] !== 'data' || segments[1] !== projectId || segments[2] !== 'versions' || !segments[3] || ['.', '..'].includes(segments[3]) || /[\\/\x00]/.test(segments[3]) || segments[4] !== file.filename) return null;
  return { filename: file.filename, sha512: file.hashes.sha512, size: file.size, url: url.href };
}
function versionInfo(version, projectId, minecraft) {
  if (!version || version.project_id !== projectId || !ID.test(version.id) || version.status !== 'listed' || !Array.isArray(version.loaders) || !version.loaders.includes('fabric') || !Array.isArray(version.game_versions) || !version.game_versions.includes(minecraft) || !Array.isArray(version.files) || version.files.length > 100) return null;
  const files = version.files.map(file => fileInfo(file, projectId)).filter(Boolean);
  if (!files.length) return null;
  return { projectId, versionId: version.id, versionNumber: typeof version.version_number === 'string' ? version.version_number.slice(0, 100) : '', minecraft, files };
}

/** Network access only to Modrinth API and its HTTPS CDN; downloaded code is never executed. */
export function createModrinthCandidates({ fetcher = fetch } = {}) {
  if (typeof fetcher !== 'function') fail('INVALID_ARGUMENT', 'Invalid fetcher');
  async function request(url, signal, timeout) {
    check(signal);
    const response = await fetcher(url, { headers: { 'User-Agent': 'VoxelHelm/1.1.0' }, credentials: 'omit', redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout) });
    if (!response.ok || response.redirected || !response.body || (response.url && response.url !== String(url))) { await response.body?.cancel?.().catch(() => {}); fail('DOWNLOAD_FAILED', 'Modrinth request failed'); }
    return response;
  }
  return {
    async list({ projectId, minecraft, allowNetwork }, signal) {
      if (allowNetwork !== true) fail('CONSENT_REQUIRED', 'Confirm network access');
      validateInput(projectId, minecraft);
      const url = new URL(`https://api.modrinth.com/v2/project/${projectId}/version`);
      url.searchParams.set('loaders', JSON.stringify(['fabric']));
      url.searchParams.set('game_versions', JSON.stringify([minecraft]));
      const data = await readBoundedJson(await request(url, signal, 10_000));
      if (!Array.isArray(data)) fail('INVALID_RESPONSE', 'Invalid Modrinth response');
      check(signal);
      return data.slice(0, 100).map(item => versionInfo(item, projectId, minecraft)).filter(Boolean).slice(0, 20).map(item => ({ ...item, files: item.files.map(({ url, ...file }) => file) }));
    },
    async download({ projectId, versionId, minecraft, expectedSha512, candidateName, allowNetwork, confirmed, candidateRoot }, { signal, authorize, onProgress = () => {}, onFileMetadata = null } = {}) {
      if (allowNetwork !== true || confirmed !== true) fail('CONSENT_REQUIRED', 'Confirm the selected download');
      validateInput(projectId, minecraft);
      if (!ID.test(versionId) || !SHA512.test(expectedSha512) || !nameValid(candidateName) || typeof candidateRoot !== 'string' || !path.isAbsolute(candidateRoot) || typeof authorize !== 'function' || typeof onProgress !== 'function') fail('INVALID_ARGUMENT', 'Invalid candidate selection');
      const emit = (phase, completed, total) => { try { Promise.resolve(onProgress({ phase, completed, total })).catch(() => {}); } catch {} };
      await authorize(); check(signal);
      emit('metadata', 0, 0);
      const endpoint = `https://api.modrinth.com/v2/version/${versionId}`;
      const version = versionInfo(await readBoundedJson(await request(endpoint, signal, 10_000)), projectId, minecraft);
      const files = version?.versionId === versionId ? version.files.filter(item => item.sha512 === expectedSha512) : [];
      if (files.length !== 1) fail('SELECTION_CHANGED', 'Selected version or hash is unavailable');
      const file = files[0];
      if (typeof onFileMetadata === 'function') await onFileMetadata({ size: file.size, sha512: file.sha512, filename: file.filename });
      const response = await request(file.url, signal, 30_000);
      const temporary = path.join(candidateRoot, '.vh-download-' + randomUUID()), target = path.join(candidateRoot, candidateName);
      let handle;
      try {
        handle = await fs.open(temporary, 'wx', 0o600);
        const hash = createHash('sha512'); let size = 0;
        emit('downloading', 0, file.size);
        for await (const chunk of response.body) {
          check(signal);
          const bytes = Buffer.from(chunk); size += bytes.length;
          if (size > file.size || size > MAX_BYTES) fail('HASH_MISMATCH', 'Downloaded file is invalid');
          hash.update(bytes);
          let offset = 0; while (offset < bytes.length) { const result = await handle.write(bytes, offset, bytes.length - offset, null); if (!result.bytesWritten) fail('DOWNLOAD_FAILED', 'Download write failed'); offset += result.bytesWritten; }
          emit('downloading', size, file.size);
        }
        await handle.sync();
        emit('verifying', size, file.size);
        if (size !== file.size || hash.digest('hex') !== expectedSha512) fail('HASH_MISMATCH', 'Downloaded file is invalid');
        check(signal); await authorize(); check(signal);
        emit('promoting', size, file.size);
        await fs.link(temporary, target);
        return { candidateName, projectId, versionId, size, sha512: expectedSha512 };
      } finally { await handle?.close(); await fs.unlink(temporary).catch(() => {}); await response.body?.cancel?.().catch(() => {}); }
    },
  };
}
