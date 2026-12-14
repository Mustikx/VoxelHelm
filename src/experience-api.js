import { randomUUID, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  unifiedSearch,
  getModrinthProjectDetails,
  getModrinthProjectVersions,
  getCurseForgeProjectDetails,
  getCurseForgeProjectFiles,
  getCurseForgeFileChangelog,
} from './content-providers.js';
import {
  detectServerContext,
  resolveContentPlan,
  executeContentPlan,
  listInstalledContent,
  toggleContentEnabled,
  removeContent,
  pinContent,
  identifyManualContentByHash,
  checkContentUpdates,
  analyzeMigrationCompatibility,
  saveModProfile,
  listModProfiles,
  applyModProfile,
  exportModrinthPack,
} from './content-manager.js';
import {
  discoverJavaInstallations,
  installManagedJava,
  recommendedJavaForMinecraft,
  getServerJavaPreference,
  setServerJavaPreference,
  getServerResourceLimits,
  setServerResourceLimits,
} from './java-manager.js';
import {
  createServerInstance,
  importExistingServer,
  listTemplates,
  saveTemplate,
  inspectModpackArchive,
  installModpack,
  migrateServerVersion,
} from './server-creator.js';
import {
  listDirectory,
  readFileText,
  writeFileText,
  createEntry,
  renameEntry,
  deleteEntry,
  copyFileBetweenServers,
} from './file-manager.js';
import { listPlayers, inspectPlayerProfile, mutatePlayerList } from './player-manager.js';
import {
  inspectProxyConfig,
  upsertProxyBackend,
  createSleepWakeProxy,
  createPlayitManager,
  createIdleSleepMonitor,
} from './network-manager.js';
import { createDiscordBridge, parseMinecraftChatLine } from './discord-bridge.js';
import { runSshCommand } from './ssh-remote.js';
import { listWorlds, inspectWorldRegions, deleteWorldRegion } from './world-manager.js';
import { createAutomationWorkspace } from './scripting-tools.js';
import { cloudAiAdvice } from './ai-cloud.js';
import { checkDockerAvailability, writeDockerCompose } from './docker-manager.js';
import { withServerOperationLock } from './operation-lock.js';

const PLAN_TTL_MS = 15 * 60 * 1000;
const MAX_STORED_PLANS = 100;
const MAX_ACTIVE_OPS = 100;

export function createExperienceRouter({
  stateRoot,
  getSelected,
  getChild,
  getSessionId = () => 'default-session',
  getRegisteredServerDirs = async () => [],
  acquireMutation = () => () => {},
  configureRemoteListener = async () => ({ listening: false }),
  getRemoteListenerStatus = () => ({ listening: false, optedIn: false, host: '127.0.0.1', port: 0 }),
  onWakeServer,
  onIdleSleepServer,
  sendServerCommand,
}) {
  const settingsPath = path.join(stateRoot, 'experience-settings.json');
  const activeOps = new Map();
  const storedPlans = new Map(); // planId -> { plan, serverDir, sessionId, createdAt }
  const discord = createDiscordBridge(stateRoot);
  const automation = createAutomationWorkspace(stateRoot);
  const playit = createPlayitManager();
  let sleepProxy = null;
  let discordConfigLoaded = false;

  const idleMonitor = createIdleSleepMonitor({
    onIdleSleep: async ({ port, motd }) => {
      if (typeof onIdleSleepServer === 'function') {
        await onIdleSleepServer();
      }
      if (getChild()) {
        throw Error('Managed server did not exit before enabling sleep proxy');
      }
      if (getSelected()) {
        if (sleepProxy) await sleepProxy.stop();
        sleepProxy = createSleepWakeProxy({
          port,
          motd,
          onWake: async () => {
            if (sleepProxy) await sleepProxy.stop();
            if (typeof onWakeServer === 'function') await onWakeServer();
          },
        });
        await sleepProxy.start();
      }
    },
  });

  function pruneCompletedOps() {
    while (activeOps.size >= MAX_ACTIVE_OPS) {
      let removed = false;
      for (const [id, entry] of activeOps.entries()) {
        if (entry.status !== 'running') {
          activeOps.delete(id);
          removed = true;
          break;
        }
      }
      if (!removed) {
        const oldest = activeOps.keys().next().value;
        if (oldest !== undefined) activeOps.delete(oldest);
        else break;
      }
    }
  }

  function pruneExpiredPlans() {
    const now = Date.now();
    for (const [id, entry] of storedPlans.entries()) {
      if (now - entry.createdAt > PLAN_TTL_MS) storedPlans.delete(id);
    }
    while (storedPlans.size > MAX_STORED_PLANS) {
      const oldest = storedPlans.keys().next().value;
      if (oldest === undefined) break;
      storedPlans.delete(oldest);
    }
  }

  async function loadSettings() {
    try {
      return JSON.parse(await fs.readFile(settingsPath, 'utf8'));
    } catch {
      return {};
    }
  }

  async function saveSettings(patch) {
    const current = await loadSettings();
    const next = { ...current, ...patch };
    await fs.mkdir(stateRoot, { recursive: true, mode: 0o700 });
    await fs.writeFile(settingsPath, JSON.stringify(next, null, 2), { mode: 0o600 });
    return {
      hasCurseForgeKey: Boolean(next.curseforgeApiKey || process.env.VOXELHELM_CURSEFORGE_API_KEY),
      hasCloudAiKey: Boolean(next.cloudAiApiKey),
      cloudAiEndpoint: next.cloudAiEndpoint || 'https://api.openai.com/v1/chat/completions',
      cloudAiModel: next.cloudAiModel || 'gpt-4o-mini',
      cloudAiOptIn: Boolean(next.cloudAiOptIn),
      remoteDashboardOptIn: Boolean(next.remoteDashboardOptIn),
      hasRemoteToken: Boolean(next.remoteDashboardToken),
    };
  }

  async function getCurseForgeKey(data) {
    if (typeof data?.apiKey === 'string' && data.apiKey.trim()) return data.apiKey.trim();
    const s = await loadSettings();
    return s.curseforgeApiKey || process.env.VOXELHELM_CURSEFORGE_API_KEY || '';
  }

  async function ensureDiscordLoaded() {
    if (!discordConfigLoaded) {
      await discord.loadConfig();
      discordConfigLoaded = true;
    }
  }

  async function onServerLine(line) {
    idleMonitor.consumeConsoleLine(line);
    await ensureDiscordLoaded();
    const st = discord.status();
    if (!st.enabled) return;
    const parsed = parseMinecraftChatLine(line);
    if (!parsed) return;
    if (parsed.kind === 'chat' && st.notifyEvents?.chat) {
      await discord.sendNotification(`**${parsed.player}**: ${parsed.message}`).catch(() => {});
    } else if (parsed.kind === 'join' && st.notifyEvents?.playerJoinLeave) {
      await discord.sendNotification(`➕ **${parsed.player}** joined the server`).catch(() => {});
    } else if (parsed.kind === 'leave' && st.notifyEvents?.playerJoinLeave) {
      await discord.sendNotification(`➖ **${parsed.player}** left the server`).catch(() => {});
    }
  }

  function syncDiscordPolling() {
    const st = discord.status();
    if (st.enabled && st.hasBotToken && st.channelId && getChild() && typeof sendServerCommand === 'function') {
      discord.startPolling(async (msg) => {
        if (getChild()) await sendServerCommand(msg.command);
      });
    } else {
      discord.stopPolling();
    }
  }

  async function onServerStateChange(state, detail = '') {
    idleMonitor.setServerRunning(state === 'running' || state === 'starting');
    await ensureDiscordLoaded();
    syncDiscordPolling();
    const st = discord.status();
    if (!st.enabled) return;
    if (state === 'running' && st.notifyEvents?.start) {
      await discord.sendNotification('🟢 Minecraft server is now online.').catch(() => {});
    } else if (state === 'stopped' && st.notifyEvents?.stop) {
      await discord.sendNotification('🟡 Minecraft server stopped.').catch(() => {});
    } else if (state === 'crashed' && st.notifyEvents?.crash) {
      await discord.sendNotification(`🔴 Minecraft server crashed${detail ? `: ${detail}` : '.'}`).catch(() => {});
    }
  }

  async function handleExperienceAction(action, data = {}) {
    const selected = getSelected();
    const running = Boolean(getChild());
    const sessionId = String(getSessionId() || 'default-session');

    // Settings (redacted)
    if (action === 'exp-settings-get') {
      const s = await loadSettings();
      return {
        hasCurseForgeKey: Boolean(s.curseforgeApiKey || process.env.VOXELHELM_CURSEFORGE_API_KEY),
        hasCloudAiKey: Boolean(s.cloudAiApiKey),
        cloudAiEndpoint: s.cloudAiEndpoint || 'https://api.openai.com/v1/chat/completions',
        cloudAiModel: s.cloudAiModel || 'gpt-4o-mini',
        cloudAiOptIn: Boolean(s.cloudAiOptIn),
        remoteDashboardOptIn: Boolean(s.remoteDashboardOptIn),
        hasRemoteToken: Boolean(s.remoteDashboardToken),
      };
    }
    if (action === 'exp-settings-save') {
      return saveSettings(data);
    }

    // Remote Web Dashboard (opt-in + actual listener + token rotation)
    if (action === 'remote-dashboard-status') {
      const s = await loadSettings();
      return {
        optedIn: Boolean(s.remoteDashboardOptIn),
        bindHost: s.remoteDashboardOptIn ? (s.remoteDashboardBind || '127.0.0.1') : '127.0.0.1',
        hasToken: Boolean(s.remoteDashboardToken),
        listener: getRemoteListenerStatus(),
      };
    }
    if (action === 'remote-dashboard-revoke') {
      const listener = await configureRemoteListener({ optedIn: false });
      const saved = await saveSettings({
        remoteDashboardOptIn: false,
        remoteDashboardBind: '127.0.0.1',
        remoteDashboardToken: '',
      });
      return { ...saved, listener, revoked: true };
    }
    if (action === 'remote-dashboard-configure') {
      const s = await loadSettings();
      const optedIn = Boolean(data.optedIn);
      let remoteToken = s.remoteDashboardToken || '';
      let issuedToken = null;
      if (optedIn && (data.rotateToken || !remoteToken)) {
        remoteToken = randomBytes(24).toString('hex');
        issuedToken = remoteToken;
      } else if (!optedIn) {
        remoteToken = '';
      }
      const patch = {
        remoteDashboardOptIn: optedIn,
        remoteDashboardBind: optedIn && data.allowLan ? '0.0.0.0' : '127.0.0.1',
        remoteDashboardToken: remoteToken,
      };
      const listener = await configureRemoteListener({
        optedIn,
        allowLan: Boolean(data.allowLan),
        port: data.port || 0,
        remoteToken,
        ttlSeconds: data.ttlSeconds,
        role: data.role,
        tlsCert: data.tlsCert,
        tlsKey: data.tlsKey,
        tlsCertFile: data.tlsCertFile,
        tlsKeyFile: data.tlsKeyFile,
      });
      const saved = await saveSettings(patch);
      return { ...saved, listener, issuedToken };
    }

    // --- A. Content Center ---
    if (action === 'content-search') {
      const apiKey = await getCurseForgeKey(data);
      return unifiedSearch({ ...data, apiKey });
    }
    if (action === 'content-details') {
      if (data.provider === 'curseforge') {
        const apiKey = await getCurseForgeKey(data);
        const [details, versions] = await Promise.all([
          getCurseForgeProjectDetails(data.projectId, { apiKey }),
          getCurseForgeProjectFiles(data.projectId, { loader: data.loader || '', minecraftVersion: data.minecraftVersion || '', apiKey }),
        ]);
        return { details, versions };
      }
      const [details, versions] = await Promise.all([
        getModrinthProjectDetails(data.projectId),
        getModrinthProjectVersions(data.projectId, { loader: data.loader || '', minecraftVersion: data.minecraftVersion || '' }),
      ]);
      return { details, versions };
    }
    if (action === 'content-changelog') {
      if (data.provider === 'curseforge') {
        const apiKey = await getCurseForgeKey(data);
        return { changelog: await getCurseForgeFileChangelog(data.projectId, data.versionId, { apiKey }) };
      }
      const versions = await getModrinthProjectVersions(data.projectId, {});
      const v = versions.find((item) => item.versionId === data.versionId);
      return { changelog: v?.changelog || '' };
    }
    if (action === 'content-op-status') {
      const op = activeOps.get(String(data.opId || ''));
      if (!op) throw Error('Operation not found');
      return { opId: data.opId, status: op.status, progress: op.progress, error: op.error, result: op.result };
    }
    if (action === 'content-op-cancel') {
      const op = activeOps.get(String(data.opId || ''));
      if (!op) throw Error('Operation not found');
      op.controller.abort();
      return { cancelled: true };
    }

    // --- B. Java & Server Creation ---
    if (action === 'java-discover') {
      return {
        installations: await discoverJavaInstallations({ stateRoot }),
        recommended: data.minecraftVersion ? recommendedJavaForMinecraft(data.minecraftVersion) : 21,
      };
    }
    if (action === 'java-install') {
      return installManagedJava(data.major, { stateRoot });
    }
    if (action === 'server-create') {
      return createServerInstance(data);
    }
    if (action === 'server-import') {
      return importExistingServer(data.sourceDir, { targetDir: data.targetDir || null, copy: Boolean(data.copy) });
    }
    if (action === 'templates-list') {
      return listTemplates(stateRoot);
    }
    if (action === 'templates-save') {
      return saveTemplate(stateRoot, data);
    }
    if (action === 'modpack-inspect') {
      return inspectModpackArchive(data.archivePath);
    }
    if (action === 'modpack-install') {
      if (running) throw Error('Stop the managed server before installing a modpack');
      const apiKey = await getCurseForgeKey(data);
      const release = acquireMutation();
      try {
        return await withServerOperationLock(data.targetDir || selected || stateRoot, 'modpack-install', () =>
          installModpack(data.archivePath, data.targetDir, {
            curseforgeApiKey: apiKey,
            installLoader: data.installLoader !== false,
            serverRunning: running,
          })
        );
      } finally {
        release();
      }
    }
    if (action === 'docker-status') {
      return checkDockerAvailability();
    }
    if (action === 'exp-contract-info') {
      return {
        branch: 'dev/v2-experience',
        contractDoc: 'docs/integration/experience-api.md',
        actionsCount: 66,
        providers: ['modrinth', 'curseforge'],
      };
    }

    // --- D. Discord, Automation, SSH, Playit, Sleep ---
    if (action === 'discord-status') {
      await ensureDiscordLoaded();
      return discord.status();
    }
    if (action === 'discord-save') {
      const res = await discord.saveConfig(data);
      discordConfigLoaded = true;
      syncDiscordPolling();
      return res;
    }
    if (action === 'discord-test') {
      await ensureDiscordLoaded();
      return discord.sendNotification(data.message || 'VoxelHelm Discord test notification');
    }
    if (action === 'discord-poll-now') {
      await ensureDiscordLoaded();
      const msgs = await discord.pollIncomingMessages();
      const forwarded = [];
      for (const m of msgs) {
        if (running && typeof sendServerCommand === 'function') {
          await sendServerCommand(m.command);
          forwarded.push(m);
        }
      }
      return { received: msgs.length, forwarded };
    }
    if (action === 'ssh-exec') {
      return runSshCommand(data);
    }
    if (action === 'playit-status') return playit.status();
    if (action === 'playit-start') return playit.start(data);
    if (action === 'playit-stop') return playit.stop();
    if (action === 'sleep-status') return sleepProxy ? sleepProxy.status() : { active: false };
    if (action === 'sleep-idle-status') return idleMonitor.status();
    if (action === 'sleep-configure-idle') return idleMonitor.configure(data);
    if (action === 'sleep-start') {
      if (running) throw Error('Stop the server before enabling sleep-wake proxy');
      if (sleepProxy) await sleepProxy.stop();
      sleepProxy = createSleepWakeProxy({
        port: Number(data.port) || 25565,
        motd: data.motd || 'Server is sleeping. Connect to wake!',
        onWake: async () => {
          if (sleepProxy) await sleepProxy.stop();
          if (typeof onWakeServer === 'function') await onWakeServer();
        },
      });
      return sleepProxy.start();
    }
    if (action === 'sleep-stop') {
      if (!sleepProxy) return { active: false };
      return sleepProxy.stop();
    }
    if (action === 'scripts-list') return automation.listScripts();
    if (action === 'scripts-save') return automation.saveScript(data);
    if (action === 'scripts-delete') return automation.deleteScript(data.id, { confirmed: data.confirmed === true });
    if (action === 'scripts-run') return automation.runScript(data.id, sendServerCommand);
    if (action === 'ai-cloud-advice') {
      const s = await loadSettings();
      return cloudAiAdvice({
        enabled: data.enabled === true,
        cloudOptIn: Boolean(s.cloudAiOptIn || data.cloudOptIn),
        endpoint: s.cloudAiEndpoint || data.endpoint || 'https://api.openai.com/v1/chat/completions',
        apiKey: s.cloudAiApiKey || data.apiKey || '',
        model: data.model || s.cloudAiModel || 'gpt-4o-mini',
        prompt: data.prompt,
        language: data.language || 'en',
      });
    }

    // --- Selected-server actions ---
    const serverScoped = new Set([
      'content-context', 'content-plan', 'content-execute', 'content-installed',
      'content-toggle', 'content-remove', 'content-pin', 'content-identify', 'content-updates',
      'mod-profile-save', 'mod-profile-list', 'mod-profile-apply', 'modpack-export',
      'java-get-server', 'java-set-server', 'server-limits-get', 'server-limits-set',
      'server-migrate', 'server-migration-compatibility', 'docker-compose-write',
      'files-list', 'files-read', 'files-write', 'files-create', 'files-rename', 'files-delete', 'files-copy-between',
      'players-list', 'players-profile', 'players-mutate',
      'proxy-inspect', 'proxy-upsert',
      'worlds-list', 'worlds-regions', 'worlds-region-delete',
    ]);
    if (!serverScoped.has(action)) return undefined;
    if (!selected) throw Error('Select a server folder first');

    if (action === 'content-context') return detectServerContext(selected);
    if (action === 'content-plan') {
      const apiKey = await getCurseForgeKey(data);
      const plan = await resolveContentPlan({ serverDir: selected, requests: data.requests, curseforgeApiKey: apiKey });
      pruneExpiredPlans();
      storedPlans.set(plan.planId, {
        plan,
        serverDir: path.resolve(selected),
        sessionId,
        createdAt: Date.now(),
      });
      return plan;
    }
    if (action === 'content-execute') {
      if (running) throw Error('Stop the managed server before installing or updating content');
      const planId = typeof data.planId === 'string' ? data.planId : '';
      if (!planId) throw Error('Authoritative planId is required; client-supplied execution plans are rejected');
      pruneExpiredPlans();
      const stored = storedPlans.get(planId);
      if (!stored) throw Error('Installation plan expired or not found; preview changes again');
      if (stored.serverDir !== path.resolve(selected) || stored.sessionId !== sessionId) {
        throw Error('Installation plan does not match the selected server or authorized session');
      }
      storedPlans.delete(planId); // single-use plan

      const release = acquireMutation();
      const opId = randomUUID();
      const controller = new AbortController();
      pruneCompletedOps();
      const op = {
        controller,
        status: 'running',
        progress: { phase: 'starting', current: 0, total: stored.plan.actions?.length || 0 },
        error: null,
        result: null,
      };
      activeOps.set(opId, op);
      executeContentPlan({
        serverDir: selected,
        plan: stored.plan,
        createBackup: Boolean(data.createBackup),
        backupDestination: data.backupDestination || null,
        stateRoot,
        serverRunning: running,
        isServerRunning: () => Boolean(getChild()),
        isAuthorized: () => stored.sessionId === String(getSessionId() || ''),
        signal: controller.signal,
        onProgress: (p) => {
          op.progress = p;
        },
      })
        .then((res) => {
          op.status = 'completed';
          op.result = res;
        })
        .catch((err) => {
          op.status = controller.signal.aborted ? 'cancelled' : 'failed';
          op.error = err.message;
        })
        .finally(() => {
          release();
        });
      return { opId };
    }
    if (action === 'content-installed') return listInstalledContent(selected);
    if (action === 'content-toggle') {
      const release = acquireMutation();
      try {
        return await toggleContentEnabled(selected, data.contentType, data.filename, data.enabled, { serverRunning: running });
      } finally {
        release();
      }
    }
    if (action === 'content-remove') {
      const release = acquireMutation();
      try {
        return await removeContent(selected, data.contentType, data.filename, { confirmed: data.confirmed === true, serverRunning: running });
      } finally {
        release();
      }
    }
    if (action === 'content-pin') return pinContent(selected, data.filename, data.pinned);
    if (action === 'content-identify') return identifyManualContentByHash(selected, data.contentType, data.filename);
    if (action === 'content-updates') {
      const apiKey = await getCurseForgeKey(data);
      return checkContentUpdates(selected, { curseforgeApiKey: apiKey });
    }
    if (action === 'mod-profile-save') return saveModProfile(selected, data.name);
    if (action === 'mod-profile-list') return listModProfiles(selected);
    if (action === 'mod-profile-apply') {
      const release = acquireMutation();
      try {
        return await withServerOperationLock(selected, 'mod-profile-apply', () =>
          applyModProfile(selected, data.name, { serverRunning: running })
        );
      } finally {
        release();
      }
    }
    if (action === 'modpack-export') return exportModrinthPack(selected, data);

    if (action === 'java-get-server') return { javaPath: await getServerJavaPreference(selected) };
    if (action === 'java-set-server') return setServerJavaPreference(selected, data.javaPath ?? null);
    if (action === 'server-limits-get') return getServerResourceLimits(selected);
    if (action === 'server-limits-set') return setServerResourceLimits(selected, data || {});
    if (action === 'server-migration-compatibility') {
      const apiKey = await getCurseForgeKey(data);
      return analyzeMigrationCompatibility(selected, {
        targetMinecraftVersion: data.targetMinecraftVersion,
        targetLoader: data.targetLoader || data.distribution,
        curseforgeApiKey: apiKey,
      });
    }
    if (action === 'server-migrate') {
      const release = acquireMutation();
      try {
        return await withServerOperationLock(selected, 'server-migrate', () =>
          migrateServerVersion(selected, { ...data, serverRunning: running })
        );
      } finally {
        release();
      }
    }
    if (action === 'docker-compose-write') return writeDockerCompose(selected, data);

    if (action === 'files-list') return listDirectory(selected, data.path || '');
    if (action === 'files-read') return readFileText(selected, data.path);
    if (action === 'files-write') return writeFileText(selected, data.path, data.content);
    if (action === 'files-create') return createEntry(selected, data.path, data.kind || 'file');
    if (action === 'files-rename') return renameEntry(selected, data.from, data.to);
    if (action === 'files-delete') return deleteEntry(selected, data.path, { confirmed: data.confirmed === true });
    if (action === 'files-copy-between') {
      const destRaw = String(data.targetServerDir || selected || '').trim();
      if (!destRaw || !path.isAbsolute(destRaw)) {
        throw Error('Target server must be selected or registered in Server Registry');
      }
      const destReal = await fs.realpath(destRaw).catch(() => path.resolve(destRaw));
      const regDirs = await Promise.all(
        [selected, ...(await getRegisteredServerDirs())].map((d) => fs.realpath(d).catch(() => path.resolve(d)))
      );
      if (!new Set(regDirs).has(destReal)) {
        throw Error('Target server must be selected or registered in Server Registry');
      }
      const release = acquireMutation();
      try {
        return await copyFileBetweenServers(selected, data.from, destReal, data.to, { overwrite: data.overwrite === true });
      } finally {
        release();
      }
    }

    if (action === 'players-list') return listPlayers(selected);
    if (action === 'players-profile') return inspectPlayerProfile(selected, data.uuid);
    if (action === 'players-mutate') return mutatePlayerList(selected, data.listType, data.op, data);

    if (action === 'proxy-inspect') return inspectProxyConfig(selected);
    if (action === 'proxy-upsert') return upsertProxyBackend(selected, data);

    if (action === 'worlds-list') return listWorlds(selected);
    if (action === 'worlds-regions') return inspectWorldRegions(selected, data.worldFolder, data.dimension || 'overworld');
    if (action === 'worlds-region-delete') {
      const release = acquireMutation();
      try {
        return await withServerOperationLock(selected, 'worlds-region-delete', () =>
          deleteWorldRegion(selected, data.worldFolder, data.dimension || 'overworld', data.regionFile, {
            confirmed: data.confirmed === true,
            serverRunning: running,
          })
        );
      } finally {
        release();
      }
    }

    return undefined;
  }

  async function shutdown() {
    idleMonitor.stop();
    discord.stopPolling();
    playit.stop();
    if (sleepProxy) {
      await sleepProxy.stop().catch(() => {});
      sleepProxy = null;
    }
  }

  handleExperienceAction.onServerLine = onServerLine;
  handleExperienceAction.onServerStateChange = onServerStateChange;
  handleExperienceAction.shutdown = shutdown;
  return handleExperienceAction;
}
