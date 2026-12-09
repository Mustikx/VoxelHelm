import { randomUUID } from 'node:crypto';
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
} from './content-manager.js';
import {
  discoverJavaInstallations,
  installManagedJava,
  recommendedJavaForMinecraft,
  getServerJavaPreference,
  setServerJavaPreference,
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
import { checkDockerAvailability, writeDockerCompose } from './docker-manager.js';
import {
  listDirectory,
  readFileText,
  writeFileText,
  createEntry,
  renameEntry,
  deleteEntry,
} from './file-manager.js';
import { listPlayers, inspectPlayerProfile, mutatePlayerList } from './player-manager.js';
import {
  inspectProxyConfig,
  upsertProxyBackend,
  createSleepWakeProxy,
  createPlayitManager,
} from './network-manager.js';
import { createDiscordBridge } from './discord-bridge.js';
import { runSshCommand } from './ssh-remote.js';
import { listWorlds, inspectWorldRegions, deleteWorldRegion } from './world-manager.js';
import { createAutomationWorkspace } from './scripting-tools.js';
import { cloudAiAdvice } from './ai-cloud.js';

export function createExperienceRouter({ stateRoot, getSelected, getChild, onWakeServer, sendServerCommand }) {
  const settingsPath = path.join(stateRoot, 'experience-settings.json');
  const activeOps = new Map(); // opId -> { controller, progress, status, error, result }
  const discord = createDiscordBridge(stateRoot);
  const automation = createAutomationWorkspace(stateRoot);
  const playit = createPlayitManager();
  let sleepProxy = null;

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
      hasCurseForgeKey: Boolean(next.curseforgeApiKey),
      hasCloudAiKey: Boolean(next.cloudAiApiKey),
      cloudAiEndpoint: next.cloudAiEndpoint || 'https://api.openai.com/v1/chat/completions',
      cloudAiModel: next.cloudAiModel || 'gpt-4o-mini',
      cloudAiOptIn: Boolean(next.cloudAiOptIn),
      remoteDashboardOptIn: Boolean(next.remoteDashboardOptIn),
    };
  }

  async function getCurseForgeKey(data) {
    if (typeof data?.apiKey === 'string' && data.apiKey.trim()) return data.apiKey.trim();
    const s = await loadSettings();
    return s.curseforgeApiKey || process.env.VOXELHELM_CURSEFORGE_API_KEY || '';
  }

  return async function handleExperienceAction(action, data = {}) {
    const selected = getSelected();
    const running = Boolean(getChild());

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
      };
    }
    if (action === 'exp-settings-save') {
      return saveSettings(data);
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

    // --- B. Java & Server Creation (do not require selected server) ---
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
      const apiKey = await getCurseForgeKey(data);
      return installModpack(data.archivePath, data.targetDir, {
        curseforgeApiKey: apiKey,
        installLoader: data.installLoader !== false,
      });
    }
    if (action === 'docker-status') {
      return checkDockerAvailability();
    }
    if (action === 'exp-contract-info') {
      return {
        branch: 'dev/v2-experience',
        contractDoc: 'docs/integration/experience-api.md',
        actionsCount: 44,
        providers: ['modrinth', 'curseforge'],
      };
    }

    // --- D. Discord, Automation, SSH, Playit ---
    if (action === 'discord-status') {
      await discord.loadConfig();
      return discord.status();
    }
    if (action === 'discord-save') {
      return discord.saveConfig(data);
    }
    if (action === 'discord-test') {
      await discord.loadConfig();
      return discord.sendNotification(data.message || 'VoxelHelm Discord test notification');
    }
    if (action === 'ssh-exec') {
      return runSshCommand(data);
    }
    if (action === 'playit-status') return playit.status();
    if (action === 'playit-start') return playit.start(data);
    if (action === 'playit-stop') return playit.stop();
    if (action === 'sleep-status') return sleepProxy ? sleepProxy.status() : { active: false };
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
      'java-get-server', 'java-set-server',
      'server-migrate', 'docker-compose-write',
      'files-list', 'files-read', 'files-write', 'files-create', 'files-rename', 'files-delete',
      'players-list', 'players-profile', 'players-mutate',
      'proxy-inspect', 'proxy-upsert',
      'worlds-list', 'worlds-regions', 'worlds-region-delete',
    ]);
    if (!serverScoped.has(action)) return undefined;
    if (!selected) throw Error('Select a server folder first');

    if (action === 'content-context') return detectServerContext(selected);
    if (action === 'content-plan') {
      const apiKey = await getCurseForgeKey(data);
      return resolveContentPlan({ serverDir: selected, requests: data.requests, curseforgeApiKey: apiKey });
    }
    if (action === 'content-execute') {
      const opId = randomUUID();
      const controller = new AbortController();
      const op = { controller, status: 'running', progress: { phase: 'starting', current: 0, total: data.plan?.actions?.length || 0 }, error: null, result: null };
      activeOps.set(opId, op);
      executeContentPlan({
        serverDir: selected,
        plan: data.plan,
        createBackup: Boolean(data.createBackup),
        backupDestination: data.backupDestination || null,
        signal: controller.signal,
        onProgress: (p) => { op.progress = p; },
      })
        .then((res) => { op.status = 'completed'; op.result = res; })
        .catch((err) => { op.status = controller.signal.aborted ? 'cancelled' : 'failed'; op.error = err.message; });
      return { opId };
    }
    if (action === 'content-installed') return listInstalledContent(selected);
    if (action === 'content-toggle') return toggleContentEnabled(selected, data.contentType, data.filename, data.enabled);
    if (action === 'content-remove') return removeContent(selected, data.contentType, data.filename, { confirmed: data.confirmed === true });
    if (action === 'content-pin') return pinContent(selected, data.filename, data.pinned);
    if (action === 'content-identify') return identifyManualContentByHash(selected, data.contentType, data.filename);
    if (action === 'content-updates') {
      const apiKey = await getCurseForgeKey(data);
      return checkContentUpdates(selected, { curseforgeApiKey: apiKey });
    }

    if (action === 'java-get-server') return { javaPath: await getServerJavaPreference(selected) };
    if (action === 'java-set-server') return setServerJavaPreference(selected, data.javaPath ?? null);
    if (action === 'server-migrate') return migrateServerVersion(selected, data);
    if (action === 'docker-compose-write') return writeDockerCompose(selected, data);

    if (action === 'files-list') return listDirectory(selected, data.path || '');
    if (action === 'files-read') return readFileText(selected, data.path);
    if (action === 'files-write') return writeFileText(selected, data.path, data.content);
    if (action === 'files-create') return createEntry(selected, data.path, data.kind || 'file');
    if (action === 'files-rename') return renameEntry(selected, data.from, data.to);
    if (action === 'files-delete') return deleteEntry(selected, data.path, { confirmed: data.confirmed === true });

    if (action === 'players-list') return listPlayers(selected);
    if (action === 'players-profile') return inspectPlayerProfile(selected, data.uuid);
    if (action === 'players-mutate') return mutatePlayerList(selected, data.listType, data.op, data);

    if (action === 'proxy-inspect') return inspectProxyConfig(selected);
    if (action === 'proxy-upsert') return upsertProxyBackend(selected, data);

    if (action === 'worlds-list') return listWorlds(selected);
    if (action === 'worlds-regions') return inspectWorldRegions(selected, data.worldFolder, data.dimension || 'overworld');
    if (action === 'worlds-region-delete') {
      return deleteWorldRegion(selected, data.worldFolder, data.dimension || 'overworld', data.regionFile, {
        confirmed: data.confirmed === true,
        serverRunning: running,
      });
    }

    return undefined;
  };
}
