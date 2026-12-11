import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { requirePermission } from './authorization.js';
import { inspectServer } from './inspect.js';
import { versionByHash } from './modrinth.js';
import { createModrinthCandidates } from './modrinth-candidates.js';
import { createSandboxUpdate } from './sandbox-update.js';
import { createBootVerification } from './boot-verification.js';
import { createRepairDeployment } from './repair-deployment.js';
import { createBootReceiptRegistry } from './isolated-runtime.js';
import { verifyRevision } from './revision-integrity.js';

const fail = (code, message) => { throw Object.assign(Error(message), { code }); };
const safeName = (name) =>
  typeof name === 'string' &&
  name.length > 0 &&
  name.length <= 180 &&
  name !== '.' &&
  name !== '..' &&
  !/[<>:"/\\|?*\x00-\x1f]/.test(name) &&
  !/[. ]$/.test(name) &&
  !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name);

export function createSafeModUpdatePipeline({
  resolveRoots,
  resolvePrincipal,
  runInVerifiedSandbox,
  serverStopped,
  fetcher = fetch,
  receiptRegistry = createBootReceiptRegistry(),
  clock = Date.now,
} = {}) {
  if (
    typeof resolveRoots !== 'function' ||
    typeof resolvePrincipal !== 'function' ||
    typeof runInVerifiedSandbox !== 'function' ||
    typeof serverStopped !== 'function'
  ) {
    fail('INVALID_ARGUMENT', 'Trusted resolvers, isolated sandbox runner, and serverStopped check are required');
  }

  const modrinth = createModrinthCandidates({ fetcher });
  const bootVerifier = createBootVerification({ runInVerifiedSandbox, resolvePrincipal });
  const deployer = createRepairDeployment({
    resolveRoots: async (serverId) => {
      const r = await resolveRoots(serverId);
      return {
        ...r,
        serverRoot: r?.serverRoot || r?.productionRoot,
      };
    },
    resolvePrincipal,
    resolveVerification: receiptRegistry.resolveVerification,
    serverStopped,
    clock,
  });
  const pendingUpdates = new Map();

  return {
    async checkCompatibleUpdates({ principal, serverId, cloneName, minecraft, allowNetwork = false, signal } = {}) {
      if (allowNetwork !== true) fail('CONSENT_REQUIRED', 'Confirm network access to check compatible mod updates');
      if (typeof serverId !== 'string' || !serverId.trim() || serverId === '*' || !safeName(cloneName)) {
        fail('INVALID_ARGUMENT', 'Invalid serverId or cloneName');
      }
      requirePermission(principal, 'sandbox.run', serverId);

      const roots = await resolveRoots(serverId);
      const cloneRoot = path.join(await fs.realpath(roots.sandboxRoot), cloneName);
      const verifiedClone = await verifyRevision(cloneRoot, { signal });
      const inspection = await inspectServer(cloneRoot, { offline: true });

      const updates = [];
      const unidentified = [];

      for (const item of inspection.items || []) {
        if (signal?.aborted) fail('CANCELLED', 'Update check cancelled');
        const meta = item.meta;
        if (!meta || meta.loader !== 'fabric' || meta.nestedIn || !meta.sha512) continue;

        let projectInfo = null;
        try {
          projectInfo = await versionByHash(meta.sha512, fetcher);
        } catch {
          projectInfo = null;
        }
        if (!projectInfo?.project) {
          unidentified.push({ file: item.file, modId: meta.id, reason: 'No Modrinth hash match' });
          continue;
        }

        const listed = await modrinth.list({ projectId: projectInfo.project, minecraft, allowNetwork: true }, signal);
        let matched = null;
        for (const ver of listed) {
          const files = Array.isArray(ver.files) ? ver.files : [];
          const primaryFile = files.find((f) => f.primary) || files[0];
          if (primaryFile?.sha512 && primaryFile.sha512 !== meta.sha512) {
            matched = { ver, primaryFile };
            break;
          }
        }
        if (matched) {
          const updateId = randomUUID();
          const entry = {
            updateId,
            targetName: item.file,
            modId: meta.id,
            currentVersion: meta.version,
            currentSha512: meta.sha512,
            projectId: projectInfo.project,
            versionId: matched.ver.versionId,
            versionNumber: matched.ver.versionNumber,
            minecraft,
            file: matched.primaryFile,
          };
          while (pendingUpdates.size >= 256) pendingUpdates.delete(pendingUpdates.keys().next().value);
          pendingUpdates.set(updateId, {
            ...entry,
            serverId,
            cloneName,
            createdAt: clock(),
          });
          updates.push(entry);
        }
      }

      return {
        cloneName,
        revisionDigest: verifiedClone.revisionDigest,
        updates,
        unidentified,
      };
    },

    async stageAndVerifyUpdate({
      principal,
      serverId,
      cloneName,
      revisionName,
      targetName,
      minecraft,
      updateId,
      updateCandidate,
      allowNetwork = false,
      confirmed = false,
      eulaAccepted,
      eulaAcceptedBy,
      eulaAcceptedAt,
      timeoutMs = 60_000,
      signal,
      onProgress = () => {},
    } = {}) {
      if (allowNetwork !== true || confirmed !== true) {
        fail('CONSENT_REQUIRED', 'Confirm candidate download and sandbox staging');
      }
      if (!safeName(cloneName) || !safeName(revisionName)) {
        fail('INVALID_ARGUMENT', 'Invalid cloneName or revisionName');
      }
      const resolvedId = typeof updateId === 'string' && updateId ? updateId : typeof updateCandidate?.updateId === 'string' ? updateCandidate.updateId : '';
      const authUpdate = resolvedId ? pendingUpdates.get(resolvedId) : null;
      const effectiveCandidate = authUpdate || updateCandidate;
      if (authUpdate && (authUpdate.serverId !== serverId || authUpdate.cloneName !== cloneName)) {
        fail('FORBIDDEN', 'Update candidate is bound to a different server or clone');
      }
      if (!effectiveCandidate?.projectId || !effectiveCandidate?.versionId || !effectiveCandidate?.file?.sha512) {
        fail('INVALID_ARGUMENT', 'Valid updateCandidate metadata and SHA-512 hash required');
      }
      const effectiveTarget = authUpdate ? authUpdate.targetName : targetName;
      const effectiveMinecraft = authUpdate ? authUpdate.minecraft : minecraft;
      requirePermission(principal, 'sandbox.run', serverId);

      const roots = await resolveRoots(serverId);
      const candidateRoot = await fs.realpath(roots.candidateRoot);
      const candidateName = `update-${effectiveCandidate.projectId}-${randomUUID().slice(0, 8)}.jar`;

      await modrinth.download(
        {
          projectId: effectiveCandidate.projectId,
          versionId: effectiveCandidate.versionId,
          minecraft: effectiveMinecraft,
          expectedSha512: effectiveCandidate.file.sha512,
          candidateName,
          allowNetwork: true,
          confirmed: true,
          candidateRoot,
        },
        {
          signal,
          onProgress,
          authorize: async () => {
            const current = await resolvePrincipal(principal.id);
            if (!current || current.id !== principal.id) fail('FORBIDDEN', 'Permission denied');
            requirePermission(current, 'sandbox.run', serverId);
          },
        }
      );

      const updater = createSandboxUpdate({ resolveRoots, resolvePrincipal });
      const prepared = await updater(
        {
          principal,
          serverId,
          cloneName,
          revisionName,
          targetName: effectiveTarget,
          candidateName,
        },
        { signal, onProgress }
      );

      const verification = await bootVerifier.verify({
        principal,
        serverId,
        revisionId: revisionName,
        revisionDigest: prepared.revisionDigest,
        eulaAccepted,
        eulaAcceptedBy: eulaAcceptedBy || principal.id,
        eulaAcceptedAt,
        timeoutMs,
        signal,
        onProgress,
      });

      if (verification.status !== 'verified') {
        return {
          status: 'verification_failed',
          prepared,
          verification,
          receipt: null,
        };
      }

      const receipt = receiptRegistry.issue({
        serverId,
        revisionName,
        revisionDigest: prepared.revisionDigest,
        verificationResult: verification,
      });

      return {
        status: 'verified',
        prepared,
        verification,
        receipt,
      };
    },

    async deployVerifiedUpdate({ principal, serverId, revisionName, verificationId, confirmed = false, signal } = {}) {
      if (confirmed !== true) fail('CONFIRMATION_REQUIRED', 'Confirm verified update deployment');
      const preview = await deployer.preview({ principal, serverId, revisionName, verificationId });
      const applied = await deployer.apply({
        principal,
        serverId,
        ticket: preview.ticket,
        confirmed: true,
        signal,
      });
      return { preview, applied };
    },

    rollback: deployer.rollback,
    recover: deployer.recover,
    listDeployments: deployer.list,
  };
}
