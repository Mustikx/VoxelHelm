// VoxelHelm 2.0 Experience UI Views (strictly zero innerHTML / unsafe DOM sinks)

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null) continue;
    if (k === 'className') node.className = v;
    else if (k === 'text') node.textContent = String(v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else node.setAttribute(k, String(v));
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === undefined || child === null) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

export function initV2Views({ api, run, notify, confirmAction }) {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return;

  // 1. Unified Content Store (mounted inside existing mods page)
  const modsPage = typeof document.querySelector === 'function' ? document.querySelector('[data-view="mods"]') : null;
  if (modsPage && !document.getElementById('v2ContentCenter')) {
    const ccRoot = el('div', { id: 'v2ContentCenter', className: 'section-block' });
    const title = el('h2', { text: 'Unified Content Store (Modrinth & CurseForge)' });
    const ctxBanner = el('div', { className: 'muted', text: 'Select a server folder to auto-detect loader and Minecraft version.' });

    const providerSelect = el('select', { 'aria-label': 'Provider' }, [
      el('option', { value: 'all', text: 'All Providers' }),
      el('option', { value: 'modrinth', text: 'Modrinth' }),
      el('option', { value: 'curseforge', text: 'CurseForge' }),
    ]);
    const typeSelect = el('select', { 'aria-label': 'Content Type' }, [
      el('option', { value: 'mod', text: 'Mods' }),
      el('option', { value: 'plugin', text: 'Plugins' }),
      el('option', { value: 'datapack', text: 'Datapacks' }),
      el('option', { value: 'modpack', text: 'Modpacks' }),
      el('option', { value: 'resourcepack', text: 'Resource Packs' }),
      el('option', { value: 'world', text: 'Worlds' }),
    ]);
    const sortSelect = el('select', { 'aria-label': 'Sort' }, [
      el('option', { value: 'relevance', text: 'Relevance' }),
      el('option', { value: 'downloads', text: 'Downloads' }),
      el('option', { value: 'updated', text: 'Recently Updated' }),
      el('option', { value: 'newest', text: 'Newest' }),
    ]);
    const queryInput = el('input', { type: 'text', placeholder: 'Search mods, plugins, datapacks...' });
    const searchBtn = el('button', { type: 'button', className: 'primary', text: 'Search' });
    const installedBtn = el('button', { type: 'button', text: 'Refresh Installed' });
    const updatesBtn = el('button', { type: 'button', text: 'Check Updates' });

    const controls = el('div', { className: 'path-group' }, [
      providerSelect,
      typeSelect,
      sortSelect,
      queryInput,
      searchBtn,
      installedBtn,
      updatesBtn,
    ]);

    const resultsBox = el('div', { id: 'v2ContentResults', className: 'v2-list' });
    const installedBox = el('div', { id: 'v2ContentInstalled', className: 'v2-list' });

    async function doSearch() {
      await run(async () => {
        const ctx = await api('content-context').catch(() => null);
        if (ctx) {
          ctxBanner.textContent = `Detected: ${ctx.serverType || 'Unknown'} | Loader: ${ctx.loader || 'any'} | MC: ${ctx.minecraftVersion || 'any'} | World: ${ctx.levelName}`;
        }
        const res = await api('content-search', {
          query: queryInput.value,
          provider: providerSelect.value,
          contentType: typeSelect.value,
          sort: sortSelect.value,
          loader: ctx?.loader || '',
          minecraftVersion: ctx?.minecraftVersion || '',
        });
        const nodes = [];
        if (res.providers?.curseforge?.apiKeyRequired && providerSelect.value !== 'modrinth') {
          nodes.push(el('div', { className: 'muted', text: res.providers.curseforge.error }));
        }
        for (const item of res.combined || []) {
          const installBtn = el('button', {
            type: 'button',
            className: 'primary',
            text: 'Preview & Install',
            onClick: () =>
              run(async () => {
                const plan = await api('content-plan', {
                  requests: [{ provider: item.provider, projectId: item.id, contentType: typeSelect.value }],
                });
                if (plan.manualDownloads?.length) {
                  notify(plan.manualDownloads[0].reason + ' ' + plan.manualDownloads[0].url);
                  return;
                }
                const summary = plan.actions.map((a) => `${a.action}: ${a.title} (${a.versionNumber})`).join('\n');
                const ok = await confirmAction('Confirm Content Installation', summary || 'No changes required');
                if (!ok) return;
                const { opId } = await api('content-execute', { plan });
                notify(`Started content installation (${opId})`);
                await refreshInstalled();
              }),
          });
          const row = el('div', { className: 'settings-row' }, [
            el('div', {}, [
              el('strong', { text: `${item.title} [${item.provider}]` }),
              el('p', { className: 'muted', text: `${item.description} (${item.downloads.toLocaleString()} downloads)` }),
            ]),
            installBtn,
          ]);
          nodes.push(row);
        }
        if (nodes.length === 0) nodes.push(el('p', { className: 'muted', text: 'No matching content found.' }));
        resultsBox.replaceChildren(...nodes);
      }, searchBtn);
    }

    async function refreshInstalled() {
      await run(async () => {
        const data = await api('content-installed');
        const nodes = (data.items || []).map((item) => {
          const toggleBtn = el('button', {
            type: 'button',
            text: item.enabled ? 'Disable' : 'Enable',
            onClick: () =>
              run(async () => {
                await api('content-toggle', { contentType: item.contentType, filename: item.filename, enabled: !item.enabled });
                await refreshInstalled();
              }),
          });
          const pinBtn = el('button', {
            type: 'button',
            text: item.pinned ? 'Unpin' : 'Pin',
            onClick: () =>
              run(async () => {
                await api('content-pin', { filename: item.filename, pinned: !item.pinned });
                await refreshInstalled();
              }),
          });
          const removeBtn = el('button', {
            type: 'button',
            text: 'Remove',
            onClick: () =>
              run(async () => {
                const ok = await confirmAction('Remove Content', `Delete ${item.filename}?`);
                if (!ok) return;
                await api('content-remove', { contentType: item.contentType, filename: item.filename, confirmed: true });
                await refreshInstalled();
              }),
          });
          return el('div', { className: 'settings-row' }, [
            el('div', {}, [
              el('strong', { text: `${item.title} (${item.contentType})` }),
              el('p', { className: 'muted', text: `${item.filename} · ${item.manual ? 'Manual' : item.provider} · ${item.enabled ? 'Enabled' : 'Disabled'}${item.pinned ? ' · Pinned' : ''}` }),
            ]),
            el('div', { className: 'path-group' }, [toggleBtn, pinBtn, removeBtn]),
          ]);
        });
        installedBox.replaceChildren(
          el('h3', { text: 'Installed Content' }),
          ...(nodes.length ? nodes : [el('p', { className: 'muted', text: 'No installed content detected.' })])
        );
      }, installedBtn);
    }

    searchBtn.addEventListener('click', doSearch);
    installedBtn.addEventListener('click', refreshInstalled);
    updatesBtn.addEventListener('click', () =>
      run(async () => {
        const res = await api('content-updates');
        notify(`Found ${res.updates?.length || 0} available update(s).`);
      }, updatesBtn)
    );

    ccRoot.append(title, ctxBanner, controls, resultsBox, installedBox);
    modsPage.appendChild(ccRoot);
  }

  // 2. Servers (One-click creation, templates, Java auto-install)
  const serversMount = document.getElementById('v2ServersMount');
  if (serversMount) {
    const dirInput = el('input', { type: 'text', placeholder: 'Target server folder (absolute path)' });
    const distSelect = el('select', { 'aria-label': 'Distribution' }, [
      el('option', { value: 'paper', text: 'Paper' }),
      el('option', { value: 'vanilla', text: 'Vanilla' }),
      el('option', { value: 'purpur', text: 'Purpur' }),
      el('option', { value: 'fabric', text: 'Fabric' }),
      el('option', { value: 'folia', text: 'Folia' }),
      el('option', { value: 'velocity', text: 'Velocity' }),
      el('option', { value: 'bungeecord', text: 'BungeeCord' }),
    ]);
    const mcInput = el('input', { type: 'text', placeholder: 'Minecraft version (e.g. 1.21.4)' });
    const eulaCheck = el('input', { type: 'checkbox', id: 'v2CreateEula' });
    const eulaLabel = el('label', { for: 'v2CreateEula', text: 'I explicitly accept the Minecraft EULA (never auto-accepted)' });
    const createBtn = el('button', {
      type: 'button',
      className: 'primary',
      text: 'Create Server',
      onClick: () =>
        run(async () => {
          const res = await api('server-create', {
            targetDir: dirInput.value,
            distribution: distSelect.value,
            minecraftVersion: mcInput.value,
            eulaAccepted: eulaCheck.checked,
          });
          notify(`Created ${res.distribution} ${res.minecraftVersion} in ${res.targetDir}`);
        }),
    });
    const javaBtn = el('button', {
      type: 'button',
      text: 'Scan Java Runtimes',
      onClick: () =>
        run(async () => {
          const res = await api('java-discover', { minecraftVersion: mcInput.value });
          const list = (res.installations || []).map((j) => `${j.version} (${j.path})`).join('\n');
          notify(`Recommended Java: ${res.recommended}\n${list || 'No Java found'}`);
        }),
    });
    const javaInstallBtn = el('button', {
      type: 'button',
      text: 'Auto-Install Temurin Java 21',
      onClick: () =>
        run(async () => {
          const res = await api('java-install', { major: 21 });
          notify(`Installed Java ${res.version} at ${res.path}`);
        }),
    });
    serversMount.replaceChildren(
      el('div', { className: 'section-block' }, [
        el('h2', { text: 'One-Click Server Creation & Java Manager' }),
        el('div', { className: 'path-group' }, [dirInput, distSelect, mcInput, createBtn]),
        el('div', { className: 'settings-row' }, [el('div', {}, [eulaCheck, eulaLabel])]),
        el('div', { className: 'path-group' }, [javaBtn, javaInstallBtn]),
      ])
    );
  }

  // 3. Files Manager & Editor
  const filesMount = document.getElementById('v2FilesMount');
  if (filesMount) {
    let currentRel = '';
    const pathLabel = el('strong', { text: '/' });
    const listBox = el('div', { className: 'v2-list' });
    const editorArea = el('textarea', { rows: '14', style: 'width:100%;font-family:monospace;', placeholder: 'Select an editable file...' });
    let editingPath = null;

    async function loadDir(rel = '') {
      await run(async () => {
        const res = await api('files-list', { path: rel });
        currentRel = res.path || '';
        pathLabel.textContent = '/' + currentRel;
        const rows = [];
        if (currentRel) {
          const parent = currentRel.split('/').slice(0, -1).join('/');
          rows.push(el('button', { type: 'button', text: '.. (Up)', onClick: () => loadDir(parent) }));
        }
        for (const item of res.items || []) {
          const btn = el('button', {
            type: 'button',
            text: item.type === 'dir' ? `[DIR] ${item.name}` : `${item.name} (${item.size} B)`,
            onClick: () => {
              if (item.type === 'dir') loadDir(item.path);
              else if (item.editable) {
                run(async () => {
                  const file = await api('files-read', { path: item.path });
                  editingPath = file.path;
                  editorArea.value = file.content;
                });
              }
            },
          });
          rows.push(el('div', { className: 'settings-row' }, [btn]));
        }
        listBox.replaceChildren(...rows);
      });
    }

    const refreshBtn = el('button', { type: 'button', text: 'Open Server Root', onClick: () => loadDir('') });
    const saveBtn = el('button', {
      type: 'button',
      className: 'primary',
      text: 'Save File',
      onClick: () =>
        run(async () => {
          if (!editingPath) return;
          await api('files-write', { path: editingPath, content: editorArea.value });
          notify(`Saved ${editingPath}`);
        }),
    });
    filesMount.replaceChildren(
      el('div', { className: 'section-block' }, [
        el('div', { className: 'path-group' }, [refreshBtn, pathLabel, saveBtn]),
        listBox,
        editorArea,
      ])
    );
  }

  // 4. Players
  const playersMount = document.getElementById('v2PlayersMount');
  if (playersMount) {
    const outBox = el('div', { className: 'v2-list' });
    const refreshBtn = el('button', {
      type: 'button',
      className: 'primary',
      text: 'Load Players',
      onClick: () =>
        run(async () => {
          const res = await api('players-list');
          const rows = (res.players || []).map((p) =>
            el('div', { className: 'settings-row' }, [
              el('div', {}, [
                el('strong', { text: p.name }),
                el('p', { className: 'muted', text: `${p.uuid || ''} · OP:${p.op} · WL:${p.whitelisted} · Banned:${p.banned}` }),
              ]),
              el('button', {
                type: 'button',
                text: 'Inspect NBT & Stats',
                onClick: () =>
                  run(async () => {
                    if (!p.uuid) return;
                    const prof = await api('players-profile', { uuid: p.uuid });
                    notify(`XP Lvl: ${prof.nbtProfile?.xpLevel ?? 'N/A'} | Deaths: ${prof.stats?.deaths ?? 0} | Inventory items: ${prof.nbtProfile?.inventory?.length ?? 0}`);
                  }),
              }),
            ])
          );
          outBox.replaceChildren(...(rows.length ? rows : [el('p', { className: 'muted', text: 'No players found.' })]));
        }),
    });
    playersMount.replaceChildren(el('div', { className: 'section-block' }, [refreshBtn, outBox]));
  }

  // 5. Worlds
  const worldsMount = document.getElementById('v2WorldsMount');
  if (worldsMount) {
    const outBox = el('div', { className: 'v2-list' });
    const loadBtn = el('button', {
      type: 'button',
      className: 'primary',
      text: 'Inspect Worlds',
      onClick: () =>
        run(async () => {
          const worlds = await api('worlds-list');
          const rows = (worlds || []).map((w) =>
            el('div', { className: 'settings-row' }, [
              el('div', {}, [
                el('strong', { text: `${w.meta?.levelName || w.folder} (${w.folder})` }),
                el('p', { className: 'muted', text: `Seed: ${w.meta?.seed ?? 'unknown'} · Size: ${(w.sizeBytes / 1024 / 1024).toFixed(2)} MiB` }),
              ]),
              el('button', {
                type: 'button',
                text: 'Inspect Regions',
                onClick: () =>
                  run(async () => {
                    const reg = await api('worlds-regions', { worldFolder: w.folder, dimension: 'overworld' });
                    notify(`${w.folder}: ${reg.regions.length} region files, ${reg.totalChunks} populated chunks`);
                  }),
              }),
            ])
          );
          outBox.replaceChildren(...(rows.length ? rows : [el('p', { className: 'muted', text: 'No worlds found.' })]));
        }),
    });
    worldsMount.replaceChildren(el('div', { className: 'section-block' }, [loadBtn, outBox]));
  }

  // 6. Network (Velocity/BungeeCord, Sleep/Wake, Playit, SSH)
  const netMount = document.getElementById('v2NetworkMount');
  if (netMount) {
    const sleepPort = el('input', { type: 'number', value: '25565', placeholder: 'Port' });
    const sleepStartBtn = el('button', {
      type: 'button',
      className: 'primary',
      text: 'Start Sleep-Wake Proxy',
      onClick: () => run(() => api('sleep-start', { port: Number(sleepPort.value) || 25565 })),
    });
    const sleepStopBtn = el('button', {
      type: 'button',
      text: 'Stop Sleep-Wake Proxy',
      onClick: () => run(() => api('sleep-stop')),
    });
    const proxyBtn = el('button', {
      type: 'button',
      text: 'Inspect Velocity/BungeeCord',
      onClick: () =>
        run(async () => {
          const p = await api('proxy-inspect');
          notify(p.proxyType ? `${p.proxyType}: ${p.servers.length} backend servers` : 'No proxy config found in selected folder');
        }),
    });
    netMount.replaceChildren(
      el('div', { className: 'section-block' }, [
        el('h2', { text: 'Proxy, Sleep-Wake & Tunnel Controls' }),
        el('div', { className: 'path-group' }, [sleepPort, sleepStartBtn, sleepStopBtn, proxyBtn]),
      ])
    );
  }

  // 7. Discord
  const discordMount = document.getElementById('v2DiscordMount');
  if (discordMount) {
    const webhookInput = el('input', { type: 'password', placeholder: 'Discord Webhook URL (opt-in)' });
    const enableCheck = el('input', { type: 'checkbox', id: 'v2DiscordEnable' });
    const saveBtn = el('button', {
      type: 'button',
      className: 'primary',
      text: 'Save Discord Config',
      onClick: () =>
        run(async () => {
          await api('discord-save', { enabled: enableCheck.checked, webhookUrl: webhookInput.value });
          notify('Discord settings saved (credentials encrypted/redacted).');
        }),
    });
    const testBtn = el('button', {
      type: 'button',
      text: 'Send Test Notification',
      onClick: () => run(() => api('discord-test', { message: 'VoxelHelm 2.0 test notification' })),
    });
    discordMount.replaceChildren(
      el('div', { className: 'section-block' }, [
        el('h2', { text: 'Discord Notifications & Chat Bridge (Opt-In)' }),
        el('div', { className: 'path-group' }, [enableCheck, webhookInput, saveBtn, testBtn]),
      ])
    );
  }

  // 8. Automation
  const autoMount = document.getElementById('v2AutomationMount');
  if (autoMount) {
    const nameInput = el('input', { type: 'text', placeholder: 'Script name' });
    const cmdsInput = el('textarea', { rows: '5', style: 'width:100%;font-family:monospace;', placeholder: 'One server command per line (e.g. save-all)' });
    const listBox = el('div', { className: 'v2-list' });
    async function refreshScripts() {
      const scripts = await api('scripts-list');
      listBox.replaceChildren(
        ...scripts.map((s) =>
          el('div', { className: 'settings-row' }, [
            el('strong', { text: `${s.name} (${s.commands.length} cmds)` }),
            el('button', { type: 'button', text: 'Run', onClick: () => run(() => api('scripts-run', { id: s.id })) }),
          ])
        )
      );
    }
    const saveBtn = el('button', {
      type: 'button',
      className: 'primary',
      text: 'Save Script',
      onClick: () =>
        run(async () => {
          await api('scripts-save', { name: nameInput.value, body: cmdsInput.value });
          await refreshScripts();
        }),
    });
    autoMount.replaceChildren(el('div', { className: 'section-block' }, [nameInput, cmdsInput, saveBtn, listBox]));
  }

  // 9. Security, Sandbox, Docker, DevTools
  const secMount = document.getElementById('v2SecurityMount');
  if (secMount) {
    const cfKeyInput = el('input', { type: 'password', placeholder: 'Optional CurseForge API Key' });
    const saveKeyBtn = el('button', {
      type: 'button',
      className: 'primary',
      text: 'Save Local API Keys',
      onClick: () =>
        run(async () => {
          await api('exp-settings-save', { curseforgeApiKey: cfKeyInput.value });
          cfKeyInput.value = '';
          notify('CurseForge API key saved locally (never embedded in source).');
        }),
    });
    secMount.replaceChildren(
      el('div', { className: 'section-block' }, [
        el('h2', { text: 'API Keys & Local Security' }),
        el('div', { className: 'path-group' }, [cfKeyInput, saveKeyBtn]),
      ])
    );
  }

  const sandboxMount = document.getElementById('v2SandboxMount');
  if (sandboxMount) {
    const packInput = el('input', { type: 'text', placeholder: 'Absolute path to .mrpack or CurseForge zip' });
    const inspectBtn = el('button', {
      type: 'button',
      className: 'primary',
      text: 'Inspect Modpack',
      onClick: () =>
        run(async () => {
          const res = await api('modpack-inspect', { archivePath: packInput.value });
          notify(`${res.name} (${res.format}) — ${res.fileCount} files`);
        }),
    });
    sandboxMount.replaceChildren(el('div', { className: 'section-block' }, [packInput, inspectBtn]));
  }

  const dockerMount = document.getElementById('v2DockerMount');
  if (dockerMount) {
    dockerMount.replaceChildren(
      el('div', { className: 'section-block' }, [
        el('h2', { text: 'Docker Containerization' }),
        el('p', { className: 'muted', text: 'Generate a local-first docker-compose.yml for isolated Minecraft server execution.' }),
      ])
    );
  }

  const devMount = document.getElementById('v2DevToolsMount');
  if (devMount) {
    devMount.replaceChildren(
      el('div', { className: 'section-block' }, [
        el('h2', { text: 'Developer Tools & Integration Contract' }),
        el('p', { className: 'muted', text: 'Experience API contract documented at docs/integration/experience-api.md.' }),
      ])
    );
  }
}
