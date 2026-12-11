import { promises as fs, constants } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { requirePermission } from './authorization.js';
import { acquireServerLock } from './server-lock.js';
import { verifyRevision } from './revision-integrity.js';
import { backup as createServerBackup, verifyBackup } from './backup.js';

const fail = (code, message) => { throw Object.assign(Error(message), { code }); };
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hashPattern = /^[a-f0-9]{64}$/;
const safeName = name => typeof name === 'string' && name.length > 0 && name.length <= 180 && name !== '.' && name !== '..' && !/[<>:"/\\|?*\x00-\x1f]/.test(name) && !/[. ]$/.test(name) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name);
const same = (a, b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && (a.mtimeNs ?? BigInt(Math.round(a.mtimeMs))) === (b.mtimeNs ?? BigInt(Math.round(b.mtimeMs))) && (a.ctimeNs ?? BigInt(Math.round(a.ctimeMs))) === (b.ctimeNs ?? BigInt(Math.round(b.ctimeMs)));
const inside = (a, b) => { const rel = path.relative(a, b); return !rel || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)); };
const lstatBig = file => fs.lstat(file, { bigint: true });
const DECIMAL_ID = /^(?:0|[1-9][0-9]*)$/;
function parseExactIdentity(value) {
  if (typeof value === 'string' && DECIMAL_ID.test(value)) return BigInt(value);
  if (typeof value === 'number') {
    if (Number.isSafeInteger(value) && value >= 0) return BigInt(value);
    fail('CORRUPT_STATE', 'Legacy deployment journal contains rounded non-exact filesystem identity');
  }
  fail('CORRUPT_STATE', 'Invalid deployment journal');
}
async function directory(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) fail('INVALID_ARGUMENT', 'Invalid configured directory');
  const st = await fs.lstat(value);
  if (!st.isDirectory() || st.isSymbolicLink()) fail('INVALID_ARGUMENT', 'Expected a real directory');
  return fs.realpath(value);
}
async function hashFile(file, max = 256 * 1024 * 1024) {
  const stat = await lstatBig(file);
  const maxBig = BigInt(max);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBig) fail('SOURCE_CHANGED', 'Expected a bounded regular file');
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    if (!same(stat, await handle.stat({ bigint: true }))) fail('SOURCE_CHANGED', 'File changed');
    const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(64 * 1024); let size = 0;
    for (;;) { const { bytesRead } = await handle.read(buffer, 0, buffer.length, null); if (!bytesRead) break; size += bytesRead; if (BigInt(size) > stat.size || size > max) fail('SOURCE_CHANGED', 'File changed'); hash.update(buffer.subarray(0, bytesRead)); }
    if (BigInt(size) !== stat.size || !same(stat, await handle.stat({ bigint: true })) || !same(stat, await lstatBig(file))) fail('SOURCE_CHANGED', 'File changed');
    return { size, sha256: hash.digest('hex') };
  } finally { await handle.close(); }
}
async function copyCandidate(source, target, expected, signal, onCreated) {
  const before = await lstatBig(source);
  if (!before.isFile() || before.isSymbolicLink() || before.size !== BigInt(expected.size)) fail('SOURCE_CHANGED', 'Candidate changed');
  const input = await fs.open(source, constants.O_RDONLY | (constants.O_NOFOLLOW || 0)); let output;
  try {
    if (!same(before, await input.stat({ bigint: true }))) fail('SOURCE_CHANGED', 'Candidate changed');
    output = await fs.open(target, 'wx', 0o600);
    onCreated();
    const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(64 * 1024); let size = 0;
    for (;;) {
      if (signal?.aborted) fail('CANCELLED', 'Deployment cancelled');
      const { bytesRead } = await input.read(buffer, 0, buffer.length, null); if (!bytesRead) break;
      size += bytesRead; if (size > expected.size) fail('SOURCE_CHANGED', 'Candidate changed');
      hash.update(buffer.subarray(0, bytesRead));
      let offset = 0; while (offset < bytesRead) { const result = await output.write(buffer, offset, bytesRead - offset, null); if (!result.bytesWritten) fail('DEPLOY_FAILED', 'Candidate copy failed'); offset += result.bytesWritten; }
    }
    await output.sync();
    if (size !== expected.size || hash.digest('hex') !== expected.sha256 || !same(before, await input.stat({ bigint: true })) || !same(before, await lstatBig(source))) fail('SOURCE_CHANGED', 'Candidate changed');
  } finally { await output?.close(); await input.close(); }
}

/** Trusted resolvers must bind identities, roots and an isolated boot receipt; request data is not an attestation. */
export function createRepairDeployment({ resolveRoots, resolvePrincipal, resolveVerification, serverStopped, clock = Date.now }) {
  if (![resolveRoots, resolvePrincipal, resolveVerification, serverStopped, clock].every(value => typeof value === 'function')) fail('INVALID_ARGUMENT', 'Invalid deployment dependencies');
  const tickets = new Map();
  async function authorize(principal, serverId) {
    requirePermission(principal, 'repair.deploy', serverId);
    let current; try { current = await resolvePrincipal(principal.id); } catch { fail('FORBIDDEN', 'Authorization unavailable'); }
    if (!current || current.id !== principal.id) fail('FORBIDDEN', 'Authorization unavailable');
    requirePermission(current, 'repair.deploy', serverId);
  }
  async function roots(serverId) {
    const value = await resolveRoots(serverId), server = await directory(value?.serverRoot), revisions = await directory(value?.revisionRoot), state = await directory(value?.stateRoot);
    if (inside(server, revisions) || inside(revisions, server) || inside(server, state) || inside(state, server)) fail('INVALID_ARGUMENT', 'Deployment roots overlap production');
    if (typeof value?.backupRoot !== 'string' || !path.isAbsolute(value.backupRoot)) fail('INVALID_ARGUMENT', 'Mandatory verified backupRoot is required for deployment');
    const backupRoot = await directory(value.backupRoot);
    if (inside(server, backupRoot) || inside(backupRoot, server) || inside(revisions, backupRoot) || inside(backupRoot, revisions) || inside(state, backupRoot) || inside(backupRoot, state)) {
      fail('INVALID_ARGUMENT', 'Backup root must be separate from production, revisions, and deployment state');
    }
    const stateStat = await fs.lstat(state);
    if (process.platform !== 'win32' && (stateStat.mode & 0o077)) fail('INVALID_ARGUMENT', 'Deployment state root must be private');
    const mods = await directory(path.join(server, 'mods'));
    if (path.relative(server, mods) !== 'mods') fail('INVALID_ARGUMENT', 'Invalid mods directory');
    const parent = path.join(state, 'deployments'), journals = path.join(parent, createHash('sha256').update(serverId).digest('hex'));
    for (const dir of [parent, journals]) {
      await fs.mkdir(dir, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
      const st = await fs.lstat(dir);
      if (!st.isDirectory() || st.isSymbolicLink() || (process.platform !== 'win32' && (st.mode & 0o077))) fail('INVALID_ARGUMENT', 'Deployment journal directory must be private');
    }
    return { server, revisions, state, backupRoot, mods, journals };
  }
  async function receipt(serverId, revisionName, revisionDigest, verificationId) {
    let value; try { value = await resolveVerification({ serverId, revisionName, revisionDigest, verificationId }); } catch { fail('VERIFICATION_REQUIRED', 'Trusted boot verification unavailable'); }
    const now = clock();
    if (!Number.isSafeInteger(now) || now < 0 || !value || value.status !== 'verified' || value.serverId !== serverId || value.revisionName !== revisionName || value.revisionDigest !== revisionDigest || value.verificationId !== verificationId || value.isolated !== true || !Number.isSafeInteger(value.expiresAt) || value.expiresAt <= now) fail('VERIFICATION_REQUIRED', 'Trusted boot verification required');
  }
  async function revision(dirs, serverId, revisionName) {
    if (!safeName(revisionName)) fail('INVALID_ARGUMENT', 'Invalid revision name');
    const root = path.join(dirs.revisions, revisionName), verified = await verifyRevision(root);
    const raw = await fs.readFile(path.join(root, 'sandbox-manifest.json'));
    if (raw.length > 1024 * 1024 || createHash('sha256').update(raw).digest('hex') !== verified.revisionDigest) fail('REVISION_CHANGED', 'Revision changed');
    let manifest; try { manifest = JSON.parse(raw.toString('utf8')); } catch { fail('INVALID_REVISION', 'Invalid revision'); }
    const operation = manifest.repair && !manifest.update ? 'add' : manifest.update && !manifest.repair ? 'replace' : null;
    const info = operation === 'add' ? manifest.repair : manifest.update;
    const candidateName = operation === 'add' ? info?.candidateName : info?.targetName;
    if (!info || info.serverId !== serverId || !safeName(candidateName) || !candidateName.toLowerCase().endsWith('.jar') || !Array.isArray(info.baseFiles)) fail('INVALID_REVISION', 'Repair or update provenance is missing');
    const candidatePath = 'mods/' + candidateName, candidate = verified.files.find(file => file.path === candidatePath);
    const unchanged = verified.files.filter(file => file.path !== candidatePath);
    const key = item => JSON.stringify([item?.path, item?.size, item?.sha256]);
    const original = operation === 'replace' ? info.baseFiles.find(file => file?.path === candidatePath) : null;
    const base = operation === 'replace' ? info.baseFiles : unchanged;
    if (!candidate || candidate.size > 64 * 1024 * 1024 || info.baseFiles.some(file => typeof file?.path !== 'string') || info.baseFiles.length !== unchanged.length + (operation === 'replace' ? 1 : 0) || new Set(info.baseFiles.map(file => file.path.toLowerCase())).size !== info.baseFiles.length || unchanged.some(file => !info.baseFiles.some(item => key(item) === key(file))) || (operation === 'replace' && (!original || !Number.isSafeInteger(original.size) || original.size < 0 || original.size > 64 * 1024 * 1024 || !hashPattern.test(original.sha256) || original.sha256 === candidate.sha256))) fail('INVALID_REVISION', 'Repair or update provenance does not match revision');
    return { root, revisionDigest: verified.revisionDigest, serverJar: verified.serverJar, operation, base, candidate, candidateName, original };
  }
  async function productionMatches(dirs, artifact) {
    const baseMods = artifact.base.filter(file => file.path.startsWith('mods/'));
    const expected = new Map(baseMods.map(file => [file.path.slice(5).toLowerCase(), file]));
    const current = (await fs.readdir(dirs.mods, { withFileTypes: true })).filter(item => item.name.toLowerCase().endsWith('.jar'));
    if (current.length !== expected.size || current.some(item => !item.isFile() || item.isSymbolicLink() || !expected.has(item.name.toLowerCase()))) fail('PRODUCTION_CHANGED', 'Production mods changed');
    for (const file of artifact.base) {
      const actual = await hashFile(path.join(dirs.server, ...file.path.split('/')));
      if (actual.size !== file.size || actual.sha256 !== file.sha256) fail('PRODUCTION_CHANGED', 'Production files changed');
    }
  }
  async function writeJournal(dirs, record, create = false, onCreated = () => {}) {
    const file = path.join(dirs.journals, record.id + '.json'), temp = path.join(dirs.journals, '.vh-' + randomUUID() + '.tmp');
    if (create) {
      const handle = await fs.open(file, 'wx', 0o600); onCreated();
      try { await handle.writeFile(JSON.stringify(record)); await handle.sync(); } finally { await handle.close(); }
      return;
    }
    try { await fs.writeFile(temp, JSON.stringify(record), { flag: 'wx', mode: 0o600, flush: true }); await fs.rename(temp, file); }
    finally { await fs.unlink(temp).catch(() => {}); }
  }
  async function readJournal(dirs, id, serverId) {
    if (!idPattern.test(id)) fail('INVALID_ARGUMENT', 'Invalid transaction ID');
    const file = path.join(dirs.journals, id + '.json'), st = await lstatBig(file);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 16384n) fail('CORRUPT_STATE', 'Invalid deployment journal');
    let data; try { data = JSON.parse(await fs.readFile(file, 'utf8')); } catch { fail('CORRUPT_STATE', 'Invalid deployment journal'); }
    if (!data || data.version !== 1 || data.id !== id || data.serverId !== serverId || !['prepared', 'committed', 'rolledback'].includes(data.status) || !safeName(data.candidateName) || !data.candidateName.toLowerCase().endsWith('.jar') || data.tempName !== '.vh-deploy-' + id + '.tmp' || !hashPattern.test(data.sha256) || !hashPattern.test(data.revisionDigest) || !Number.isSafeInteger(data.size) || data.size < 0 || data.size > 64 * 1024 * 1024) fail('CORRUPT_STATE', 'Invalid deployment journal');
    if (data.status === 'committed') {
      data.dev = parseExactIdentity(data.dev);
      data.ino = parseExactIdentity(data.ino);
    }
    data.operation ??= 'add';
    if (!['add', 'replace'].includes(data.operation)) fail('CORRUPT_STATE', 'Invalid deployment journal');
    if (data.operation === 'replace') {
      if (data.oldName !== '.vh-deploy-' + id + '.old' || !hashPattern.test(data.oldSha256) || !Number.isSafeInteger(data.oldSize) || data.oldSize < 0 || data.oldSize > 64 * 1024 * 1024) fail('CORRUPT_STATE', 'Invalid deployment journal');
      data.oldDev = parseExactIdentity(data.oldDev);
      data.oldIno = parseExactIdentity(data.oldIno);
      data.newDev = parseExactIdentity(data.newDev);
      data.newIno = parseExactIdentity(data.newIno);
    }
    return data;
  }
  async function statOrNull(file) { try { return await lstatBig(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } }
  async function matches(file, dev, ino, size, sha256) {
    const st = await statOrNull(file);
    if (!st || !st.isFile() || st.isSymbolicLink() || st.dev !== BigInt(dev) || st.ino !== BigInt(ino)) return false;
    const digest = await hashFile(file, 64 * 1024 * 1024);
    return digest.size === size && digest.sha256 === sha256 && same(st, await lstatBig(file));
  }
  async function replaceApply({ dirs, principal, serverId, saved, artifact, signal, id, temp, tempName, backupSnapshot = null }) {
    const target = path.join(dirs.mods, artifact.candidateName), oldName = '.vh-deploy-' + id + '.old', backup = path.join(dirs.mods, oldName);
    let owned = false, journal = false;
    try {
      await copyCandidate(path.join(artifact.root, 'mods', artifact.candidateName), temp, artifact.candidate, signal, () => { owned = true; });
      const old = await lstatBig(target), staged = await lstatBig(temp);
      if (!old.isFile() || old.isSymbolicLink() || !staged.isFile() || staged.isSymbolicLink()) fail('PRODUCTION_CHANGED', 'Production file changed');
      let record = { version: 1, id, serverId, operation: 'replace', status: 'prepared', candidateName: artifact.candidateName, sha256: artifact.candidate.sha256, size: artifact.candidate.size, tempName, oldName, oldSha256: artifact.original.sha256, oldSize: artifact.original.size, oldDev: old.dev.toString(10), oldIno: old.ino.toString(10), newDev: staged.dev.toString(10), newIno: staged.ino.toString(10), revisionDigest: artifact.revisionDigest, backupSnapshot };
      await writeJournal(dirs, record, true, () => { journal = true; });
      if (signal?.aborted) fail('CANCELLED', 'Deployment cancelled');
      await authorize(principal, serverId); await stopped(serverId); await receipt(serverId, saved.revisionName, artifact.revisionDigest, saved.verificationId); await productionMatches(dirs, artifact);
      if ((await verifyRevision(artifact.root, { signal })).revisionDigest !== artifact.revisionDigest) fail('REVISION_CHANGED', 'Revision changed');
      if (!await matches(target, old.dev, old.ino, record.oldSize, record.oldSha256) || !await matches(temp, staged.dev, staged.ino, record.size, record.sha256)) fail('PRODUCTION_CHANGED', 'Deployment files changed');
      await fs.link(target, backup);
      await authorize(principal, serverId); await stopped(serverId); await receipt(serverId, saved.revisionName, artifact.revisionDigest, saved.verificationId); await productionMatches(dirs, artifact);
      if ((await verifyRevision(artifact.root, { signal })).revisionDigest !== artifact.revisionDigest) fail('REVISION_CHANGED', 'Revision changed');
      if (!await matches(target, old.dev, old.ino, record.oldSize, record.oldSha256) || !await matches(backup, old.dev, old.ino, record.oldSize, record.oldSha256) || !await matches(temp, staged.dev, staged.ino, record.size, record.sha256)) fail('PRODUCTION_CHANGED', 'Deployment files changed');
      if (signal?.aborted) fail('CANCELLED', 'Deployment cancelled');
      await fs.rename(temp, target); owned = false;
      record = { ...record, status: 'committed', dev: staged.dev.toString(10), ino: staged.ino.toString(10) };
      await writeJournal(dirs, record);
      return { transactionId: id, candidateName: artifact.candidateName, revisionDigest: artifact.revisionDigest, cleanupWarning: false, backupSnapshot };
    } catch (error) {
      if (journal) fail('RECOVERY_REQUIRED', 'Replacement requires recovery: ' + id);
      if (owned) { try { await fs.unlink(temp); } catch (cleanup) { if (cleanup.code !== 'ENOENT') fail('RECOVERY_REQUIRED', 'Staged file requires inspection: ' + id); } }
      throw error;
    }
  }
  function serializeJournal(record) {
    const out = { ...record };
    for (const k of ['dev', 'ino', 'oldDev', 'oldIno', 'newDev', 'newIno']) {
      if (typeof out[k] === 'bigint') out[k] = out[k].toString(10);
    }
    return out;
  }
  async function replaceRecover({ dirs, principal, serverId, record }) {
    const target = path.join(dirs.mods, record.candidateName), temp = path.join(dirs.mods, record.tempName), backup = path.join(dirs.mods, record.oldName);
    const oldMatch = file => matches(file, record.oldDev, record.oldIno, record.oldSize, record.oldSha256);
    const newMatch = file => matches(file, record.newDev, record.newIno, record.size, record.sha256);
    const oldBackup = await statOrNull(backup), tempStat = await statOrNull(temp);
    if (oldBackup && !await oldMatch(backup) || tempStat && !await newMatch(temp)) fail('RECOVERY_REQUIRED', 'Replacement files changed');
    if (record.status === 'committed') {
      if (!oldBackup && await oldMatch(target) && !tempStat) {
        await authorize(principal, serverId); await stopped(serverId);
        await writeJournal(dirs, serializeJournal({ ...record, status: 'rolledback' }));
        return { transactionId: record.id, status: 'rolledback' };
      }
      if (!oldBackup || !await newMatch(target)) fail('RECOVERY_REQUIRED', 'Committed replacement changed');
      if (tempStat) { await authorize(principal, serverId); await stopped(serverId); await fs.unlink(temp); }
      return { transactionId: record.id, status: 'committed' };
    }
    const targetOld = await oldMatch(target), targetNew = !targetOld && await newMatch(target);
    if (!targetOld && !(oldBackup && targetNew)) fail('RECOVERY_REQUIRED', 'Replacement target changed');
    await authorize(principal, serverId); await stopped(serverId);
    if (targetNew) await fs.rename(backup, target);
    else if (oldBackup) await fs.unlink(backup);
    if (tempStat) await fs.unlink(temp);
    await writeJournal(dirs, serializeJournal({ ...record, status: 'rolledback' }));
    return { transactionId: record.id, status: 'rolledback' };
  }
  async function stopped(serverId) { if (await serverStopped(serverId) !== true) fail('SERVER_RUNNING', 'Stop the managed server before deployment'); }
  return {
    async list({ principal, serverId }) {
      await authorize(principal, serverId);
      const dirs = await roots(serverId), names = await fs.readdir(dirs.journals);
      if (names.length > 4096) fail('LIMIT_EXCEEDED', 'Too many deployment records');
      const results = [];
      for (const name of names) {
        if (!name.endsWith('.json') || !idPattern.test(name.slice(0, -5))) continue;
        const id = name.slice(0, -5);
        try { const record = await readJournal(dirs, id, serverId); results.push({ transactionId: id, status: record.status, candidateName: record.candidateName, revisionDigest: record.revisionDigest }); }
        catch { results.push({ transactionId: id, status: 'unavailable' }); }
      }
      await authorize(principal, serverId);
      return results;
    },
    async preview({ principal, serverId, revisionName, verificationId }) {
      if (typeof serverId !== 'string' || !serverId.trim() || serverId === '*' || typeof verificationId !== 'string' || !verificationId || verificationId.length > 128) fail('INVALID_ARGUMENT', 'Invalid deployment request');
      await authorize(principal, serverId); await stopped(serverId);
      const dirs = await roots(serverId), artifact = await revision(dirs, serverId, revisionName);
      await receipt(serverId, revisionName, artifact.revisionDigest, verificationId);
      await productionMatches(dirs, artifact); await authorize(principal, serverId);
      const now = clock(); if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(now + 300_000)) fail('INVALID_ARGUMENT', 'Invalid clock');
      const ticket = randomUUID(); while (tickets.size >= 16) tickets.delete(tickets.keys().next().value);
      tickets.set(ticket, { ownerId: principal.id, serverId, revisionName, verificationId, revisionDigest: artifact.revisionDigest, candidateName: artifact.candidateName, operation: artifact.operation, createdAt: now, expiresAt: now + 300_000 });
      return { ticket, expiresAt: now + 300_000, operation: artifact.operation, revisionDigest: artifact.revisionDigest, candidateName: artifact.candidateName, sha256: artifact.candidate.sha256, size: artifact.candidate.size };
    },
    async apply({ principal, serverId, ticket, confirmed, signal }) {
      if (confirmed !== true) fail('CONFIRMATION_REQUIRED', 'Confirm the verified repair deployment');
      const saved = tickets.get(ticket); tickets.delete(ticket); const now = clock();
      if (!saved || saved.ownerId !== principal?.id || saved.serverId !== serverId || !Number.isSafeInteger(now) || now < saved.createdAt || now >= saved.expiresAt) fail('PLAN_EXPIRED', 'Deployment preview expired');
      await authorize(principal, serverId); await stopped(serverId);
      const dirs = await roots(serverId), lock = await acquireServerLock(dirs.server, dirs.state);
      const id = randomUUID(), tempName = '.vh-deploy-' + id + '.tmp', temp = path.join(dirs.mods, tempName);
      let linked = false, tempOwned = false, journalCreated = false, record;
      try {
        if (signal?.aborted) fail('CANCELLED', 'Deployment cancelled');
        const artifact = await revision(dirs, serverId, saved.revisionName);
        if (artifact.revisionDigest !== saved.revisionDigest || artifact.candidateName !== saved.candidateName || artifact.operation !== saved.operation) fail('REVISION_CHANGED', 'Revision changed');
        await receipt(serverId, saved.revisionName, artifact.revisionDigest, saved.verificationId);
        await productionMatches(dirs, artifact);
        const backupSnapshot = `pre-deploy-${id}`;
        const backupDest = path.join(dirs.backupRoot, backupSnapshot);
        try {
          await createServerBackup(dirs.server, backupDest);
          const verifiedBackup = await verifyBackup(backupDest);
          if (!verifiedBackup?.verified) fail('BACKUP_FAILED', 'Pre-deployment backup verification failed');
        } catch (err) {
          if (err?.code === 'BACKUP_FAILED') throw err;
          throw Object.assign(Error('Pre-deployment backup failed: ' + err.message), { code: 'BACKUP_FAILED' });
        }
        if (artifact.operation === 'replace') return await replaceApply({ dirs, principal, serverId, saved, artifact, signal, id, temp, tempName, backupSnapshot });
        await copyCandidate(path.join(artifact.root, 'mods', artifact.candidateName), temp, artifact.candidate, signal, () => { tempOwned = true; });
        record = { version: 1, id, serverId, status: 'prepared', candidateName: artifact.candidateName, sha256: artifact.candidate.sha256, size: artifact.candidate.size, tempName, revisionDigest: artifact.revisionDigest, backupSnapshot };
        await writeJournal(dirs, record, true, () => { journalCreated = true; });
        if (signal?.aborted) fail('CANCELLED', 'Deployment cancelled');
        await authorize(principal, serverId); await stopped(serverId); await receipt(serverId, saved.revisionName, artifact.revisionDigest, saved.verificationId);
        if ((await verifyRevision(artifact.root, { signal })).revisionDigest !== artifact.revisionDigest) fail('REVISION_CHANGED', 'Revision changed');
        await productionMatches(dirs, artifact);
        await fs.link(temp, path.join(dirs.mods, artifact.candidateName)); linked = true;
        const stat = await lstatBig(path.join(dirs.mods, artifact.candidateName));
        record = { ...record, status: 'committed', dev: stat.dev.toString(10), ino: stat.ino.toString(10) };
        await writeJournal(dirs, record);
        let cleanupWarning = false; try { await fs.unlink(temp); } catch { cleanupWarning = true; }
        return { transactionId: id, candidateName: artifact.candidateName, revisionDigest: artifact.revisionDigest, cleanupWarning, backupSnapshot };
      } catch (error) {
        if (linked) {
          try { const a = await lstatBig(temp), b = await lstatBig(path.join(dirs.mods, saved.candidateName)); if (!same(a, b)) fail('RECOVERY_REQUIRED', 'Deployment requires inspection'); await fs.unlink(path.join(dirs.mods, saved.candidateName)); }
          catch { fail('RECOVERY_REQUIRED', 'Deployment requires inspection: ' + id); }
        }
        if (tempOwned) { try { await fs.unlink(temp); } catch (cleanup) { if (cleanup.code !== 'ENOENT') fail('RECOVERY_REQUIRED', 'Deployment cleanup requires inspection: ' + id); } }
        if (journalCreated) { try { await fs.unlink(path.join(dirs.journals, id + '.json')); } catch (cleanup) { if (cleanup.code !== 'ENOENT') fail('RECOVERY_REQUIRED', 'Deployment cleanup requires inspection: ' + id); } }
        throw error;
      } finally { await lock.release(); }
    },
    async rollback({ principal, serverId, transactionId, confirmed }) {
      if (confirmed !== true) fail('CONFIRMATION_REQUIRED', 'Confirm deployment rollback');
      await authorize(principal, serverId); await stopped(serverId);
      const dirs = await roots(serverId), lock = await acquireServerLock(dirs.server, dirs.state);
      try {
        const record = await readJournal(dirs, transactionId, serverId);
        if (record.status !== 'committed') fail('INVALID_STATE', 'Deployment is not committed');
        const target = path.join(dirs.mods, record.candidateName);
        if (record.operation === 'replace') {
          const backup = path.join(dirs.mods, record.oldName);
          if (!await matches(target, record.newDev, record.newIno, record.size, record.sha256) || !await matches(backup, record.oldDev, record.oldIno, record.oldSize, record.oldSha256)) fail('PRODUCTION_CHANGED', 'Replacement or rollback file changed');
          await authorize(principal, serverId); await stopped(serverId);
          if (!await matches(target, record.newDev, record.newIno, record.size, record.sha256) || !await matches(backup, record.oldDev, record.oldIno, record.oldSize, record.oldSha256)) fail('PRODUCTION_CHANGED', 'Replacement or rollback file changed');
          await fs.rename(backup, target);
          try { await writeJournal(dirs, serializeJournal({ ...record, status: 'rolledback' })); } catch { fail('RECOVERY_REQUIRED', 'Rollback completed but its journal needs inspection: ' + transactionId); }
          return { transactionId, rolledBack: true };
        }
        const stat = await lstatBig(target);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.dev !== record.dev || stat.ino !== record.ino) fail('PRODUCTION_CHANGED', 'Deployed file changed');
        const actual = await hashFile(target, 64 * 1024 * 1024);
        if (actual.size !== record.size || actual.sha256 !== record.sha256) fail('PRODUCTION_CHANGED', 'Deployed file changed');
        await authorize(principal, serverId); await stopped(serverId);
        if (!same(stat, await lstatBig(target))) fail('PRODUCTION_CHANGED', 'Deployed file changed');
        await fs.unlink(target);
        try { await writeJournal(dirs, serializeJournal({ ...record, status: 'rolledback' })); }
        catch { fail('RECOVERY_REQUIRED', 'Rollback completed but its journal needs inspection: ' + transactionId); }
        return { transactionId, rolledBack: true };
      } finally { await lock.release(); }
    },
    async recover({ principal, serverId, transactionId, confirmed }) {
      if (confirmed !== true) fail('CONFIRMATION_REQUIRED', 'Confirm deployment recovery');
      await authorize(principal, serverId); await stopped(serverId);
      const dirs = await roots(serverId), lock = await acquireServerLock(dirs.server, dirs.state);
      try {
        const record = await readJournal(dirs, transactionId, serverId);
        if (record.status === 'rolledback') return { transactionId, status: 'rolledback' };
        if (record.operation === 'replace') return await replaceRecover({ dirs, principal, serverId, record });
        const temp = path.join(dirs.mods, record.tempName), target = path.join(dirs.mods, record.candidateName);
        const statOrNullBig = async file => { try { return await lstatBig(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };
        const tempStat = await statOrNullBig(temp), targetStat = await statOrNullBig(target);
        if (record.status === 'committed') {
          if (!targetStat || !targetStat.isFile() || targetStat.isSymbolicLink() || targetStat.dev !== record.dev || targetStat.ino !== record.ino) fail('RECOVERY_REQUIRED', 'Committed deployment changed');
          if (tempStat) {
            if (!tempStat.isFile() || tempStat.isSymbolicLink() || !same(tempStat, targetStat)) fail('RECOVERY_REQUIRED', 'Temporary file changed');
            await authorize(principal, serverId); await stopped(serverId); await fs.unlink(temp);
          }
          return { transactionId, status: 'committed' };
        }
        if (!tempStat && targetStat) fail('RECOVERY_REQUIRED', 'Cannot establish ownership of deployed file');
        if (tempStat) {
          if (!tempStat.isFile() || tempStat.isSymbolicLink()) fail('RECOVERY_REQUIRED', 'Temporary file changed');
          const actual = await hashFile(temp, 64 * 1024 * 1024);
          if (actual.size !== record.size || actual.sha256 !== record.sha256) fail('RECOVERY_REQUIRED', 'Temporary file changed');
          if (targetStat && (!targetStat.isFile() || targetStat.isSymbolicLink() || !same(tempStat, targetStat))) fail('RECOVERY_REQUIRED', 'Target was replaced');
          await authorize(principal, serverId); await stopped(serverId);
          if (targetStat) await fs.unlink(target);
          await fs.unlink(temp);
        }
        await writeJournal(dirs, serializeJournal({ ...record, status: 'rolledback' }));
        return { transactionId, status: 'rolledback' };
      } finally { await lock.release(); }
    },
  };
}
