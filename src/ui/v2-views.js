// VoxelHelm 2.0 Experience UI Views (strictly zero unsafe DOM sinks)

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

export function initV2Views({ api, run, notify, confirmAction, t = (k) => k }) {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return;

  // 1. Unified Content Store (mounted inside existing mods page)
  const modsPage = typeof document.querySelector === 'function' ? document.querySelector('[data-view="mods"]') : null;
  if (modsPage && !document.getElementById('v2ContentCenter')) {
    const ccRoot = el('div', { id: 'v2ContentCenter', className: 'section-block' });
    const title = el('h2', { 'data-i': 'v2ContentTitle', text: t('v2ContentTitle') });
    const ctxBanner = el('div', { className: 'muted', 'data-i': 'v2SelectServerPrompt', text: t('v2SelectServerPrompt') });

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
    const queryInput = el('input', { type: 'text', 'data-placeholder': 'v2SearchPlaceholder', placeholder: t('v2SearchPlaceholder') });
    const searchBtn = el('button', { type: 'button', className: 'primary', 'data-i': 'v2SearchBtn', text: t('v2SearchBtn') });
    const batchInstallBtn = el('button', { type: 'button', 'data-i': 'v2BatchInstallBtn', text: t('v2BatchInstallBtn') });
    const installedBtn = el('button', { type: 'button', 'data-i': 'v2RefreshInstalledBtn', text: t('v2RefreshInstalledBtn') });
    const updatesBtn = el('button', { type: 'button', 'data-i': 'v2CheckUpdatesBtn', text: t('v2CheckUpdatesBtn') });
    const preBackupCheck = el('input', { type: 'checkbox', id: 'v2PreInstallBackup' });
    const preBackupLabel = el('label', { for: 'v2PreInstallBackup', 'data-i': 'v2PreBackupLabel', text: t('v2PreBackupLabel') });

    const controls = el('div', { className: 'path-group' }, [
      providerSelect,
      typeSelect,
      sortSelect,
      queryInput,
      searchBtn,
      batchInstallBtn,
      installedBtn,
      updatesBtn,
    ]);

    const opBar = el('div', { className: 'path-group', hidden: '' });
    const opStatusText = el('span', { className: 'muted', text: '' });
    const opCancelBtn = el('button', { type: 'button', 'data-i': 'v2CancelInstallBtn', text: t('v2CancelInstallBtn') });
    let currentOpId = null;

    opCancelBtn.addEventListener('click', () =>
      run(async () => {
        if (!currentOpId) return;
        await api('content-op-cancel', { opId: currentOpId });
        opStatusText.textContent = 'Cancellation requested...';
      })
    );
    opBar.append(opStatusText, opCancelBtn);

    const detailBox = el('div', { id: 'v2ContentDetail', className: 'section-block', hidden: '' });
    const resultsBox = el('div', { id: 'v2ContentResults', className: 'v2-list' });
    const installedBox = el('div', { id: 'v2ContentInstalled', className: 'v2-list' });
    const selectedBatch = new Map();

    async function trackOperation(opId) {
      currentOpId = opId;
      opBar.hidden = false;
      for (let i = 0; i < 120; i++) {
        const st = await api('content-op-status', { opId });
        opStatusText.textContent = st.progress?.message || st.status;
        if (st.status !== 'running') {
          currentOpId = null;
          if (st.status === 'completed') {
            notify(`Installed ${st.result?.installed?.length || 0} item(s).`);
            await refreshInstalled();
          } else if (st.error) {
            notify(st.error);
          }
          break;
        }
        await new Promise((r) => setTimeout(r, 350));
      }
    }

    async function executeRequests(requests) {
      const plan = await api('content-plan', { requests });
      if (plan.manualDownloads?.length) {
        notify(plan.manualDownloads.map((m) => `${m.title}: ${m.reason} (${m.url})`).join('\n'));
      }
      if (plan.conflicts?.length) {
        notify('Blocked due to conflicts:\n' + plan.conflicts.map((c) => c.message).join('\n'));
        return;
      }
      if (!plan.actions?.length) return;
      const summary = [
        ...(plan.compatibilityStatus === 'uncertain' ? ['WARNING: Compatibility uncertain (loader/version not fully verified).'] : []),
        ...plan.actions.map((a) => `${a.action}: ${a.title} (${a.versionNumber})${a.isDependency ? ' [dep]' : ''}`),
      ].join('\n');
      const ok = await confirmAction('Confirm Content Installation', summary);
      if (!ok) return;
      const { opId } = await api('content-execute', {
        planId: plan.planId,
        createBackup: preBackupCheck.checked,
      });
      await trackOperation(opId);
    }

    async function showProjectDetails(item) {
      await run(async () => {
        const ctx = await api('content-context').catch(() => null);
        const { details, versions } = await api('content-details', {
          provider: item.provider,
          projectId: item.id,
          loader: ctx?.loader || '',
          minecraftVersion: ctx?.minecraftVersion || '',
        });
        const verSelect = el('select', { 'aria-label': 'Select Version' },
          (versions || []).slice(0, 20).map((v) =>
            el('option', { value: v.versionId, text: `${v.versionNumber} (${v.versionType})` })
          )
        );
        const changelogOut = el('pre', { className: 'confirm-detail', text: '' });
        const changelogBtn = el('button', {
          type: 'button',
          'data-i': 'v2LoadChangelogBtn',
          text: t('v2LoadChangelogBtn'),
          onClick: () =>
            run(async () => {
              const res = await api('content-changelog', {
                provider: item.provider,
                projectId: item.id,
                versionId: verSelect.value,
              });
              changelogOut.textContent = res.changelog || 'No changelog provided.';
            }),
        });
        const installSelectedVerBtn = el('button', {
          type: 'button',
          className: 'primary',
          'data-i': 'v2InstallSelectedVerBtn',
          text: t('v2InstallSelectedVerBtn'),
          onClick: () =>
            run(() =>
              executeRequests([
                { provider: item.provider, projectId: item.id, contentType: typeSelect.value, versionId: verSelect.value },
              ])
            ),
        });
        const shots = (details.screenshots || [])
          .filter((s) => s?.url && /^https?:\/\//i.test(s.url))
          .slice(0, 4)
          .map((s) => el('a', { href: s.url, target: '_blank', rel: 'noreferrer', text: s.title || 'Screenshot' }));
        detailBox.hidden = false;
        detailBox.replaceChildren(
          el('h3', { text: `${details.title} (${details.provider})` }),
          el('p', { text: details.description }),
          el('div', { className: 'path-group' }, [verSelect, changelogBtn, installSelectedVerBtn]),
          el('div', { className: 'path-group' }, shots),
          changelogOut
        );
      });
    }

    async function doSearch() {
      await run(async () => {
        selectedBatch.clear();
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
          const check = el('input', { type: 'checkbox', 'aria-label': `Select ${item.title}` });
          check.addEventListener('change', () => {
            const key = `${item.provider}:${item.id}`;
            if (check.checked) selectedBatch.set(key, { provider: item.provider, projectId: item.id, contentType: typeSelect.value });
            else selectedBatch.delete(key);
          });
          const iconNode = item.iconUrl && item.iconUrl.startsWith('https://')
            ? el('img', { src: item.iconUrl, alt: '', width: '32', height: '32' })
            : null;
          const detailsBtn = el('button', {
            type: 'button',
            'data-i': 'v2DetailsBtn',
            text: t('v2DetailsBtn'),
            onClick: () => showProjectDetails(item),
          });
          const installBtn = el('button', {
            type: 'button',
            className: 'primary',
            'data-i': 'v2PreviewInstallBtn',
            text: t('v2PreviewInstallBtn'),
            onClick: () => run(() => executeRequests([{ provider: item.provider, projectId: item.id, contentType: typeSelect.value }])),
          });
          nodes.push(
            el('div', { className: 'settings-row' }, [
              el('div', { className: 'path-group' }, [
                check,
                iconNode,
                el('div', {}, [
                  el('strong', { text: `${item.title} [${item.provider}]` }),
                  el('p', { className: 'muted', text: `${item.description} (${item.downloads.toLocaleString()} downloads)` }),
                ]),
              ]),
              el('div', { className: 'path-group' }, [detailsBtn, installBtn]),
            ])
          );
        }
        if (nodes.length === 0) nodes.push(el('p', { className: 'muted', 'data-i': 'v2NoContentFound', text: t('v2NoContentFound') }));
        resultsBox.replaceChildren(...nodes);
      }, searchBtn);
    }

    async function refreshInstalled() {
      await run(async () => {
        const data = await api('content-installed');
        const nodes = (data.items || []).map((item) => {
          const btns = [
            el('button', {
              type: 'button',
              'data-i': item.enabled ? 'v2DisableBtn' : 'v2EnableBtn',
              text: t(item.enabled ? 'v2DisableBtn' : 'v2EnableBtn'),
              onClick: () =>
                run(async () => {
                  await api('content-toggle', { contentType: item.contentType, filename: item.filename, enabled: !item.enabled });
                  await refreshInstalled();
                }),
            }),
          ];
          if (!item.manual) {
            btns.push(
              el('button', {
                type: 'button',
                'data-i': item.pinned ? 'v2UnpinBtn' : 'v2PinBtn',
                text: t(item.pinned ? 'v2UnpinBtn' : 'v2PinBtn'),
                onClick: () =>
                  run(async () => {
                    await api('content-pin', { filename: item.filename, pinned: !item.pinned });
                    await refreshInstalled();
                  }),
              })
            );
          } else {
            btns.push(
              el('button', {
                type: 'button',
                'data-i': 'v2IdentifyHashBtn',
                text: t('v2IdentifyHashBtn'),
                onClick: () =>
                  run(async () => {
                    const idRes = await api('content-identify', { contentType: item.contentType, filename: item.filename });
                    notify(idRes.match ? `Matched Modrinth project ${idRes.match.project} (${idRes.match.version})` : 'No Modrinth hash match found.');
                  }),
              })
            );
          }
          btns.push(
            el('button', {
              type: 'button',
              'data-i': 'v2RemoveBtn',
              text: t('v2RemoveBtn'),
              onClick: () =>
                run(async () => {
                  const ok = await confirmAction('Remove Content', `Delete ${item.filename}?`);
                  if (!ok) return;
                  await api('content-remove', { contentType: item.contentType, filename: item.filename, confirmed: true });
                  await refreshInstalled();
                }),
            })
          );
          return el('div', { className: 'settings-row' }, [
            el('div', {}, [
              el('strong', { text: `${item.title} (${item.contentType})` }),
              el('p', { className: 'muted', text: `${item.filename} · ${item.manual ? 'Manual' : item.provider} · ${item.enabled ? 'Enabled' : 'Disabled'}${item.pinned ? ' · Pinned' : ''}` }),
            ]),
            el('div', { className: 'path-group' }, btns),
          ]);
        });
        installedBox.replaceChildren(
          el('h3', { 'data-i': 'v2InstalledContentHeading', text: t('v2InstalledContentHeading') }),
          ...(nodes.length ? nodes : [el('p', { className: 'muted', 'data-i': 'v2NoInstalledContent', text: t('v2NoInstalledContent') })])
        );
      }, installedBtn);
    }

    searchBtn.addEventListener('click', doSearch);
    batchInstallBtn.addEventListener('click', () =>
      run(async () => {
        if (selectedBatch.size === 0) throw Error('Select at least one item for batch installation');
        await executeRequests([...selectedBatch.values()]);
      }, batchInstallBtn)
    );
    installedBtn.addEventListener('click', refreshInstalled);
    updatesBtn.addEventListener('click', () =>
      run(async () => {
        const res = await api('content-updates');
        notify(`Found ${res.updates?.length || 0} available update(s).`);
      }, updatesBtn)
    );

    const profileNameInput = el('input', { type: 'text', id: 'v2ModProfileName', 'data-placeholder': 'v2ModProfilePh', placeholder: t('v2ModProfilePh') });
    const saveProfileBtn = el('button', {
      type: 'button',
      'data-i': 'v2SaveModProfileBtn',
      text: t('v2SaveModProfileBtn'),
      onClick: () => run(async () => {
        const res = await api('mod-profile-save', { name: profileNameInput.value || 'default' });
        notify(`Saved profile ${res.name} (${res.items?.length || 0} items)`);
      }),
    });
    const applyProfileBtn = el('button', {
      type: 'button',
      'data-i': 'v2ApplyModProfileBtn',
      text: t('v2ApplyModProfileBtn'),
      onClick: () => run(async () => {
        const res = await api('mod-profile-apply', { name: profileNameInput.value || 'default' });
        notify(`Applied profile ${res.profile}: ${res.appliedChanges} change(s)`);
        await refreshInstalled();
      }),
    });
    const exportMrpackBtn = el('button', {
      type: 'button',
      'data-i': 'v2ExportMrpackBtn',
      text: t('v2ExportMrpackBtn'),
      onClick: () => run(async () => {
        const res = await api('modpack-export', { name: profileNameInput.value || 'voxelhelm-pack' });
        notify(`Exported ${res.format}: ${res.path}`);
      }),
    });

    ccRoot.append(
      title,
      ctxBanner,
      controls,
      el('div', { className: 'path-group' }, [preBackupCheck, preBackupLabel]),
      el('div', { className: 'path-group' }, [profileNameInput, saveProfileBtn, applyProfileBtn, exportMrpackBtn]),
      opBar,
      detailBox,
      resultsBox,
      installedBox
    );
    modsPage.appendChild(ccRoot);
  }

  // 2. Servers (One-click creation, templates, import, migration, Java)
  const serversMount = document.getElementById('v2ServersMount');
  if (serversMount) {
    const dirInput = el('input', { type: 'text', 'data-placeholder': 'v2TargetDirPlaceholder', placeholder: t('v2TargetDirPlaceholder') });
    const distSelect = el('select', { 'aria-label': 'Distribution' }, [
      el('option', { value: 'paper', text: 'Paper' }),
      el('option', { value: 'vanilla', text: 'Vanilla' }),
      el('option', { value: 'purpur', text: 'Purpur' }),
      el('option', { value: 'fabric', text: 'Fabric' }),
      el('option', { value: 'quilt', text: 'Quilt' }),
      el('option', { value: 'forge', text: 'Forge' }),
      el('option', { value: 'neoforge', text: 'NeoForge' }),
      el('option', { value: 'folia', text: 'Folia' }),
      el('option', { value: 'velocity', text: 'Velocity' }),
      el('option', { value: 'bungeecord', text: 'BungeeCord' }),
      el('option', { value: 'spigot', text: 'Spigot (Guide)' }),
      el('option', { value: 'bedrock', text: 'Bedrock (Guide)' }),
    ]);
    const mcInput = el('input', { type: 'text', 'data-placeholder': 'v2McVersionPlaceholder', placeholder: t('v2McVersionPlaceholder') });
    const eulaCheck = el('input', { type: 'checkbox', id: 'v2CreateEula' });
    const eulaLabel = el('label', { for: 'v2CreateEula', 'data-i': 'v2EulaAcceptLabel', text: t('v2EulaAcceptLabel') });

    const createBtn = el('button', {
      type: 'button',
      className: 'primary',
      'data-i': 'v2CreateServerBtn',
      text: t('v2CreateServerBtn'),
      onClick: () =>
        run(async () => {
          const res = await api('server-create', {
            targetDir: dirInput.value,
            distribution: distSelect.value,
            minecraftVersion: mcInput.value,
            eulaAccepted: eulaCheck.checked,
          });
          notify(res.manualRequired ? `Manual installer required: ${res.guideUrl}` : `Created ${res.distribution} ${res.minecraftVersion} in ${res.targetDir}`);
        }),
    });

    const importSrcInput = el('input', { type: 'text', 'data-placeholder': 'v2ImportDirPlaceholder', placeholder: t('v2ImportDirPlaceholder') });
    const importBtn = el('button', {
      type: 'button',
      'data-i': 'v2ImportServerBtn',
      text: t('v2ImportServerBtn'),
      onClick: () =>
        run(async () => {
          const res = await api('server-import', {
            sourceDir: importSrcInput.value,
            targetDir: dirInput.value || null,
            copy: Boolean(dirInput.value),
          });
          notify(`Imported ${res.inspection?.type || 'server'} at ${res.serverDir}`);
        }),
    });
    const migrateBtn = el('button', {
      type: 'button',
      'data-i': 'v2MigrateServerBtn',
      text: t('v2MigrateServerBtn'),
      onClick: () =>
        run(async () => {
          const ok = await confirmAction('Migrate Server Version', `Migrate selected server to ${distSelect.value} ${mcInput.value || 'latest'}?`);
          if (!ok) return;
          const res = await api('server-migrate', {
            distribution: distSelect.value,
            targetMinecraftVersion: mcInput.value,
          });
          notify(`Migrated to ${res.server.distribution} ${res.server.minecraftVersion}`);
        }),
    });

    const compatMigrationBtn = el('button', {
      type: 'button',
      id: 'v2CheckMigrationCompatBtn',
      'data-i': 'v2CheckMigrationCompatBtn',
      text: t('v2CheckMigrationCompatBtn'),
      onClick: () =>
        run(async () => {
          const res = await api('server-migration-compatibility', {
            targetLoader: distSelect.value,
            targetMinecraftVersion: mcInput.value,
          });
          migrationOut.textContent = JSON.stringify(res, null, 2);
          notify(res.safeToMigrate
            ? `Compatible: ${res.compatible.length} (${res.unverified.length} unverified)`
            : `Incompatible mods found: ${res.incompatible.length}`);
        }),
    });
    const migrationOut = el('pre', { className: 'confirm-detail', text: '' });

    const regNameInput = el('input', { type: 'text', id: 'v2RegNameInput', 'data-placeholder': 'v2RegNamePh', placeholder: t('v2RegNamePh') });
    const regGroupInput = el('input', { type: 'text', id: 'v2RegGroupInput', 'data-placeholder': 'v2RegGroupPh', placeholder: t('v2RegGroupPh') });
    const regFilterSelect = el('select', { id: 'v2RegGroupFilter', 'aria-label': 'Server Group' });
    const regListBox = el('div', { id: 'v2RegListBox', className: 'v2-list' });
    const renderRegistry = async () => {
      const reg = await api('server-registry-list');
      const prevFilter = regFilterSelect.value || '';
      regFilterSelect.replaceChildren(
        el('option', { value: '', 'data-i': 'v2GroupFilterAll', text: t('v2GroupFilterAll') }),
        ...(reg.groups || []).map((g) => el('option', { value: g, text: g }))
      );
      if ([...regFilterSelect.options].some((o) => o.value === prevFilter)) regFilterSelect.value = prevFilter;
      const activeGroup = regFilterSelect.value;
      const items = (reg.servers || []).filter((s) => !activeGroup || s.group === activeGroup);
      regListBox.replaceChildren(
        ...items.map((s) =>
          el('div', { className: 'settings-row' }, [
            el('div', {}, [
              el('strong', { text: s.name }),
              el('span', { className: 'v2-group-badge', text: s.group || 'default' }),
              el('p', { className: 'muted', text: s.path }),
            ]),
            el('div', { className: 'path-group' }, [
              el('button', {
                type: 'button',
                className: reg.selected === s.path ? 'primary' : '',
                'data-i': 'v2SwitchServerBtn',
                text: t('v2SwitchServerBtn'),
                onClick: () => run(async () => {
                  await api('select', { path: s.path, group: s.group, name: s.name });
                  const folderEl = document.getElementById('folder');
                  if (folderEl) folderEl.value = s.path;
                  notify(`Selected ${s.name}`);
                  await renderRegistry();
                }),
              }),
              el('button', {
                type: 'button',
                'data-i': 'v2RemoveServerBtn',
                text: t('v2RemoveServerBtn'),
                onClick: () => run(async () => {
                  await api('server-registry-remove', { path: s.path });
                  await renderRegistry();
                }),
              }),
            ]),
          ])
        )
      );
    };
    regFilterSelect.addEventListener('change', () => run(renderRegistry));
    const regSaveBtn = el('button', {
      type: 'button',
      id: 'v2RegisterServerBtn',
      'data-i': 'v2RegisterServerBtn',
      text: t('v2RegisterServerBtn'),
      onClick: () =>
        run(async () => {
          const targetPath = dirInput.value.trim() || importSrcInput.value.trim() || document.getElementById('folder')?.value?.trim() || '';
          await api('server-registry-upsert', {
            path: targetPath,
            name: regNameInput.value.trim(),
            group: regGroupInput.value.trim() || 'default',
          });
          await renderRegistry();
        }),
    });
    const regRefreshBtn = el('button', {
      type: 'button',
      'data-i': 'refresh',
      text: t('refresh'),
      onClick: () => run(renderRegistry),
    });

    const tplSelect = el('select', { 'aria-label': 'Server Template' });
    const loadTplBtn = el('button', {
      type: 'button',
      'data-i': 'v2LoadTemplatesBtn',
      text: t('v2LoadTemplatesBtn'),
      onClick: () =>
        run(async () => {
          const list = await api('templates-list');
          tplSelect.replaceChildren(
            ...list.map((t) => el('option', { value: `${t.distribution}|${t.minecraftVersion}`, text: `${t.name} (${t.distribution} ${t.minecraftVersion})` }))
          );
        }),
    });
    const applyTplBtn = el('button', {
      type: 'button',
      'data-i': 'v2ApplyTemplateBtn',
      text: t('v2ApplyTemplateBtn'),
      onClick: () => {
        const [d, v] = String(tplSelect.value || '').split('|');
        if (d) distSelect.value = d;
        if (v) mcInput.value = v;
      },
    });
    const saveTplBtn = el('button', {
      type: 'button',
      'data-i': 'v2SaveTemplateBtn',
      text: t('v2SaveTemplateBtn'),
      onClick: () =>
        run(async () => {
          const saved = await api('templates-save', {
            name: `${distSelect.value}-${mcInput.value || 'custom'}`,
            distribution: distSelect.value,
            minecraftVersion: mcInput.value || '1.21.4',
          });
          notify(`Saved template ${saved.name}`);
        }),
    });

    const javaSelect = el('select', { 'aria-label': 'Java Runtime' });
    const javaBtn = el('button', {
      type: 'button',
      'data-i': 'v2ScanJavaBtn',
      text: t('v2ScanJavaBtn'),
      onClick: () =>
        run(async () => {
          const [res, cur] = await Promise.all([
            api('java-discover', { minecraftVersion: mcInput.value }),
            api('java-get-server').catch(() => null),
          ]);
          javaSelect.replaceChildren(
            ...(res.installations || []).map((j) => el('option', { value: j.path, text: `Java ${j.major} (${j.version}) - ${j.path}` }))
          );
          if (cur?.javaPath && [...javaSelect.options].some((o) => o.value === cur.javaPath)) {
            javaSelect.value = cur.javaPath;
          }
          notify(`Recommended Java: ${res.recommended}. Found ${res.installations?.length || 0} runtime(s).${cur?.javaPath ? ` Current: ${cur.javaPath}` : ''}`);
        }),
    });
    const javaUseBtn = el('button', {
      type: 'button',
      'data-i': 'v2UseJavaBtn',
      text: t('v2UseJavaBtn'),
      onClick: () =>
        run(async () => {
          if (!javaSelect.value) throw Error('Scan and select a Java runtime first');
          await api('java-set-server', { javaPath: javaSelect.value });
          notify(`Configured server Java: ${javaSelect.value}`);
        }),
    });
    const javaInstallBtn = el('button', {
      type: 'button',
      'data-i': 'v2InstallJavaBtn',
      text: t('v2InstallJavaBtn'),
      onClick: () =>
        run(async () => {
          const res = await api('java-install', { major: 21 });
          notify(`Installed Java ${res.version} at ${res.path}`);
        }),
    });

    serversMount.replaceChildren(
      el('div', { className: 'section-block' }, [
        el('h2', { 'data-i': 'v2ServersTitle', text: t('v2ServersTitle') }),
        el('div', { className: 'path-group' }, [dirInput, distSelect, mcInput, createBtn]),
        el('div', { className: 'settings-row' }, [el('div', {}, [eulaCheck, eulaLabel])]),
        el('div', { className: 'path-group' }, [importSrcInput, importBtn, compatMigrationBtn, migrateBtn]),
        migrationOut,
        el('div', { className: 'path-group' }, [tplSelect, loadTplBtn, applyTplBtn, saveTplBtn]),
        el('div', { className: 'path-group' }, [javaSelect, javaBtn, javaUseBtn, javaInstallBtn]),
      ]),
      el('div', { className: 'section-block' }, [
        el('h2', { 'data-i': 'v2RegListTitle', text: t('v2RegListTitle') }),
        el('div', { className: 'path-group' }, [regNameInput, regGroupInput, regSaveBtn, regFilterSelect, regRefreshBtn]),
        regListBox,
      ])
    );
  }

  // 3. Files Manager & Editor
  const filesMount = document.getElementById('v2FilesMount');
  if (filesMount) {
    let currentRel = '';
    const pathLabel = el('strong', { text: '/' });
    const entryNameInput = el('input', { type: 'text', 'data-placeholder': 'v2EntryNamePlaceholder', placeholder: t('v2EntryNamePlaceholder') });
    const listBox = el('div', { className: 'v2-list' });
    const editorArea = el('textarea', { rows: '14', className: 'v2-code-area', 'data-placeholder': 'v2FileEditorPlaceholder', placeholder: t('v2FileEditorPlaceholder') });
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
          const openBtn = el('button', {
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
          const renameBtn = el('button', {
            type: 'button',
            'data-i': 'v2FilesRenameBtn',
            text: t('v2FilesRenameBtn'),
            onClick: () =>
              run(async () => {
                const targetName = entryNameInput.value.trim();
                if (!targetName) throw Error('Enter the new name in the name field first.');
                const to = currentRel ? `${currentRel}/${targetName}` : targetName;
                await api('files-rename', { from: item.path, to });
                await loadDir(currentRel);
              }),
          });
          const delBtn = el('button', {
            type: 'button',
            text: 'Delete',
            onClick: () =>
              run(async () => {
                const ok = await confirmAction('Delete Entry', `Delete ${item.path}?`);
                if (!ok) return;
                await api('files-delete', { path: item.path, confirmed: true });
                await loadDir(currentRel);
              }),
          });
          rows.push(el('div', { className: 'settings-row' }, [openBtn, el('div', { className: 'path-group' }, [renameBtn, delBtn])]));
        }
        listBox.replaceChildren(...rows);
      });
    }

    const refreshBtn = el('button', { type: 'button', 'data-i': 'v2FilesRootBtn', text: t('v2FilesRootBtn'), onClick: () => loadDir('') });
    const newFileBtn = el('button', {
      type: 'button',
      'data-i': 'v2FilesNewFileBtn',
      text: t('v2FilesNewFileBtn'),
      onClick: () =>
        run(async () => {
          const rel = currentRel ? `${currentRel}/${entryNameInput.value}` : entryNameInput.value;
          await api('files-create', { path: rel, kind: 'file' });
          await loadDir(currentRel);
        }),
    });
    const newDirBtn = el('button', {
      type: 'button',
      'data-i': 'v2FilesNewDirBtn',
      text: t('v2FilesNewDirBtn'),
      onClick: () =>
        run(async () => {
          const rel = currentRel ? `${currentRel}/${entryNameInput.value}` : entryNameInput.value;
          await api('files-create', { path: rel, kind: 'dir' });
          await loadDir(currentRel);
        }),
    });
    const saveBtn = el('button', {
      type: 'button',
      className: 'primary',
      'data-i': 'v2FilesSaveBtn',
      text: t('v2FilesSaveBtn'),
      onClick: () =>
        run(async () => {
          if (!editingPath) return;
          await api('files-write', { path: editingPath, content: editorArea.value });
          notify(`Saved ${editingPath}`);
        }),
    });
    filesMount.replaceChildren(
      el('div', { className: 'section-block' }, [
        el('div', { className: 'path-group' }, [refreshBtn, pathLabel, entryNameInput, newFileBtn, newDirBtn, saveBtn]),
        listBox,
        editorArea,
      ])
    );
  }

  // 4. Players
  const playersMount = document.getElementById('v2PlayersMount');
  if (playersMount) {
    const outBox = el('div', { className: 'v2-list' });
    const nameInput = el('input', { type: 'text', 'data-placeholder': 'v2PlayerNamePlaceholder', placeholder: t('v2PlayerNamePlaceholder') });
    async function loadPlayersList() {
      await run(async () => {
        const res = await api('players-list');
        const rows = (res.players || []).map((p) =>
          el('div', { className: 'settings-row' }, [
            el('div', {}, [
              el('strong', { text: p.name }),
              el('p', { className: 'muted', text: `${p.uuid || ''} · OP:${p.op} · WL:${p.whitelisted} · Banned:${p.banned}` }),
            ]),
            el('div', { className: 'path-group' }, [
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
              el('button', {
                type: 'button',
                text: p.whitelisted ? 'Unwhitelist' : 'Whitelist',
                onClick: () => run(async () => {
                  await api('players-mutate', { listType: 'whitelist', op: p.whitelisted ? 'remove' : 'add', name: p.name, uuid: p.uuid });
                  await loadPlayersList();
                }),
              }),
              el('button', {
                type: 'button',
                text: p.op ? 'Deop' : 'Op',
                onClick: () => run(async () => {
                  await api('players-mutate', { listType: 'ops', op: p.op ? 'remove' : 'add', name: p.name, uuid: p.uuid });
                  await loadPlayersList();
                }),
              }),
              ...(p.banned
                ? [
                    el('button', {
                      type: 'button',
                      'data-i': 'v2UnbanPlayerBtn',
                      text: t('v2UnbanPlayerBtn'),
                      onClick: () => run(async () => {
                        await api('players-mutate', { listType: 'banned', op: 'remove', name: p.name, uuid: p.uuid });
                        await loadPlayersList();
                      }),
                    }),
                  ]
                : []),
            ]),
          ])
        );
        outBox.replaceChildren(...(rows.length ? rows : [el('p', { className: 'muted', text: 'No players found.' })]));
      });
    }
    const refreshBtn = el('button', { type: 'button', className: 'primary', 'data-i': 'v2PlayersLoadBtn', text: t('v2PlayersLoadBtn'), onClick: loadPlayersList });
    const wlAddBtn = el('button', {
      type: 'button',
      'data-i': 'v2AddWhitelistBtn',
      text: t('v2AddWhitelistBtn'),
      onClick: () => run(async () => {
        await api('players-mutate', { listType: 'whitelist', op: 'add', name: nameInput.value });
        await loadPlayersList();
      }),
    });
    const banAddBtn = el('button', {
      type: 'button',
      'data-i': 'v2BanPlayerBtn',
      text: t('v2BanPlayerBtn'),
      onClick: () => run(async () => {
        const ok = await confirmAction('Ban Player', `Ban ${nameInput.value}?`);
        if (!ok) return;
        await api('players-mutate', { listType: 'banned', op: 'add', name: nameInput.value });
        await loadPlayersList();
      }),
    });
    playersMount.replaceChildren(el('div', { className: 'section-block' }, [el('div', { className: 'path-group' }, [refreshBtn, nameInput, wlAddBtn, banAddBtn]), outBox]));
  }

  // 5. Worlds
  const worldsMount = document.getElementById('v2WorldsMount');
  if (worldsMount) {
    const outBox = el('div', { className: 'v2-list' });
    const regionsBox = el('div', { className: 'v2-list' });
    const loadBtn = el('button', {
      type: 'button',
      className: 'primary',
      'data-i': 'v2WorldsInspectBtn',
      text: t('v2WorldsInspectBtn'),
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
                    regionsBox.replaceChildren(
                      el('h3', { text: `${w.folder} Regions (${reg.totalChunks} chunks)` }),
                      ...(reg.regions || []).slice(0, 50).map((r) =>
                        el('div', { className: 'settings-row' }, [
                          el('span', { text: `${r.file} — ${r.populatedChunks} chunks (${r.sizeBytes} B)` }),
                          el('button', {
                            type: 'button',
                            text: 'Prune Region',
                            onClick: () =>
                              run(async () => {
                                const ok = await confirmAction('Delete Region File', `Delete ${r.file} from ${w.folder}?`);
                                if (!ok) return;
                                await api('worlds-region-delete', { worldFolder: w.folder, dimension: 'overworld', regionFile: r.file, confirmed: true });
                                notify(`Deleted ${r.file}`);
                              }),
                          }),
                        ])
                      )
                    );
                  }),
              }),
            ])
          );
          outBox.replaceChildren(...(rows.length ? rows : [el('p', { className: 'muted', text: 'No worlds found.' })]));
        }),
    });
    worldsMount.replaceChildren(el('div', { className: 'section-block' }, [loadBtn, outBox, regionsBox]));
  }

  // 6. Network (Velocity/BungeeCord, Sleep/Wake, Playit, SSH)
  const netMount = document.getElementById('v2NetworkMount');
  if (netMount) {
    const sleepPort = el('input', { type: 'number', value: '25565', placeholder: 'Port' });
    const sleepStartBtn = el('button', {
      type: 'button',
      className: 'primary',
      'data-i': 'v2SleepStartBtn',
      text: t('v2SleepStartBtn'),
      onClick: () => run(() => api('sleep-start', { port: Number(sleepPort.value) || 25565 })),
    });
    const sleepStopBtn = el('button', {
      type: 'button',
      'data-i': 'v2SleepStopBtn',
      text: t('v2SleepStopBtn'),
      onClick: () => run(() => api('sleep-stop')),
    });
    const idleMinsInput = el('input', { type: 'number', value: '15', placeholder: 'Idle min' });
    const idleEnableCheck = el('input', { type: 'checkbox', id: 'v2IdleSleepEnable' });
    const idleSaveBtn = el('button', {
      type: 'button',
      'data-i': 'v2IdleSleepSaveBtn',
      text: t('v2IdleSleepSaveBtn'),
      onClick: () => run(() => api('sleep-configure-idle', {
        enabled: idleEnableCheck.checked,
        idleMinutes: Number(idleMinsInput.value) || 15,
        port: Number(sleepPort.value) || 25565,
      })),
    });
    const proxyBtn = el('button', {
      type: 'button',
      'data-i': 'v2ProxyInspectBtn',
      text: t('v2ProxyInspectBtn'),
      onClick: () =>
        run(async () => {
          const p = await api('proxy-inspect');
          notify(p.proxyType ? `${p.proxyType}: ${p.servers.length} backend servers` : 'No proxy config found in selected folder');
        }),
    });
    const backendName = el('input', { type: 'text', placeholder: 'Backend name (e.g. survival)' });
    const backendAddr = el('input', { type: 'text', placeholder: 'Backend addr (e.g. 127.0.0.1:25566)' });
    const proxyAddBtn = el('button', {
      type: 'button',
      'data-i': 'v2ProxyAddBtn',
      text: t('v2ProxyAddBtn'),
      onClick: () => run(() => api('proxy-upsert', { name: backendName.value, address: backendAddr.value })),
    });
    const playitOptIn = el('input', { type: 'checkbox', id: 'v2PlayitOptIn' });
    const playitStartBtn = el('button', {
      type: 'button',
      'data-i': 'v2PlayitStartBtn',
      text: t('v2PlayitStartBtn'),
      onClick: () => run(() => api('playit-start', { optedIn: playitOptIn.checked })),
    });
    const playitStopBtn = el('button', {
      type: 'button',
      'data-i': 'v2PlayitStopBtn',
      text: t('v2PlayitStopBtn'),
      onClick: () => run(() => api('playit-stop')),
    });
    const sshHost = el('input', { type: 'text', placeholder: 'SSH host' });
    const sshUser = el('input', { type: 'text', placeholder: 'SSH user' });
    const sshCmd = el('input', { type: 'text', placeholder: 'SSH command (e.g. uname -a)' });
    const sshOut = el('pre', { className: 'confirm-detail', text: '' });
    const sshRunBtn = el('button', {
      type: 'button',
      'data-i': 'v2SshRunBtn',
      text: t('v2SshRunBtn'),
      onClick: () =>
        run(async () => {
          const res = await api('ssh-exec', { host: sshHost.value, username: sshUser.value, command: sshCmd.value });
          sshOut.textContent = res.stdout || res.stderr || 'Done.';
        }),
    });
    const netStatusOut = el('pre', { className: 'confirm-detail', text: '' });
    const netStatusBtn = el('button', {
      type: 'button',
      'data-i': 'v2NetworkStatusBtn',
      text: t('v2NetworkStatusBtn'),
      onClick: () =>
        run(async () => {
          const [sleep, idle, playit] = await Promise.all([
            api('sleep-status'),
            api('sleep-idle-status'),
            api('playit-status'),
          ]);
          netStatusOut.textContent = JSON.stringify({ sleep, idle, playit }, null, 2);
        }),
    });
    netMount.replaceChildren(
      el('div', { className: 'section-block' }, [
        el('h2', { 'data-i': 'v2NetworkTitle', text: t('v2NetworkTitle') }),
        el('div', { className: 'path-group' }, [sleepPort, sleepStartBtn, sleepStopBtn, proxyBtn, netStatusBtn]),
        el('div', { className: 'path-group' }, [idleEnableCheck, idleMinsInput, idleSaveBtn]),
        el('div', { className: 'path-group' }, [backendName, backendAddr, proxyAddBtn]),
        el('div', { className: 'path-group' }, [playitOptIn, el('label', { for: 'v2PlayitOptIn', text: 'Opt-in playit.gg' }), playitStartBtn, playitStopBtn]),
        netStatusOut,
        sshOut,
      ])
    );
    const sshRow = el('div', { className: 'path-group' }, [sshHost, sshUser, sshCmd, sshRunBtn]);
    netMount.firstChild.insertBefore(sshRow, netStatusOut);
  }

  // 7. Discord
  const discordMount = document.getElementById('v2DiscordMount');
  if (discordMount) {
    const webhookInput = el('input', { type: 'password', placeholder: 'Discord Webhook URL (opt-in)' });
    const enableCheck = el('input', { type: 'checkbox', id: 'v2DiscordEnable' });
    const saveBtn = el('button', {
      type: 'button',
      className: 'primary',
      'data-i': 'v2DiscordSaveBtn',
      text: t('v2DiscordSaveBtn'),
      onClick: () =>
        run(async () => {
          await api('discord-save', { enabled: enableCheck.checked, webhookUrl: webhookInput.value });
          notify('Discord settings saved (credentials encrypted/redacted).');
        }),
    });
    const testBtn = el('button', {
      type: 'button',
      'data-i': 'v2DiscordTestBtn',
      text: t('v2DiscordTestBtn'),
      onClick: () => run(() => api('discord-test', { message: 'VoxelHelm 2.0 test notification' })),
    });
    const pollBtn = el('button', {
      type: 'button',
      'data-i': 'v2DiscordPollBtn',
      text: t('v2DiscordPollBtn'),
      onClick: () => run(async () => {
        const res = await api('discord-poll-now');
        notify(`Received ${res.received} Discord message(s), forwarded ${res.forwarded?.length || 0}.`);
      }),
    });
    const discordOut = el('pre', { className: 'confirm-detail', text: '' });
    const statusBtn = el('button', {
      type: 'button',
      'data-i': 'v2DiscordStatusBtn',
      text: t('v2DiscordStatusBtn'),
      onClick: () => run(async () => {
        const st = await api('discord-status');
        enableCheck.checked = Boolean(st?.enabled);
        discordOut.textContent = JSON.stringify(st, null, 2);
      }),
    });
    discordMount.replaceChildren(
      el('div', { className: 'section-block' }, [
        el('h2', { 'data-i': 'v2DiscordTitle', text: t('v2DiscordTitle') }),
        el('div', { className: 'path-group' }, [enableCheck, webhookInput, saveBtn, testBtn, pollBtn, statusBtn]),
        discordOut,
      ])
    );
  }

  // 8. Automation
  const autoMount = document.getElementById('v2AutomationMount');
  if (autoMount) {
    const nameInput = el('input', { type: 'text', placeholder: 'Script name' });
    const cmdsInput = el('textarea', { rows: '5', className: 'v2-code-area', placeholder: 'One server command per line (e.g. save-all)' });
    const listBox = el('div', { className: 'v2-list' });
    async function refreshScripts() {
      const scripts = await api('scripts-list');
      listBox.replaceChildren(
        ...scripts.map((s) =>
          el('div', { className: 'settings-row' }, [
            el('strong', { text: `${s.name} (${s.commands.length} cmds)` }),
            el('div', { className: 'path-group' }, [
              el('button', { type: 'button', text: 'Run', onClick: () => run(() => api('scripts-run', { id: s.id })) }),
              el('button', {
                type: 'button',
                text: 'Delete',
                onClick: () => run(async () => {
                  const ok = await confirmAction('Delete Script', `Delete script ${s.name}?`);
                  if (!ok) return;
                  await api('scripts-delete', { id: s.id, confirmed: true });
                  await refreshScripts();
                }),
              }),
            ]),
          ])
        )
      );
    }
    const loadScriptsBtn = el('button', { type: 'button', 'data-i': 'v2RefreshScriptsBtn', text: t('v2RefreshScriptsBtn'), onClick: () => run(refreshScripts) });
    const saveBtn = el('button', {
      type: 'button',
      className: 'primary',
      'data-i': 'v2SaveScriptBtn',
      text: t('v2SaveScriptBtn'),
      onClick: () =>
        run(async () => {
          await api('scripts-save', { name: nameInput.value, body: cmdsInput.value });
          await refreshScripts();
        }),
    });
    const autoEnableCheck = el('input', { type: 'checkbox', id: 'v2AutoRestartCheck' });
    const autoMaxInput = el('input', { type: 'number', id: 'v2AutoRestartMax', min: '1', max: '20', value: '3', 'data-placeholder': 'v2AutoRestartMaxPh', placeholder: t('v2AutoRestartMaxPh') });
    const autoWinInput = el('input', { type: 'number', id: 'v2AutoRestartWindow', min: '60', max: '86400', value: '600', 'data-placeholder': 'v2AutoRestartWindowPh', placeholder: t('v2AutoRestartWindowPh') });
    const autoCoolInput = el('input', { type: 'number', id: 'v2AutoRestartCooldown', min: '100', max: '300000', value: '3000', 'data-placeholder': 'v2AutoRestartCooldownPh', placeholder: t('v2AutoRestartCooldownPh') });
    const autoSaveBtn = el('button', {
      type: 'button',
      id: 'v2AutoRestartSaveBtn',
      'data-i': 'v2AutoRestartSaveBtn',
      text: t('v2AutoRestartSaveBtn'),
      onClick: () => run(async () => {
        const res = await api('auto-restart-configure', {
          enabled: autoEnableCheck.checked,
          maxRestarts: Number(autoMaxInput.value) || 3,
          windowMs: Math.max(60_000, (Number(autoWinInput.value) || 600) * 1000),
          cooldownMs: Number(autoCoolInput.value) || 3000,
        });
        notify(`Auto-restart ${res.enabled ? 'enabled' : 'disabled'} (max ${res.maxRestarts}).`);
      }),
    });
    const autoLoadBtn = el('button', {
      type: 'button',
      'data-i': 'refresh',
      text: t('refresh'),
      onClick: () => run(async () => {
        const p = await api('auto-restart-get');
        autoEnableCheck.checked = Boolean(p.enabled);
        autoMaxInput.value = String(p.maxRestarts || 3);
        autoWinInput.value = String(Math.round((p.windowMs || 600_000) / 1000));
        autoCoolInput.value = String(p.cooldownMs || 3000);
      }),
    });
    const limitsMinInput = el('input', { type: 'number', id: 'v2LimitsMinMb', min: '128', max: '131072', 'data-placeholder': 'v2LimitsMinPh', placeholder: t('v2LimitsMinPh') });
    const limitsMaxInput = el('input', { type: 'number', id: 'v2LimitsMaxMb', min: '256', max: '131072', 'data-placeholder': 'v2LimitsMaxPh', placeholder: t('v2LimitsMaxPh') });
    const limitsFlagsInput = el('input', { type: 'text', id: 'v2LimitsFlags', 'data-placeholder': 'v2LimitsFlagsPh', placeholder: t('v2LimitsFlagsPh') });
    const limitsSaveBtn = el('button', {
      type: 'button',
      className: 'primary',
      'data-i': 'v2LimitsSaveBtn',
      text: t('v2LimitsSaveBtn'),
      onClick: () => run(async () => {
        const flags = limitsFlagsInput.value.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
        const saved = await api('server-limits-set', {
          minMemoryMb: limitsMinInput.value ? Number(limitsMinInput.value) : null,
          memoryMb: limitsMaxInput.value ? Number(limitsMaxInput.value) : null,
          jvmFlags: flags,
        });
        notify(`Saved JVM limits: min=${saved.minMemoryMb || '-'}M max=${saved.memoryMb || '-'}M`);
      }),
    });

    autoMount.replaceChildren(
      el('div', { className: 'section-block' }, [
        el('h2', { 'data-i': 'v2AutoRestartTitle', text: t('v2AutoRestartTitle') }),
        el('div', { className: 'path-group' }, [
          autoEnableCheck,
          el('label', { for: 'v2AutoRestartCheck', 'data-i': 'v2AutoRestartEnable', text: t('v2AutoRestartEnable') }),
          autoMaxInput,
          autoWinInput,
          autoCoolInput,
          autoSaveBtn,
          autoLoadBtn,
        ]),
      ]),
      el('div', { className: 'section-block' }, [
        el('h2', { 'data-i': 'v2LimitsTitle', text: t('v2LimitsTitle') }),
        el('div', { className: 'path-group' }, [limitsMinInput, limitsMaxInput, limitsFlagsInput, limitsSaveBtn]),
      ]),
      el('div', { className: 'section-block' }, [nameInput, cmdsInput, el('div', { className: 'path-group' }, [saveBtn, loadScriptsBtn]), listBox])
    );
  }

  // 9. Security, Sandbox, Docker, DevTools
  const secMount = document.getElementById('v2SecurityMount');
  if (secMount) {
    const cfKeyInput = el('input', { type: 'password', 'data-placeholder': 'v2SecCfKeyPh', placeholder: t('v2SecCfKeyPh') });
    const cloudKeyInput = el('input', { type: 'password', 'data-placeholder': 'v2SecCloudKeyPh', placeholder: t('v2SecCloudKeyPh') });
    const cloudOptInCheck = el('input', { type: 'checkbox', id: 'v2CloudOptIn' });
    const remoteOptInCheck = el('input', { type: 'checkbox', id: 'v2RemoteOptIn' });
    const remoteAllowLanCheck = el('input', { type: 'checkbox', id: 'v2RemoteAllowLan' });
    const tlsCertInput = el('input', { type: 'text', id: 'v2RemoteTlsCert', 'data-placeholder': 'v2SecRemoteTlsCertPh', placeholder: t('v2SecRemoteTlsCertPh') });
    const tlsKeyInput = el('input', { type: 'text', id: 'v2RemoteTlsKey', 'data-placeholder': 'v2SecRemoteTlsKeyPh', placeholder: t('v2SecRemoteTlsKeyPh') });
    const portInput = el('input', { type: 'number', id: 'v2RemotePort', min: '0', max: '65535', value: '0', 'data-placeholder': 'v2SecRemotePortPh', placeholder: t('v2SecRemotePortPh') });
    const ttlInput = el('input', { type: 'number', id: 'v2RemoteTtl', min: '1', max: '1440', value: '60', 'data-placeholder': 'v2SecRemoteTtlPh', placeholder: t('v2SecRemoteTtlPh') });
    const roleSelect = el('select', { id: 'v2RemoteRole', 'aria-label': t('v2SecRemoteRoleLabel') }, [
      el('option', { value: 'viewer', text: 'viewer' }),
      el('option', { value: 'operator', text: 'operator' }),
      el('option', { value: 'administrator', text: 'administrator' }),
    ]);
    const tokenOutput = el('input', { type: 'text', id: 'v2RemoteTokenOut', readOnly: true, 'data-placeholder': 'v2SecRemoteTokenPh', placeholder: t('v2SecRemoteTokenPh') });
    const statusBox = el('pre', { id: 'v2RemoteStatusBox', className: 'confirm-detail', text: '' });

    const renderRemoteStatus = (statusObj) => {
      const l = statusObj?.listener || statusObj || {};
      const proto = l.useTls ? 'https' : 'http';
      const url = l.listening ? `${proto}://${l.host}:${l.port}/` : 'disabled';
      statusBox.textContent = JSON.stringify({
        listening: Boolean(l.listening),
        optedIn: Boolean(l.optedIn),
        connectionUrl: url,
        useTls: Boolean(l.useTls),
        allowLan: Boolean(l.allowLan),
        role: l.role || null,
        serverId: l.serverId || null,
        sessionId: l.sessionId || null,
        expiresAt: l.expiresAt ? new Date(l.expiresAt).toISOString() : null,
      }, null, 2);
    };

    const refreshRemoteStatus = async () => {
      const [st, settings] = await Promise.all([
        api('remote-dashboard-status'),
        api('exp-settings-get').catch(() => null),
      ]);
      if (settings) cloudOptInCheck.checked = Boolean(settings.cloudAiOptIn);
      remoteOptInCheck.checked = Boolean(st?.optedIn);
      remoteAllowLanCheck.checked = Boolean(st?.listener?.allowLan);
      renderRemoteStatus(st);
    };
    const cloudPromptInput = el('input', { type: 'text', id: 'v2CloudAiPrompt', 'data-placeholder': 'v2CloudAiPromptPh', placeholder: t('v2CloudAiPromptPh') });
    const cloudAnswerBox = el('pre', { id: 'v2CloudAiOut', className: 'confirm-detail', text: '' });
    const cloudAskBtn = el('button', {
      type: 'button',
      id: 'v2CloudAiSendBtn',
      'data-i': 'v2CloudAiSendBtn',
      text: t('v2CloudAiSendBtn'),
      onClick: () => run(async () => {
        const res = await api('ai-cloud-advice', {
          enabled: cloudOptInCheck.checked,
          cloudOptIn: cloudOptInCheck.checked,
          prompt: cloudPromptInput.value,
        });
        cloudAnswerBox.textContent = res.answer || JSON.stringify(res, null, 2);
      }),
    });

    const applyRemoteConfig = async ({ rotateToken = false } = {}) => {
      if (remoteOptInCheck.checked && remoteAllowLanCheck.checked) {
        if (!(await confirmAction(t('v2SecRemoteAllowLan'), t('v2SecRemoteLanConfirm')))) return;
      }
      if (rotateToken && !(await confirmAction(t('v2SecRemoteRotateBtn'), t('v2SecRemoteRotateConfirm')))) return;
      const patch = {
        cloudAiOptIn: cloudOptInCheck.checked,
        remoteDashboardOptIn: remoteOptInCheck.checked,
      };
      if (cfKeyInput.value) patch.curseforgeApiKey = cfKeyInput.value;
      if (cloudKeyInput.value) patch.cloudAiApiKey = cloudKeyInput.value;
      await api('exp-settings-save', patch);
      const remoteRes = await api('remote-dashboard-configure', {
        optedIn: remoteOptInCheck.checked,
        allowLan: remoteAllowLanCheck.checked,
        port: Number(portInput.value) || 0,
        ttlSeconds: Math.max(60, Math.min(86400, (Number(ttlInput.value) || 60) * 60)),
        role: roleSelect.value || 'viewer',
        tlsCertFile: tlsCertInput.value.trim(),
        tlsKeyFile: tlsKeyInput.value.trim(),
        rotateToken: rotateToken || remoteOptInCheck.checked,
      });
      cfKeyInput.value = '';
      cloudKeyInput.value = '';
      if (remoteRes?.issuedToken) tokenOutput.value = remoteRes.issuedToken;
      else if (!remoteOptInCheck.checked) tokenOutput.value = '';
      renderRemoteStatus(remoteRes);
      notify(
        remoteRes?.listener?.listening
          ? `${remoteRes.listener.useTls ? 'https' : 'http'}://${remoteRes.listener.host}:${remoteRes.listener.port}`
          : t('v2SecSavedLocal')
      );
    };

    const saveKeyBtn = el('button', {
      type: 'button',
      id: 'v2SecuritySaveBtn',
      className: 'primary',
      'data-i': 'v2SecuritySaveBtn',
      text: t('v2SecuritySaveBtn'),
      onClick: () => run(() => applyRemoteConfig({ rotateToken: false })),
    });
    const refreshRemoteBtn = el('button', {
      type: 'button',
      id: 'v2RemoteRefreshBtn',
      'data-i': 'v2SecRemoteRefreshBtn',
      text: t('v2SecRemoteRefreshBtn'),
      onClick: () => run(refreshRemoteStatus),
    });
    const rotateRemoteBtn = el('button', {
      type: 'button',
      id: 'v2RemoteRotateBtn',
      'data-i': 'v2SecRemoteRotateBtn',
      text: t('v2SecRemoteRotateBtn'),
      onClick: () => run(() => applyRemoteConfig({ rotateToken: true })),
    });
    const revokeRemoteBtn = el('button', {
      type: 'button',
      id: 'v2RemoteRevokeBtn',
      className: 'danger-outline',
      'data-i': 'v2SecRemoteRevokeBtn',
      text: t('v2SecRemoteRevokeBtn'),
      onClick: () =>
        run(async () => {
          if (!(await confirmAction(t('v2SecRemoteRevokeBtn'), t('v2SecRemoteRevokeConfirm')))) return;
          const res = await api('remote-dashboard-revoke', {});
          remoteOptInCheck.checked = false;
          remoteAllowLanCheck.checked = false;
          tokenOutput.value = '';
          renderRemoteStatus(res);
          notify(t('v2SecSavedLocal'));
        }),
    });

    secMount.replaceChildren(
      el('div', { className: 'section-block' }, [
        el('h2', { 'data-i': 'v2SecurityTitle', text: t('v2SecurityTitle') }),
        el('div', { className: 'path-group' }, [cfKeyInput, cloudKeyInput]),
        el('div', { className: 'path-group' }, [
          cloudOptInCheck,
          el('label', { for: 'v2CloudOptIn', 'data-i': 'v2SecCloudOptIn', text: t('v2SecCloudOptIn') }),
          remoteOptInCheck,
          el('label', { for: 'v2RemoteOptIn', 'data-i': 'v2SecRemoteOptIn', text: t('v2SecRemoteOptIn') }),
        ]),
        el('div', { className: 'path-group' }, [
          remoteAllowLanCheck,
          el('label', { for: 'v2RemoteAllowLan', 'data-i': 'v2SecRemoteAllowLan', text: t('v2SecRemoteAllowLan') }),
          el('label', { for: 'v2RemoteRole', 'data-i': 'v2SecRemoteRoleLabel', text: t('v2SecRemoteRoleLabel') }),
          roleSelect,
          portInput,
          ttlInput,
        ]),
        el('div', { className: 'path-group' }, [tlsCertInput, tlsKeyInput]),
        el('div', { className: 'path-group' }, [
          saveKeyBtn,
          refreshRemoteBtn,
          rotateRemoteBtn,
          revokeRemoteBtn,
        ]),
        tokenOutput,
        statusBox,
        el('div', { className: 'path-group' }, [cloudPromptInput, cloudAskBtn]),
        cloudAnswerBox,
      ])
    );
    refreshRemoteStatus().catch(() => {});
  }

  const sandboxMount = document.getElementById('v2SandboxMount');
  if (sandboxMount) {
    const runtimeBanner = el('div', { className: 'muted', text: '' });
    const quotaBanner = el('div', { className: 'muted', text: '' });
    const labOutput = el('pre', { className: 'confirm-detail', text: '' });
    const resContainer = el('div', { className: 'v2-list' });

    const jarInput = el('input', { type: 'text', value: 'server.jar', 'data-placeholder': 'v2LabServerJarPh', placeholder: t('v2LabServerJarPh') });
    const cloneInput = el('input', { type: 'text', value: 'clone-1', 'data-placeholder': 'v2LabCloneNamePh', placeholder: t('v2LabCloneNamePh') });
    const revInput = el('input', { type: 'text', value: 'rev-1', 'data-placeholder': 'v2LabRevNamePh', placeholder: t('v2LabRevNamePh') });
    const mcVerInput = el('input', { type: 'text', value: '1.21.4', 'data-placeholder': 'v2LabMcVerPh', placeholder: t('v2LabMcVerPh') });
    const verifInput = el('input', { type: 'text', 'data-placeholder': 'v2LabVerifIdPh', placeholder: t('v2LabVerifIdPh') });
    const txInput = el('input', { type: 'text', 'data-placeholder': 'v2LabTxIdPh', placeholder: t('v2LabTxIdPh') });
    const targetModInput = el('input', { type: 'text', 'data-placeholder': 'v2LabTargetModPh', placeholder: t('v2LabTargetModPh') });

    const netOptCheck = el('input', { type: 'checkbox', id: 'v2LabNetOptIn' });
    const netOptLabel = el('label', { for: 'v2LabNetOptIn', 'data-i': 'v2LabNetworkOptIn', text: t('v2LabNetworkOptIn') });
    const eulaCheck = el('input', { type: 'checkbox', id: 'v2LabEulaCheck' });
    const eulaLabel = el('label', { for: 'v2LabEulaCheck', 'data-i': 'v2LabEulaLabel', text: t('v2LabEulaLabel') });

    const pollLabJob = async (job) => {
      if (!job?.jobId) return job;
      let cur = job;
      for (let i = 0; i < 60 && cur.status === 'running'; i++) {
        await new Promise((r) => setTimeout(r, 250));
        cur = await api('lab-job-status', { jobId: cur.jobId });
      }
      if (cur.status !== 'succeeded') throw Error(cur.errorCode || `Lab job ${cur.status}`);
      return cur.result;
    };

    const refreshLab = async () => {
      const [rt, usage, lists, deps] = await Promise.all([
        api('lab-runtime-status').catch((e) => ({ available: false, reason: e.message })),
        api('lab-usage').catch(() => null),
        api('lab-list').catch(() => ({ clones: [], revisions: [], candidates: [] })),
        api('lab-deploy-list').catch(() => []),
      ]);
      runtimeBanner.textContent = rt?.available
        ? `${t('v2LabRuntimeReady')}: ${rt.runtimeKind} (${rt.image})`
        : `${t('v2LabRuntimeBlocked')} [${rt?.reason || 'BLOCKED'}]`;
      if (usage?.usage) {
        const mb = Math.round((usage.usage.prospectiveBytes || 0) / (1024 * 1024));
        const maxMb = Math.round((usage.usage.maxTotalBytes || 0) / (1024 * 1024));
        quotaBanner.textContent = `Clones: ${lists.clones.length} | Revisions: ${lists.revisions.length} | Candidates: ${lists.candidates.length} | Quota: ${mb}/${maxMb} MiB`;
      }
      labOutput.textContent = JSON.stringify({ runtime: rt, lists, deployments: deps }, null, 2);
    };

    const refreshBtn = el('button', { type: 'button', 'data-i': 'v2LabRefreshBtn', text: t('v2LabRefreshBtn'), onClick: () => run(refreshLab) });
    const createCloneBtn = el('button', {
      type: 'button',
      className: 'primary',
      'data-i': 'v2LabCreateCloneBtn',
      text: t('v2LabCreateCloneBtn'),
      onClick: () => run(async () => {
        if (!(await confirmAction(t('v2LabCreateCloneBtn'), cloneInput.value))) return;
        const job = await api('lab-clone-start', { serverJar: jarInput.value, cloneName: cloneInput.value, confirmed: true });
        const result = await pollLabJob(job);
        labOutput.textContent = JSON.stringify(result, null, 2);
        await refreshLab();
      }),
    });
    const cleanupBtn = el('button', {
      type: 'button',
      'data-i': 'v2LabCleanupCloneBtn',
      text: t('v2LabCleanupCloneBtn'),
      onClick: () => run(async () => {
        if (!(await confirmAction(t('v2LabCleanupCloneBtn'), cloneInput.value))) return;
        const res = await api('lab-cleanup', { kind: 'clone', name: cloneInput.value, confirmed: true });
        labOutput.textContent = JSON.stringify(res, null, 2);
        await refreshLab();
      }),
    });
    const recoverStaleBtn = el('button', {
      type: 'button',
      'data-i': 'v2LabRecoverStaleBtn',
      text: t('v2LabRecoverStaleBtn'),
      onClick: () => run(async () => {
        if (!(await confirmAction(t('v2LabRecoverStaleBtn'), ''))) return;
        const res = await api('lab-recover-stale', { confirmed: true });
        labOutput.textContent = JSON.stringify(res, null, 2);
        await refreshLab();
      }),
    });
    const diagnoseBtn = el('button', {
      type: 'button',
      'data-i': 'v2LabDiagnoseBtn',
      text: t('v2LabDiagnoseBtn'),
      onClick: () => run(async () => {
        const res = await api('lab-diagnose-deps', { cloneName: cloneInput.value });
        labOutput.textContent = JSON.stringify(res, null, 2);
      }),
    });
    const resolveBtn = el('button', {
      type: 'button',
      'data-i': 'v2LabResolveBtn',
      text: t('v2LabResolveBtn'),
      onClick: () => run(async () => {
        const res = await api('lab-resolve-deps', {
          cloneName: cloneInput.value,
          minecraft: mcVerInput.value,
          allowNetwork: netOptCheck.checked,
          providers: ['modrinth', 'curseforge'],
        });
        labOutput.textContent = JSON.stringify(res, null, 2);
        resContainer.replaceChildren(...(res.resolutions || []).map((item) => {
          const row = el('div', { className: 'v2-card' }, [
            el('strong', { text: `${item.dependency} — ${item.status} (${item.provider || '-'})` }),
          ]);
          if (item.status === 'resolved' && item.resolutionId) {
            row.appendChild(el('button', {
              type: 'button',
              className: 'primary',
              text: `Repair -> ${revInput.value}`,
              onClick: () => run(async () => {
                if (!(await confirmAction(t('v2LabResolveBtn'), `${item.dependency} -> ${revInput.value}`))) return;
                const job = await api('lab-resolve-repair-start', {
                  cloneName: cloneInput.value,
                  revisionName: revInput.value,
                  resolutionId: item.resolutionId,
                  allowNetwork: true,
                  confirmed: true,
                });
                const rep = await pollLabJob(job);
                labOutput.textContent = JSON.stringify(rep, null, 2);
              }),
            }));
          } else if (item.manualDownloadUrl) {
            row.appendChild(el('span', { className: 'muted', text: ` Manual URL: ${item.manualDownloadUrl}` }));
          }
          return row;
        }));
      }),
    });
    const isolateBtn = el('button', {
      type: 'button',
      'data-i': 'v2LabIsolateBtn',
      text: t('v2LabIsolateBtn'),
      onClick: () => run(async () => {
        if (!eulaCheck.checked) throw Error(t('v2LabEulaRequiredErr'));
        if (!(await confirmAction(t('v2LabIsolateBtn'), cloneInput.value))) return;
        const job = await api('lab-isolate-start', { cloneName: cloneInput.value, eulaAccepted: true, confirmed: true });
        labOutput.textContent = JSON.stringify(await pollLabJob(job), null, 2);
      }),
    });
    const verifyRevBtn = el('button', {
      type: 'button',
      'data-i': 'v2LabVerifyRevBtn',
      text: t('v2LabVerifyRevBtn'),
      onClick: () => run(async () => {
        if (!(await confirmAction(t('v2LabVerifyRevBtn'), revInput.value))) return;
        const job = await api('lab-revision-verify', { revisionName: revInput.value, confirmed: true });
        labOutput.textContent = JSON.stringify(await pollLabJob(job), null, 2);
      }),
    });
    const bootVerifyBtn = el('button', {
      type: 'button',
      'data-i': 'v2LabBootVerifyBtn',
      text: t('v2LabBootVerifyBtn'),
      onClick: () => run(async () => {
        if (!eulaCheck.checked) throw Error(t('v2LabEulaRequiredErr'));
        if (!(await confirmAction(t('v2LabBootVerifyBtn'), revInput.value))) return;
        const job = await api('lab-boot-verify-start', { revisionName: revInput.value, eulaAccepted: true, confirmed: true });
        const result = await pollLabJob(job);
        if (result?.receipt?.verificationId) verifInput.value = result.receipt.verificationId;
        labOutput.textContent = JSON.stringify(result, null, 2);
      }),
    });
    const checkUpdatesBtn = el('button', {
      type: 'button',
      'data-i': 'v2LabUpdateCheckBtn',
      text: t('v2LabUpdateCheckBtn'),
      onClick: () => run(async () => {
        const res = await api('lab-update-check', { cloneName: cloneInput.value, minecraft: mcVerInput.value, allowNetwork: netOptCheck.checked });
        labOutput.textContent = JSON.stringify(res, null, 2);
        resContainer.replaceChildren(...(res.updates || []).map((u) =>
          el('div', { className: 'v2-card' }, [
            el('strong', { text: `${u.targetName} -> ${u.versionNumber}` }),
            el('button', {
              type: 'button',
              className: 'primary',
              text: `Stage & Verify -> ${revInput.value}`,
              onClick: () => run(async () => {
                if (!eulaCheck.checked) throw Error(t('v2LabEulaRequiredErr'));
                if (!(await confirmAction(t('v2LabUpdateCheckBtn'), `${u.targetName} -> ${revInput.value}`))) return;
                const job = await api('lab-update-stage-verify-start', {
                  cloneName: cloneInput.value,
                  revisionName: revInput.value,
                  targetName: targetModInput.value || u.targetName,
                  updateId: u.updateId,
                  minecraft: mcVerInput.value,
                  allowNetwork: true,
                  eulaAccepted: true,
                  confirmed: true,
                });
                const st = await pollLabJob(job);
                if (st?.receipt?.verificationId) verifInput.value = st.receipt.verificationId;
                labOutput.textContent = JSON.stringify(st, null, 2);
              }),
            }),
          ])
        ));
      }),
    });
    let latestDeployTicket = '';
    const deployPreviewBtn = el('button', {
      type: 'button',
      'data-i': 'v2LabDeployPreviewBtn',
      text: t('v2LabDeployPreviewBtn'),
      onClick: () => run(async () => {
        const prev = await api('lab-deploy-preview', { revisionName: revInput.value, verificationId: verifInput.value });
        latestDeployTicket = prev.ticket;
        labOutput.textContent = JSON.stringify(prev, null, 2);
      }),
    });
    const deployApplyBtn = el('button', {
      type: 'button',
      className: 'primary',
      'data-i': 'v2LabDeployApplyBtn',
      text: t('v2LabDeployApplyBtn'),
      onClick: () => run(async () => {
        if (!(await confirmAction(t('v2LabDeployApplyBtn'), `${revInput.value} (${latestDeployTicket})`))) return;
        const appRes = await api('lab-deploy-apply', { ticket: latestDeployTicket, confirmed: true });
        if (appRes?.transactionId) txInput.value = appRes.transactionId;
        labOutput.textContent = JSON.stringify(appRes, null, 2);
      }),
    });
    const deployRollbackBtn = el('button', {
      type: 'button',
      'data-i': 'v2LabDeployRollbackBtn',
      text: t('v2LabDeployRollbackBtn'),
      onClick: () => run(async () => {
        if (!(await confirmAction(t('v2LabDeployRollbackBtn'), txInput.value))) return;
        labOutput.textContent = JSON.stringify(await api('lab-deploy-rollback', { transactionId: txInput.value, confirmed: true }), null, 2);
      }),
    });
    const deployRecoverBtn = el('button', {
      type: 'button',
      'data-i': 'v2LabDeployRecoverBtn',
      text: t('v2LabDeployRecoverBtn'),
      onClick: () => run(async () => {
        if (!(await confirmAction(t('v2LabDeployRecoverBtn'), txInput.value))) return;
        labOutput.textContent = JSON.stringify(await api('lab-deploy-recover', { transactionId: txInput.value, confirmed: true }), null, 2);
      }),
    });

    const candInput = el('input', { type: 'text', 'data-placeholder': 'v2LabCandPathPh', placeholder: t('v2LabCandPathPh') });
    const candImportBtn = el('button', {
      type: 'button',
      'data-i': 'v2LabCandImportBtn',
      text: t('v2LabCandImportBtn'),
      onClick: () => run(async () => {
        const source = candInput.value.trim();
        if (!source) throw Error('Enter an absolute candidate JAR path.');
        const candidateName = source.split(/[\\/]/).pop() || 'candidate.jar';
        if (!(await confirmAction(t('v2LabCandImportBtn'), source))) return;
        const job = await api('lab-candidate-import', { source, candidateName, confirmed: true });
        labOutput.textContent = JSON.stringify(await pollLabJob(job), null, 2);
        await refreshLab();
      }),
    });
    const candDownloadBtn = el('button', {
      type: 'button',
      'data-i': 'v2LabCandDownloadBtn',
      text: t('v2LabCandDownloadBtn'),
      onClick: () => run(async () => {
        const projectId = candInput.value.trim();
        if (!projectId) throw Error('Enter a Modrinth project ID.');
        const opts = await api('lab-candidate-options', { projectId, minecraft: mcVerInput.value, allowNetwork: netOptCheck.checked });
        const chosen = (opts || []).find((v) => v?.files?.some((f) => f.sha512)) || opts?.[0];
        const file = chosen?.files?.find((f) => f.sha512) || chosen?.files?.[0];
        if (!chosen || !file) throw Error('No compatible Modrinth candidate version found.');
        if (!(await confirmAction(t('v2LabCandDownloadBtn'), `${file.filename} (${chosen.versionId})`))) return;
        const job = await api('lab-candidate-download', {
          projectId,
          versionId: chosen.versionId,
          minecraft: mcVerInput.value,
          expectedSha512: file.sha512,
          candidateName: file.filename,
          allowNetwork: true,
          confirmed: true,
        });
        candInput.value = file.filename;
        labOutput.textContent = JSON.stringify(await pollLabJob(job), null, 2);
        await refreshLab();
      }),
    });
    const repairCandBtn = el('button', {
      type: 'button',
      'data-i': 'v2LabRepairCandidateBtn',
      text: t('v2LabRepairCandidateBtn'),
      onClick: () => run(async () => {
        const candidateName = candInput.value.trim();
        if (!(await confirmAction(t('v2LabRepairCandidateBtn'), `${cloneInput.value} + ${candidateName} -> ${revInput.value}`))) return;
        const job = await api('lab-repair-start', {
          cloneName: cloneInput.value,
          revisionName: revInput.value,
          candidateName,
          dependency: targetModInput.value.trim(),
          confirmed: true,
        });
        labOutput.textContent = JSON.stringify(await pollLabJob(job), null, 2);
      }),
    });
    const applyCandUpdateBtn = el('button', {
      type: 'button',
      'data-i': 'v2LabApplyCandidateUpdateBtn',
      text: t('v2LabApplyCandidateUpdateBtn'),
      onClick: () => run(async () => {
        const candidateName = candInput.value.trim();
        if (!(await confirmAction(t('v2LabApplyCandidateUpdateBtn'), `${targetModInput.value} -> ${revInput.value}`))) return;
        const job = await api('lab-update-start', {
          cloneName: cloneInput.value,
          revisionName: revInput.value,
          targetName: targetModInput.value.trim(),
          candidateName,
          confirmed: true,
        });
        labOutput.textContent = JSON.stringify(await pollLabJob(job), null, 2);
      }),
    });

    const packInput = el('input', { type: 'text', placeholder: 'Absolute path to .mrpack or CurseForge zip' });
    const targetInput = el('input', { type: 'text', placeholder: 'Target folder for modpack install' });
    const inspectBtn = el('button', {
      type: 'button',
      'data-i': 'v2InspectModpackBtn',
      text: t('v2InspectModpackBtn'),
      onClick: () =>
        run(async () => {
          const res = await api('modpack-inspect', { archivePath: packInput.value });
          notify(`${res.name} (${res.format}) — ${res.fileCount} files`);
        }),
    });
    const installPackBtn = el('button', {
      type: 'button',
      className: 'primary',
      'data-i': 'v2InstallModpackBtn',
      text: t('v2InstallModpackBtn'),
      onClick: () =>
        run(async () => {
          if (!(await confirmAction(t('v2InstallModpackBtn'), `${packInput.value} -> ${targetInput.value}`))) return;
          const res = await api('modpack-install', { archivePath: packInput.value, targetDir: targetInput.value });
          notify(`Installed ${res.name}: ${res.installedFiles.length} files, ${res.overridesExtracted} overrides.`);
        }),
    });

    sandboxMount.replaceChildren(
      el('div', { className: 'section-block' }, [
        el('h2', { 'data-i': 'v2LabTitle', text: t('v2LabTitle') }),
        runtimeBanner,
        quotaBanner,
        el('div', { className: 'path-group' }, [jarInput, cloneInput, revInput, mcVerInput, targetModInput, verifInput, txInput]),
        el('div', { className: 'path-group' }, [candInput, candImportBtn, candDownloadBtn, repairCandBtn, applyCandUpdateBtn]),
        el('div', { className: 'path-group' }, [netOptCheck, netOptLabel]),
        el('div', { className: 'path-group' }, [eulaCheck, eulaLabel]),
        el('div', { className: 'path-group' }, [
          refreshBtn, createCloneBtn, cleanupBtn, recoverStaleBtn,
          diagnoseBtn, resolveBtn, isolateBtn, verifyRevBtn,
          bootVerifyBtn, checkUpdatesBtn, deployPreviewBtn, deployApplyBtn,
          deployRollbackBtn, deployRecoverBtn,
        ]),
        resContainer,
        labOutput,
        el('div', { className: 'path-group' }, [packInput, targetInput, inspectBtn, installPackBtn]),
      ])
    );
  }

  const dockerMount = document.getElementById('v2DockerMount');
  if (dockerMount) {
    const statusText = el('p', { className: 'muted', text: 'Check local Docker availability or generate docker-compose.yml for the selected server.' });
    const checkBtn = el('button', {
      type: 'button',
      'data-i': 'v2DockerCheckBtn',
      text: t('v2DockerCheckBtn'),
      onClick: () =>
        run(async () => {
          const res = await api('docker-status');
          statusText.textContent = res.available ? `Docker detected: ${res.version}` : 'Docker CLI not found on PATH.';
        }),
    });
    const writeBtn = el('button', {
      type: 'button',
      className: 'primary',
      'data-i': 'v2DockerWriteBtn',
      text: t('v2DockerWriteBtn'),
      onClick: () =>
        run(async () => {
          const res = await api('docker-compose-write', {});
          notify(`Generated ${res.path}`);
        }),
    });
    dockerMount.replaceChildren(
      el('div', { className: 'section-block' }, [
        el('h2', { 'data-i': 'v2DockerTitle', text: t('v2DockerTitle') }),
        statusText,
        el('div', { className: 'path-group' }, [checkBtn, writeBtn]),
      ])
    );
  }

  const devMount = document.getElementById('v2DevToolsMount');
  if (devMount) {
    const out = el('pre', { className: 'confirm-detail', text: '' });
    const inspectContractBtn = el('button', {
      type: 'button',
      className: 'primary',
      'data-i': 'v2InspectContractBtn',
      text: t('v2InspectContractBtn'),
      onClick: () =>
        run(async () => {
          const info = await api('exp-contract-info');
          out.textContent = JSON.stringify(info, null, 2);
        }),
    });
    const inspectCtxBtn = el('button', {
      type: 'button',
      'data-i': 'v2InspectContextBtn',
      text: t('v2InspectContextBtn'),
      onClick: () =>
        run(async () => {
          const ctx = await api('content-context');
          out.textContent = JSON.stringify(ctx, null, 2);
        }),
    });
    const healthHistBtn = el('button', {
      type: 'button',
      'data-i': 'v2HealthHistoryBtn',
      text: t('v2HealthHistoryBtn'),
      onClick: () =>
        run(async () => {
          const hist = await api('health-history');
          out.textContent = JSON.stringify(hist, null, 2);
        }),
    });
    const metricsHistBtn = el('button', {
      type: 'button',
      id: 'v2MetricsHistoryBtn',
      'data-i': 'v2MetricsHistoryBtn',
      text: t('v2MetricsHistoryBtn'),
      onClick: () =>
        run(async () => {
          const hist = await api('metrics-history');
          out.textContent = JSON.stringify(hist, null, 2);
        }),
    });
    const metricsExportBtn = el('button', {
      type: 'button',
      id: 'v2MetricsExportBtn',
      'data-i': 'v2MetricsExportBtn',
      text: t('v2MetricsExportBtn'),
      onClick: () =>
        run(async () => {
          const hist = await api('metrics-history');
          out.textContent = JSON.stringify(hist, null, 2);
          if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
            const blob = new Blob([JSON.stringify(hist, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = el('a', { href: url, download: 'voxelhelm-metrics.json' });
            document.body?.appendChild?.(a);
            a.click();
            a.remove?.();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }
        }),
    });
    const notifBtn = el('button', {
      type: 'button',
      id: 'v2NotificationsBtn',
      'data-i': 'v2NotificationsBtn',
      text: t('v2NotificationsBtn'),
      onClick: () => run(async () => {
        const res = await api('notifications-list');
        out.textContent = JSON.stringify(res, null, 2);
      }),
    });
    const notifClearBtn = el('button', {
      type: 'button',
      id: 'v2NotificationsClearBtn',
      'data-i': 'v2NotificationsClearBtn',
      text: t('v2NotificationsClearBtn'),
      onClick: () => run(async () => {
        await api('notifications-clear');
        out.textContent = '[]';
      }),
    });
    devMount.replaceChildren(
      el('div', { className: 'section-block' }, [
        el('h2', { 'data-i': 'v2DevToolsTitle', text: t('v2DevToolsTitle') }),
        el('div', { className: 'path-group' }, [inspectContractBtn, inspectCtxBtn, healthHistBtn, metricsHistBtn, metricsExportBtn, notifBtn, notifClearBtn]),
        out,
      ])
    );
  }

  // First-Run Setup Wizard (unobtrusive, dismissible, keyboard-friendly)
  const overviewEmpty = document.getElementById('overviewEmpty');
  const wizardHidden = typeof localStorage !== 'undefined' && localStorage.vhWizardHidden === '1';
  if (overviewEmpty && typeof overviewEmpty.appendChild === 'function' && typeof document.createTextNode === 'function' && !wizardHidden && !document.getElementById('v2SetupWizard')) {
    const goPage = (pageName) => document.querySelector(`[data-page="${pageName}"]`)?.click?.();
    const wizardCard = el('div', { id: 'v2SetupWizard', className: 'v2-wizard', role: 'region', 'aria-label': t('v2WizardTitle') }, [
      el('h3', { 'data-i': 'v2WizardTitle', text: t('v2WizardTitle') }),
      el('p', { className: 'muted', 'data-i': 'v2WizardDesc', text: t('v2WizardDesc') }),
      el('div', { className: 'row-actions' }, [
        el('button', { type: 'button', className: 'primary', 'data-i': 'v2WizardOpenServersBtn', text: t('v2WizardOpenServersBtn'), onClick: () => goPage('servers') }),
        el('button', { type: 'button', 'data-i': 'v2WizardSecurityBtn', text: t('v2WizardSecurityBtn'), onClick: () => goPage('security') }),
        el('button', {
          type: 'button',
          'data-i': 'v2WizardDismissBtn',
          text: t('v2WizardDismissBtn'),
          onClick: () => {
            if (typeof localStorage !== 'undefined') localStorage.vhWizardHidden = '1';
            wizardCard.hidden = true;
          },
        }),
      ]),
    ]);
    overviewEmpty.appendChild(wizardCard);
  }
}
