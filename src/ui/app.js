import { dict, propertyDescriptions } from './strings.js';
import { technical, diagnosis, findingText } from './translation.js';

const $ = (id) => document.getElementById(id);
const SVG_NS = 'http://www.w3.org/2000/svg';
const token = location.hash.slice(1) || sessionStorage.vhToken || sessionStorage.mstToken || '';
if (location.hash) {
  sessionStorage.vhToken = token;
  history.replaceState(null, '', location.pathname);
}

let lang = Object.hasOwn(dict, localStorage.lang) ? localStorage.lang : 'tr';
let lastInspection = null;
let lastDiagnosis = null;
let lastStatus = null;
let currentFolderPath = '';
let modsFilterText = '';
let compatFilterMode = 'all';
let scheduleFolder;
let allConsoleLines = [];
let consoleOffset = 0;
let lastRenderedConsole = '';
let propertyEntries = [];
let propFilterText = '';
let lifecycleBusy = false;
const commandHistory = [];
let historyCursor = -1;
const perfHistory = [];
const MAX_PERF_SAMPLES = 40;

const BOOLEAN_KEYS = new Set([
  'pvp',
  'online-mode',
  'allow-flight',
  'allow-nether',
  'enable-command-block',
  'spawn-monsters',
  'spawn-animals',
  'spawn-npcs',
  'white-list',
  'enforce-whitelist',
  'hardcore',
  'force-gamemode',
  'generate-structures',
  'sync-chunk-writes',
  'prevent-proxy-connections',
  'hide-online-players',
  'enable-status',
  'enable-jmx-monitoring',
  'enable-rcon',
  'enable-query',
  'accepts-transfers',
  'broadcast-console-to-ops',
  'broadcast-rcon-to-ops',
  'enforce-secure-profile',
  'log-ips',
  'require-resource-pack',
  'snooper-enabled',
  'use-native-transport',
]);

const ENUM_SCHEMAS = {
  difficulty: ['peaceful', 'easy', 'normal', 'hard'],
  gamemode: ['survival', 'creative', 'adventure', 'spectator'],
  'level-type': [
    'minecraft:normal',
    'minecraft:flat',
    'minecraft:large_biomes',
    'minecraft:amplified',
    'minecraft:single_biome_surface',
    'default',
    'flat',
  ],
};

const INT_SCHEMAS = {
  'view-distance': [2, 32],
  'simulation-distance': [3, 32],
  'max-players': [0, 100000],
  'server-port': [1, 65535],
  'rcon.port': [1, 65535],
  'query.port': [1, 65535],
  'spawn-protection': [0, 1000],
  'max-tick-time': [-1, 600000],
  'player-idle-timeout': [0, 10000],
  'rate-limit': [0, 10000],
  'network-compression-threshold': [-1, 65536],
  'entity-broadcast-range-percentage': [10, 1000],
  'max-world-size': [1, 29999984],
  'op-permission-level': [0, 4],
  'function-permission-level': [1, 4],
  'max-chained-neighbor-updates': [-1, 10000000],
};

$('language').value = lang;
document.body.classList.toggle('light', localStorage.theme === 'light');

function t(key) {
  return Object.hasOwn(dict[lang], key) ? dict[lang][key] : key;
}

function updateThemeButtonLabel() {
  const isLight = document.body.classList.contains('light');
  $('theme').textContent = isLight ? t('themeLightLabel') : t('themeDarkLabel');
}

function updateLifecycleButtons() {
  const state = lastStatus?.serverState || (lastStatus?.running ? 'running' : 'stopped');
  const hasJar = Boolean(currentFolderPath && $('jar').value);
  const activeRun = state === 'running' || state === 'starting' || state === 'stopping';
  $('start').disabled = lifecycleBusy || !hasJar || activeRun;
  $('stop').disabled = lifecycleBusy || (state !== 'running' && state !== 'starting');
  $('restart').disabled = lifecycleBusy || !hasJar || (state !== 'running' && state !== 'starting');
  const canCommand = state === 'running' || state === 'starting';
  $('command').disabled = !canCommand;
  $('send').disabled = !canCommand;
}

function applyStateIndicators(state) {
  const labelKey =
    state === 'starting'
      ? 'starting'
      : state === 'running'
      ? 'running'
      : state === 'stopping'
      ? 'stopping'
      : state === 'crashed'
      ? 'crashed'
      : 'stopped';
  const label = t(labelKey);
  $('status').textContent = label;
  $('status').className =
    state === 'running'
      ? 'status-chip running'
      : state === 'starting' || state === 'stopping'
      ? 'status-chip warn'
      : state === 'crashed'
      ? 'status-chip danger'
      : 'status-chip';
  $('statusFooter').textContent = label;
  $('overviewStatus').textContent = label;
  $('railStatus').textContent = label;
  document.querySelectorAll('.status-dot').forEach((dot) => {
    dot.classList.toggle('running', state === 'running');
    dot.classList.toggle('warn', state === 'starting' || state === 'stopping');
    dot.classList.toggle('danger', state === 'crashed');
  });
  updateLifecycleButtons();
}

function translate() {
  document.documentElement.lang = lang;
  for (const [attribute, target] of [
    ['i', 'textContent'],
    ['placeholder', 'placeholder'],
    ['empty', 'data-empty-text'],
    ['aria', 'aria-label'],
    ['title', 'title'],
  ]) {
    document.querySelectorAll(`[data-${attribute}]`).forEach((element) => {
      const value = t(element.dataset[attribute]);
      if (target === 'textContent') element.textContent = value;
      else element.setAttribute(target, value);
    });
  }
  document.querySelectorAll('[data-page]').forEach((button) => {
    const label = button.querySelector('[data-i]');
    if (label) button.setAttribute('aria-label', label.textContent);
  });
  updateThemeButtonLabel();
  updateSelectedIdentity();
  updateConsoleCount();
  syncTypedEditorControls();
  renderPerfCharts();
  if (lastStatus) {
    const state = lastStatus.serverState || (lastStatus.running ? 'running' : 'stopped');
    applyStateIndicators(state);
    $('appmemory').textContent = `${t('appmemory')}: ${Math.round(lastStatus.appMemory / 1048576)} MiB`;
    renderSpark(lastStatus.tickMetrics, lastStatus.running);
    renderSchedule(lastStatus);
  }
}

function message(value, tone = 'info') {
  const bar = $('noticeBar');
  const textEl = $('notice');
  if (!value) {
    textEl.textContent = '';
    bar.hidden = true;
    bar.className = 'notice-bar';
    return;
  }
  textEl.textContent = value;
  bar.className = `notice-bar tone-${tone}`;
  bar.hidden = false;
}

$('noticeClose').onclick = () => message('');

async function run(fn, busyBtn = null) {
  if (busyBtn) {
    busyBtn.disabled = true;
    busyBtn.dataset.runBusy = '1';
    busyBtn.setAttribute('aria-busy', 'true');
  }
  try {
    message('');
    await fn();
  } catch (error) {
    message(`${t('error')} · ${technical(error.message, lang, error.code)}`, 'error');
  } finally {
    if (busyBtn) {
      busyBtn.removeAttribute('aria-busy');
      if (busyBtn.dataset.runBusy === '1') busyBtn.disabled = false;
      delete busyBtn.dataset.runBusy;
    }
  }
}

async function api(action, data = {}) {
  let response;
  try {
    const headers = { 'content-type': 'application/json' };
    if (token) headers['x-vh-token'] = token;
    response = await fetch('/api', {
      method: 'POST',
      headers,
      body: JSON.stringify({ action, data }),
    });
  } catch {
    throw Error(t('sessionError'));
  }
  if (response.status === 403) throw Error(t('sessionError'));
  const payload = await response.json();
  if (payload.error) throw Object.assign(Error(payload.error), { code: payload.code });
  return payload.result;
}

function askConfirm(text, detail = '', dangerous = false) {
  const dialog = $('confirmDialog');
  const msg = $('confirmMessage');
  const detailEl = $('confirmDetail');
  const okBtn = $('confirmOk');
  const cancelBtn = $('confirmCancel');
  msg.textContent = text;
  if (detail) {
    detailEl.textContent = detail;
    detailEl.hidden = false;
  } else {
    detailEl.textContent = '';
    detailEl.hidden = true;
  }
  okBtn.className = dangerous ? 'danger-outline' : 'primary';

  return new Promise((resolve) => {
    const finish = (result) => {
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      dialog.removeEventListener('cancel', onCancel);
      if (dialog.open) dialog.close();
      resolve(result);
    };
    const onOk = () => finish(true);
    const onCancel = () => finish(false);
    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    dialog.addEventListener('cancel', onCancel);
    dialog.showModal();
  });
}

function switchPage(pageName) {
  document.querySelectorAll('[data-page]').forEach((item) => {
    item.classList.toggle('active', item.dataset.page === pageName);
  });
  document.querySelectorAll('[data-view]').forEach((page) => {
    page.hidden = page.dataset.view !== pageName;
  });
  $('main').scrollTop = 0;
}

function createBadge(text, variant = 'subtle') {
  const span = document.createElement('span');
  span.className = `badge ${variant}`;
  span.textContent = text;
  return span;
}

function createKvRow(keyLabel, valueText, mono = false, subText = '') {
  const row = document.createElement('div');
  row.className = 'kv-row';
  const key = document.createElement('span');
  key.className = 'kv-key';
  key.textContent = keyLabel;
  const val = document.createElement('div');
  val.className = mono ? 'kv-val mono' : 'kv-val';
  val.textContent = valueText || t('valueUnknown');
  if (subText) {
    const sub = document.createElement('span');
    sub.className = 'kv-sub';
    sub.textContent = subText;
    val.append(sub);
  }
  row.append(key, val);
  return row;
}

function formatServerType(rawType) {
  if (rawType === 'Unknown') return t('typeUnknown');
  if (rawType === 'Vanilla or unknown') return t('typeVanilla');
  return rawType;
}

function formatCompactPath(fullPath) {
  if (fullPath.length <= 44) return fullPath;
  const sep = fullPath.includes('\\') ? '\\' : '/';
  const parts = fullPath.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 3) return fullPath;
  const head = fullPath.startsWith('\\\\') ? `\\\\${parts[0]}` : parts[0];
  const tail = parts.slice(-2).join(sep);
  return `${head}${sep}…${sep}${tail}`;
}

function updateSelectedIdentity() {
  const nameEl = $('selectedName');
  const badgeEl = $('selectedBadge');
  const pathEl = $('selected');
  const copyBtn = $('copyPath');
  const footerServer = $('footerServer');

  if (!currentFolderPath) {
    nameEl.textContent = t('noServer');
    nameEl.removeAttribute('title');
    badgeEl.hidden = true;
    badgeEl.textContent = '';
    pathEl.textContent = t('selectedServer');
    pathEl.removeAttribute('title');
    copyBtn.hidden = true;
    $('folder').placeholder = t('folder');
    footerServer.textContent = '';
    return;
  }

  const normalized = currentFolderPath.replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  const folderName = parts[parts.length - 1] || currentFolderPath;
  nameEl.textContent = folderName;
  nameEl.title = currentFolderPath;
  pathEl.textContent = formatCompactPath(currentFolderPath);
  pathEl.title = currentFolderPath;
  copyBtn.hidden = false;
  $('folder').placeholder = t('switchFolderPlaceholder');

  if (lastInspection) {
    const platform = formatServerType(lastInspection.type);
    const mcEvidence = lastInspection.environment?.evidence?.find((e) => e.field === 'minecraft' && e.value);
    const badgeText = mcEvidence ? `${platform} · ${mcEvidence.value}` : platform;
    badgeEl.textContent = badgeText;
    badgeEl.className = 'badge accent';
    badgeEl.hidden = false;
    footerServer.textContent = `· ${folderName} (${badgeText})`;
  } else {
    badgeEl.hidden = true;
    footerServer.textContent = `· ${folderName}`;
  }
}

$('copyPath').onclick = () =>
  run(async () => {
    if (currentFolderPath && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(currentFolderPath);
      message(t('pathCopied'), 'success');
    }
  });

function renderOverview(x) {
  const emptyBox = $('overviewEmpty');
  const contentBox = $('overviewContent');
  if (!x) {
    emptyBox.hidden = false;
    contentBox.hidden = true;
    return;
  }
  emptyBox.hidden = true;
  contentBox.hidden = false;

  const platform = formatServerType(x.type);
  $('overviewPlatform').textContent = platform;
  $('serverType').textContent = t('unknown');

  const table = $('overviewTable');
  table.replaceChildren();
  table.append(createKvRow(t('platformLabel'), platform, false));

  const grouped = new Map();
  for (const ev of x.environment?.evidence || []) {
    if (!grouped.has(ev.field)) grouped.set(ev.field, []);
    grouped.get(ev.field).push(ev);
  }
  for (const field of ['minecraft', 'loader', 'java']) {
    const items = grouped.get(field) || [];
    if (!items.length) {
      table.append(createKvRow(t(field), t('valueUnknown')));
      continue;
    }
    const primary = items[0];
    const extraSources = items
      .map((item) =>
        item.value === primary.value ? `(${item.source})` : `${item.value || t('valueUnknown')} (${item.source})`
      )
      .join(' · ');
    table.append(
      createKvRow(
        t(field),
        primary.value || t('valueUnknown'),
        field === 'java' || Boolean(primary.value && primary.value.includes('\\')),
        extraSources
      )
    );
  }

  for (const conflict of x.environment?.conflicts || []) {
    table.append(
      createKvRow(t('evidenceConflict'), `${t(conflict.field)}: ${conflict.values.join(', ')}`, false)
    );
  }

  table.append(
    createKvRow(t('topLevelJars'), x.jars?.length ? x.jars.join(', ') : t('valueUnknown'), Boolean(x.jars?.length))
  );

  const summary = $('overviewSummary');
  summary.replaceChildren();
  const topModsCount = x.items.filter((i) => !i.meta?.nestedIn).length;
  const totalModsCount = x.items.length;
  const modsLabel =
    topModsCount === totalModsCount ? String(totalModsCount) : `${topModsCount} (${totalModsCount})`;
  const possibleCount = x.findings.filter((f) => f.severity === 'possible').length;
  const infoCount = x.findings.length - possibleCount;
  const compatLabel = x.findings.length
    ? `${possibleCount} ${t('possible')} · ${infoCount} ${t('info')}`
    : t('none');

  summary.append(
    createKvRow(t('installedModsCount'), modsLabel, false),
    createKvRow(t('compatibilityCount'), compatLabel, false),
    createKvRow(t('diagnostics'), lastDiagnosis ? `${lastDiagnosis.findings.length}` : t('doctorEmpty'), false)
  );
}

function renderInventory(x) {
  const container = $('inventory');
  const countBadge = $('modsCount');
  container.replaceChildren();
  if (!x) {
    countBadge.hidden = true;
    return;
  }

  const term = modsFilterText.trim().toLowerCase();
  const indexed = x.items
    .map((item, idx) => ({ item, idx }))
    .filter(({ item }) => {
      if (!term) return true;
      const hay = [item.folder, item.file, item.meta?.id, item.meta?.version, item.meta?.nestedIn, item.error]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(term);
    });

  countBadge.textContent = `${indexed.length} / ${x.items.length}`;
  countBadge.hidden = false;

  if (!indexed.length) {
    const emptyNote = document.createElement('div');
    emptyNote.className = 'result-meta';
    emptyNote.textContent = x.items.length ? t('none') : t('modsEmpty');
    container.append(emptyNote);
    return;
  }

  for (const { item } of indexed) {
    const row = document.createElement('div');
    row.className = item.meta?.nestedIn ? 'result-item nested' : 'result-item';

    const head = document.createElement('div');
    head.className = 'result-row-head';

    const titleGroup = document.createElement('div');
    titleGroup.className = 'result-title-group';

    const fileTitle = document.createElement('span');
    fileTitle.className = 'result-title mono';
    fileTitle.textContent = item.meta?.id || `${item.folder}/${item.file}`;
    titleGroup.append(fileTitle);

    if (item.meta?.version) {
      const ver = item.meta.version === 'unknown' ? t('valueUnknown') : item.meta.version;
      titleGroup.append(createBadge(ver, 'subtle'));
    }
    if (item.meta?.loader) {
      titleGroup.append(createBadge(item.meta.loader, 'accent'));
    }
    if (item.meta?.nestedIn) {
      titleGroup.append(createBadge(t('nestedModBadge'), 'subtle'));
    }

    head.append(titleGroup);

    if (item.meta?.sha512 && !item.meta.nestedIn) {
      const lookupResult = document.createElement('div');
      lookupResult.className = 'result-meta';
      lookupResult.hidden = true;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = 'Modrinth SHA-512';
      btn.onclick = () =>
        run(async () => {
          const match = await api('match-hash', { hash: item.meta.sha512 });
          if (match) {
            const summary = [
              match.project,
              match.version,
              match.loaders?.join(', '),
              match.minecraft?.join(', '),
            ]
              .filter(Boolean)
              .join(' · ');
            lookupResult.textContent = `${t('hashMatchLabel')}: ${summary}`;
            lookupResult.hidden = false;
            message(summary, 'success');
          } else {
            lookupResult.textContent = t('noHashMatch');
            lookupResult.hidden = false;
            message(t('noHashMatch'));
          }
        }, btn);
      head.append(btn);
      row.append(head);
      const sub = document.createElement('div');
      sub.className = 'result-meta mono';
      sub.textContent = `${item.folder} / ${item.file}`;
      row.append(sub, lookupResult);
    } else {
      row.append(head);
      const sub = document.createElement('div');
      sub.className = 'result-meta';
      const detail = [`${item.folder} / ${item.file}`];
      if (item.meta?.nestedIn) detail.push(item.meta.nestedIn);
      if (item.error) detail.push(technical(item.error, lang));
      sub.textContent = detail.join(' · ');
      row.append(sub);
    }

    container.append(row);
  }
}

function renderFindings(x) {
  const container = $('findings');
  container.replaceChildren();
  if (!x) return;

  const filtered = x.findings.filter((item) => {
    if (compatFilterMode === 'all') return true;
    if (compatFilterMode === 'possible') return item.severity === 'possible';
    return item.severity !== 'possible';
  });

  if (!filtered.length) {
    const emptyRow = document.createElement('div');
    emptyRow.className = 'result-meta';
    emptyRow.textContent = t('none');
    container.append(emptyRow);
    return;
  }

  for (const item of filtered) {
    const row = document.createElement('div');
    row.className = 'result-item';

    const head = document.createElement('div');
    head.className = 'result-row-head';

    const left = document.createElement('div');
    left.className = 'result-title-group';
    left.append(createBadge(t(item.severity), item.severity === 'possible' ? 'warn' : 'subtle'));

    const subject = [item.mod || item.file, item.dependency].filter(Boolean).join(' → ');
    if (subject) {
      const subjectEl = document.createElement('span');
      subjectEl.className = 'result-title mono';
      subjectEl.textContent = subject;
      left.append(subjectEl);
    }

    if (item.range !== undefined) {
      left.append(createBadge(`${t('requirement')}: ${JSON.stringify(item.range)}`, 'subtle'));
    }
    if (item.version) {
      left.append(createBadge(`${t('observed')}: ${item.version}`, 'subtle'));
    }

    head.append(left);
    row.append(head);

    const desc = document.createElement('div');
    desc.className = 'result-meta';
    desc.textContent = findingText(item, lang);
    row.append(desc);

    if (item.evidence?.length) {
      const ev = document.createElement('div');
      ev.className = 'evidence-box';
      ev.textContent = item.evidence
        .map((e) => `${e.value || t('valueUnknown')} (${e.source})`)
        .join('\n');
      row.append(ev);
    }

    container.append(row);
  }
}

function render(x) {
  lastInspection = x;
  updateSelectedIdentity();
  renderOverview(x);

  const currentJar = $('jar').value;
  $('jar').replaceChildren(
    ...x.jars.map((j) => {
      const option = document.createElement('option');
      option.textContent = j;
      return option;
    })
  );
  if (x.jars.includes(currentJar)) $('jar').value = currentJar;
  $('railJar').textContent = $('jar').value || '—';
  updateLifecycleButtons();

  renderInventory(x);
  renderFindings(x);
}

/* Structured server.properties Browser, Descriptions & Typed Control Sync */
function getPropertyKind(key, value) {
  const cleanKey = (key || '').trim();
  const cleanVal = (value || '').trim().toLowerCase();
  if (BOOLEAN_KEYS.has(cleanKey) || cleanVal === 'true' || cleanVal === 'false') {
    return { kind: 'boolean' };
  }
  if (Object.hasOwn(ENUM_SCHEMAS, cleanKey)) {
    return { kind: 'enum', options: ENUM_SCHEMAS[cleanKey] };
  }
  if (Object.hasOwn(INT_SCHEMAS, cleanKey)) {
    return { kind: 'number', range: INT_SCHEMAS[cleanKey] };
  }
  return { kind: 'string' };
}

function syncTypedEditorControls() {
  const key = $('propertyKey').value;
  const val = $('propertyValue').value;
  const cleanKey = key.trim();
  const spec = getPropertyKind(key, val);
  const badge = $('propTypeBadge');
  const helpEl = $('propHelpText');
  const boolBox = $('propControlBool');
  const enumSel = $('propControlEnum');
  const numInput = $('propControlNum');
  const textInput = $('propertyValue');

  const descriptions = propertyDescriptions[lang] || propertyDescriptions.en;
  if (cleanKey && Object.hasOwn(descriptions, cleanKey)) {
    helpEl.textContent = descriptions[cleanKey];
    helpEl.hidden = false;
  } else {
    helpEl.textContent = '';
    helpEl.hidden = true;
  }

  boolBox.hidden = true;
  enumSel.hidden = true;
  numInput.hidden = true;
  textInput.hidden = false;

  if (!cleanKey) {
    badge.textContent = t('propTypeString');
    return;
  }

  if (spec.kind === 'boolean') {
    badge.textContent = t('propTypeBoolean');
    boolBox.hidden = false;
    textInput.hidden = true;
    const lower = val.trim().toLowerCase();
    boolBox.querySelectorAll('[data-bool-val]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.boolVal === lower);
    });
  } else if (spec.kind === 'enum') {
    badge.textContent = t('propTypeEnum');
    enumSel.hidden = false;
    textInput.hidden = true;
    const opts = [...spec.options];
    if (val && !opts.includes(val)) opts.unshift(val);
    enumSel.replaceChildren(
      ...opts.map((opt) => {
        const option = document.createElement('option');
        option.value = opt;
        option.textContent = opt;
        return option;
      })
    );
    if (val) enumSel.value = val;
  } else if (spec.kind === 'number') {
    badge.textContent = t('propTypeNumber');
    numInput.hidden = false;
    textInput.hidden = true;
    numInput.min = String(spec.range[0]);
    numInput.max = String(spec.range[1]);
    numInput.step = '1';
    numInput.value = val;
  } else {
    badge.textContent = t('propTypeString');
  }
}

$('propControlBool').querySelectorAll('[data-bool-val]').forEach((btn) => {
  btn.addEventListener('click', () => {
    $('propertyValue').value = btn.dataset.boolVal;
    syncTypedEditorControls();
  });
});

$('propControlEnum').addEventListener('change', () => {
  $('propertyValue').value = $('propControlEnum').value;
});

$('propControlNum').addEventListener('input', () => {
  $('propertyValue').value = $('propControlNum').value;
});

$('propertyKey').addEventListener('input', () => {
  syncTypedEditorControls();
  renderPropertiesList();
});

function renderPropertiesList() {
  const container = $('propertiesList');
  container.replaceChildren();
  const term = propFilterText.trim().toLowerCase();
  const activeKey = $('propertyKey').value.trim();

  const visible = propertyEntries.filter(
    (entry) =>
      !term || entry.key.toLowerCase().includes(term) || String(entry.value).toLowerCase().includes(term)
  );

  for (const entry of visible) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = entry.key === activeKey ? 'prop-row active' : 'prop-row';

    const keySpan = document.createElement('span');
    keySpan.className = 'prop-key';
    keySpan.textContent = entry.key;

    const valSpan = document.createElement('span');
    valSpan.className = 'prop-val';
    valSpan.textContent = entry.value === '' ? '""' : entry.value;

    row.append(keySpan, valSpan);
    row.onclick = () => {
      $('propertyKey').value = entry.key;
      $('propertyValue').value = entry.value;
      syncTypedEditorControls();
      renderPropertiesList();
    };
    container.append(row);
  }
}

async function loadProperties() {
  try {
    const res = await api('properties-read');
    propertyEntries = res?.entries || [];
    if (propertyEntries.length && !$('propertyKey').value.trim()) {
      const first = propertyEntries.find((e) => e.key === 'motd') || propertyEntries[0];
      $('propertyKey').value = first.key;
      $('propertyValue').value = first.value;
      syncTypedEditorControls();
    }
    renderPropertiesList();
  } catch {
    propertyEntries = [];
    renderPropertiesList();
  }
}

$('propFilter').addEventListener('input', () => {
  propFilterText = $('propFilter').value;
  renderPropertiesList();
});

async function renderHistory() {
  const entries = await api('property-history');
  const container = $('propertyHistory');
  container.replaceChildren();
  if (!entries.length) {
    const empty = document.createElement('div');
    empty.className = 'result-meta';
    empty.textContent = t('historyEmpty');
    container.append(empty);
    return;
  }

  for (const entry of entries) {
    const row = document.createElement('div');
    row.className = 'result-item';

    const head = document.createElement('div');
    head.className = 'result-row-head';

    const left = document.createElement('div');
    left.className = 'result-title-group';
    const keyEl = document.createElement('span');
    keyEl.className = 'result-title mono';
    keyEl.textContent = entry.key;
    left.append(keyEl);

    if (entry.reverses) {
      left.append(createBadge(t('undoRecorded'), 'accent'));
    }
    const timeEl = document.createElement('span');
    timeEl.className = 'result-meta tabular';
    timeEl.textContent = new Date(entry.at).toLocaleString(lang);
    left.append(timeEl);

    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = t('undoChange');
    button.disabled = !entry.canUndo;
    if (button.disabled) button.title = t('undoUnavailable');
    button.onclick = () =>
      run(async () => {
        if (!(await askConfirm(t('confirmUndo'), entry.key, false))) return;
        const result = await api('property-undo', { id: entry.id, confirmed: true });
        await renderHistory();
        await loadProperties();
        message(result.backup, 'success');
      }, button);

    head.append(left, button);
    row.append(head);
    container.append(row);
  }
}

function renderMaintenance(container, result, action, confirmation, applied = () => container.replaceChildren()) {
  container.replaceChildren();
  if (result.reason) {
    const note = document.createElement('div');
    note.className = 'result-meta';
    note.textContent = t(result.reason);
    container.append(note);
    return;
  }
  const item = document.createElement('div');
  item.className = 'result-item';
  const head = document.createElement('div');
  head.className = 'result-row-head';

  const changeText = `${result.key}: ${result.current} → ${result.proposed}`;
  const label = document.createElement('span');
  label.className = 'result-title mono';
  label.textContent = changeText;

  const apply = document.createElement('button');
  apply.type = 'button';
  apply.className = 'primary';
  apply.textContent = t('tuningApply');
  apply.onclick = () =>
    run(async () => {
      if (!(await askConfirm(t(confirmation), changeText, false))) return;
      const response = await api(action, {
        key: result.key,
        ticket: result.ticket,
        confirmed: true,
      });
      if (response.reason) {
        container.textContent = t(response.reason);
        return;
      }
      applied();
      loadProperties();
      message(response.backup, 'success');
    }, apply);

  head.append(label, apply);
  item.append(head);
  container.append(item);
}

$('tuningPreview').onclick = () =>
  run(
    async () =>
      renderMaintenance($('tuningResults'), await api('tuning-preview'), 'tuning-apply', 'tuningConfirm'),
    $('tuningPreview')
  );

$('repairPreview').onclick = () =>
  run(async () => {
    const repairs = await api('repair-preview');
    const container = $('repairResults');
    container.replaceChildren();
    if (!repairs.length) {
      const note = document.createElement('div');
      note.className = 'result-meta';
      note.textContent = t('repairEmpty');
      container.append(note);
      return;
    }
    for (const repair of repairs) {
      const row = document.createElement('div');
      renderMaintenance(row, repair, 'repair-apply', 'repairConfirm', () => container.replaceChildren());
      container.append(row);
    }
  }, $('repairPreview'));

$('historyRefresh').onclick = () => run(renderHistory, $('historyRefresh'));

$('propertySave').onclick = () =>
  run(async () => {
    const key = $('propertyKey').value;
    const value = $('propertyValue').value;
    if (!(await askConfirm(t('confirmProperty'), `${key} = ${value}`, false))) return;
    const result = await api('property', { key, value });
    await renderHistory();
    await loadProperties();
    message(result.backup, 'success');
  }, $('propertySave'));

document.querySelectorAll('[data-prop-preset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const presetKey = btn.dataset.propPreset;
    const existing = propertyEntries.find((e) => e.key === presetKey);
    $('propertyKey').value = presetKey;
    if (existing) $('propertyValue').value = existing.value;
    syncTypedEditorControls();
    renderPropertiesList();
  });
});

async function openNativePicker(targetId, kind = 'directory') {
  const action = kind === 'file' ? 'choose-file' : 'choose';
  const x = await api(action);
  if (x?.path) $(targetId).value = x.path;
}

$('browse').onclick = () => run(() => openNativePicker('folder', 'directory'), $('browse'));
$('overviewBrowse').onclick = () => run(() => openNativePicker('folder', 'directory'), $('overviewBrowse'));
document.querySelectorAll('[data-browse-target]').forEach((btn) => {
  btn.addEventListener('click', () =>
    run(() => openNativePicker(btn.dataset.browseTarget, btn.dataset.browseKind || 'directory'), btn)
  );
});

$('select').onclick = () =>
  run(async () => {
    const folderPath = $('folder').value;
    const inspection = await api('select', { path: folderPath });
    currentFolderPath = folderPath;
    $('folder').value = '';
    $('propertyHistory').replaceChildren();
    $('tuningResults').replaceChildren();
    $('repairResults').replaceChildren();
    $('propertyKey').value = '';
    $('propertyValue').value = '';
    render(inspection);
    if (lastDiagnosis) renderOverview(inspection);
    renderHistory().catch(() => {});
    loadProperties().catch(() => {});
    refreshStatus().catch(() => {});
  }, $('select'));

$('inspect').onclick = () =>
  run(async () => {
    render(await api('inspect'));
    loadProperties().catch(() => {});
  }, $('inspect'));

function renderDoctor(report) {
  lastDiagnosis = report;
  const container = $('diagnostics');
  container.replaceChildren();
  if (!report.findings.length) {
    const empty = document.createElement('div');
    empty.className = 'result-meta';
    empty.textContent = t('none');
    container.append(empty);
    if (lastInspection) renderOverview(lastInspection);
    return;
  }

  for (const item of report.findings) {
    const [cause, solution] = diagnosis(item, lang);
    const block = document.createElement('div');
    block.className = 'result-item';

    const head = document.createElement('div');
    head.className = 'result-row-head';
    const group = document.createElement('div');
    group.className = 'result-title-group';

    const badgeTone = item.confidence === 'high' ? 'danger' : item.confidence === 'medium' ? 'warn' : 'subtle';
    group.append(createBadge(`${t('confidence')}: ${t(item.confidence)}`, badgeTone));

    const title = document.createElement('span');
    title.className = 'result-title';
    title.textContent = cause;
    group.append(title);
    head.append(group);
    block.append(head);

    const next = document.createElement('div');
    next.className = 'result-meta';
    next.textContent = `${t('nextStep')}: ${solution}`;
    block.append(next);

    if (item.evidence?.length) {
      const box = document.createElement('pre');
      box.className = 'evidence-box';
      box.textContent = item.evidence.map((e) => `${t('line')} ${e.line}: ${e.text}`).join('\n');
      block.append(box);
    }

    container.append(block);
  }

  if (lastInspection) renderOverview(lastInspection);
}

$('analyze').onclick = () => run(async () => renderDoctor(await api('analyze')), $('analyze'));
$('analyzefile').onclick = () =>
  run(async () => renderDoctor(await api('analyze-file', { path: $('logpath').value })), $('analyzefile'));

$('jar').onchange = () => {
  $('railJar').textContent = $('jar').value || '—';
  updateLifecycleButtons();
};

$('start').onclick = () =>
  run(async () => {
    lifecycleBusy = true;
    updateLifecycleButtons();
    try {
      await api('start', { jar: $('jar').value });
      applyStateIndicators('starting');
      await refreshStatus();
    } finally {
      lifecycleBusy = false;
      updateLifecycleButtons();
    }
  });

$('restart').onclick = () =>
  run(async () => {
    if (!(await askConfirm(t('confirmRestart'), $('jar').value || '', true))) return;
    lifecycleBusy = true;
    updateLifecycleButtons();
    applyStateIndicators('stopping');
    try {
      await api('restart', { jar: $('jar').value });
      applyStateIndicators('starting');
      await refreshStatus();
    } finally {
      lifecycleBusy = false;
      updateLifecycleButtons();
    }
  });

$('stop').onclick = () =>
  run(async () => {
    if (!(await askConfirm(t('confirmStop'), '', true))) return;
    lifecycleBusy = true;
    updateLifecycleButtons();
    try {
      await api('stop');
      applyStateIndicators('stopping');
      await refreshStatus();
    } finally {
      lifecycleBusy = false;
      updateLifecycleButtons();
    }
  });

async function submitCommand() {
  const cmd = $('command').value;
  if (!cmd.trim()) return;
  await api('command', { command: cmd });
  if (commandHistory[commandHistory.length - 1] !== cmd) {
    commandHistory.push(cmd);
    if (commandHistory.length > 50) commandHistory.shift();
  }
  historyCursor = -1;
  $('command').value = '';
}

$('send').onclick = () => run(submitCommand);
$('command').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    run(submitCommand);
  } else if (event.key === 'ArrowUp') {
    if (!commandHistory.length) return;
    event.preventDefault();
    historyCursor = historyCursor < 0 ? commandHistory.length - 1 : Math.max(0, historyCursor - 1);
    $('command').value = commandHistory[historyCursor];
  } else if (event.key === 'ArrowDown') {
    if (historyCursor < 0) return;
    event.preventDefault();
    historyCursor += 1;
    if (historyCursor >= commandHistory.length) {
      historyCursor = -1;
      $('command').value = '';
    } else {
      $('command').value = commandHistory[historyCursor];
    }
  }
});

function updateConsoleCount() {
  const visible = Math.max(0, allConsoleLines.length - consoleOffset);
  $('consoleCount').textContent = `${visible} ${t('consoleLinesLabel')}`;
}

function classifyLogLine(line) {
  if (/\[[^\]]*\/(?:ERROR|FATAL)\]|Exception|Caused by:|Unexpected server exit|Launch error:/i.test(line)) {
    return 'log-line log-error';
  }
  if (/\[[^\]]*\/WARN\]|\bWARN\b/i.test(line)) {
    return 'log-line log-warn';
  }
  if (/\[[^\]]*\/INFO\]|\bINFO\b/i.test(line)) {
    return 'log-line log-info';
  }
  return 'log-line';
}

function renderConsoleLines() {
  const slice = allConsoleLines.slice(consoleOffset);
  const el = $('console');
  const translated = slice.map((line) => technical(line, lang));
  const nextKey = translated.join('\n');
  if (nextKey !== lastRenderedConsole) {
    lastRenderedConsole = nextKey;
    el.replaceChildren(
      ...translated.map((text) => {
        const div = document.createElement('div');
        div.className = classifyLogLine(text);
        div.textContent = text;
        return div;
      })
    );
    if ($('consoleFollow').checked) el.scrollTop = el.scrollHeight;
  }
  updateConsoleCount();
}

$('consoleClear').onclick = () => {
  consoleOffset = allConsoleLines.length;
  renderConsoleLines();
};

$('consoleCopy').onclick = () =>
  run(async () => {
    const content = lastRenderedConsole;
    if (content && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(content);
      message(t('consoleCopied'), 'success');
    }
  });

$('backup').onclick = () =>
  run(async () => {
    const res = await api('backup', { destination: $('destination').value });
    message(res.path, 'success');
  }, $('backup'));

$('restore').onclick = () =>
  run(async () => {
    const res = await api('restore', {
      source: $('source').value,
      destination: $('destination').value,
    });
    message(res.path, 'success');
  }, $('restore'));

function renderModrinthResults(items, mode) {
  const container = $('results');
  container.replaceChildren();
  if (!items.length) {
    const note = document.createElement('div');
    note.className = 'result-meta';
    note.textContent = t('none');
    container.append(note);
    return;
  }

  for (const item of items) {
    const row = document.createElement('div');
    row.className = 'result-item';
    const head = document.createElement('div');
    head.className = 'result-row-head';
    const group = document.createElement('div');
    group.className = 'result-title-group';

    if (mode === 'versions') {
      const ver = document.createElement('span');
      ver.className = 'result-title mono';
      ver.textContent = item.version;
      group.append(ver, createBadge(item.loader, 'accent'), createBadge(item.minecraft, 'subtle'));
      head.append(group);
      row.append(head);
      const url = document.createElement('div');
      url.className = 'result-meta mono';
      url.textContent = item.projectUrl;
      row.append(url);
    } else {
      const title = document.createElement('span');
      title.className = 'result-title';
      title.textContent = item.title;
      group.append(title, createBadge(item.project_type, 'subtle'));
      head.append(group);
      row.append(head);
      const desc = document.createElement('div');
      desc.className = 'result-meta';
      desc.textContent = item.description;
      row.append(desc);
    }
    container.append(row);
  }
}

$('versions').onclick = () =>
  run(async () => {
    const listItems = await api('versions', {
      project: $('query').value,
      loader: $('loader').value,
      minecraft: $('mcversion').value,
    });
    renderModrinthResults(listItems, 'versions');
  }, $('versions'));

$('search').onclick = () =>
  run(async () => {
    const listItems = await api('search', { query: $('query').value });
    renderModrinthResults(listItems, 'search');
  }, $('search'));

$('modsFilter').addEventListener('input', () => {
  modsFilterText = $('modsFilter').value;
  if (lastInspection) renderInventory(lastInspection);
});

document.querySelectorAll('[data-compat-filter]').forEach((btn) => {
  btn.addEventListener('click', () => {
    compatFilterMode = btn.dataset.compatFilter;
    document.querySelectorAll('[data-compat-filter]').forEach((other) => {
      other.classList.toggle('active', other === btn);
    });
    if (lastInspection) renderFindings(lastInspection);
  });
});

/* Lightweight Honest Performance SVG Charts with Time & Y-Value Axes */
function svgEl(tag, attrs = {}, text = null) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (text !== null) el.textContent = text;
  return el;
}

function buildChartAxes(svg, maxLabel, midLabel, minLabel, spanSeconds) {
  svg.replaceChildren();
  const left = 40;
  const right = 352;
  const top = 12;
  const mid = 50;
  const bottom = 88;
  for (const y of [top, mid, bottom]) {
    svg.append(svgEl('line', { x1: left, y1: y, x2: right, y2: y, class: 'chart-gridline' }));
  }
  svg.append(svgEl('text', { x: 4, y: top + 3, class: 'chart-axis-text' }, maxLabel));
  svg.append(svgEl('text', { x: 4, y: mid + 3, class: 'chart-axis-text' }, midLabel));
  svg.append(svgEl('text', { x: 4, y: bottom + 3, class: 'chart-axis-text' }, minLabel));

  const startLabel = `-${Math.max(1, spanSeconds)}s`;
  const halfLabel = `-${Math.max(1, Math.round(spanSeconds / 2))}s`;
  svg.append(svgEl('text', { x: left, y: 105, class: 'chart-axis-text' }, startLabel));
  svg.append(svgEl('text', { x: (left + right) / 2, y: 105, class: 'chart-axis-text mid' }, halfLabel));
  svg.append(svgEl('text', { x: right, y: 105, class: 'chart-axis-text end' }, t('nowLabel')));
}

function seriesPoints(values, maxVal = 100) {
  const left = 40;
  const width = 312;
  const top = 12;
  const bottom = 88;
  const stepX = values.length > 1 ? width / (values.length - 1) : width;
  const segments = [];
  let current = [];
  values.forEach((v, idx) => {
    if (v == null || !Number.isFinite(v)) {
      if (current.length) {
        segments.push(current);
        current = [];
      }
      return;
    }
    const clamped = Math.min(maxVal, Math.max(0, v));
    const x = Math.round((left + idx * stepX) * 10) / 10;
    const y = Math.round((bottom - (clamped / maxVal) * (bottom - top)) * 10) / 10;
    current.push([x, y]);
  });
  if (current.length) segments.push(current);
  return segments;
}

function renderPerfCharts() {
  const cpuSvg = $('cpuChart');
  const cpuEmpty = $('cpuChartEmpty');
  const cpuFoot = $('cpuChartFoot');
  const ramSvg = $('ramChart');
  const ramEmpty = $('ramChartEmpty');
  const ramFoot = $('ramChartFoot');
  const srvRamSvg = $('serverRamChart');
  const srvRamEmpty = $('serverRamChartEmpty');
  const srvRamFoot = $('serverRamChartFoot');

  if (perfHistory.length < 2) {
    cpuSvg.setAttribute('hidden', '');
    cpuEmpty.hidden = false;
    ramSvg.setAttribute('hidden', '');
    ramEmpty.hidden = false;
    srvRamSvg.setAttribute('hidden', '');
    srvRamEmpty.hidden = false;
    cpuFoot.textContent = `${perfHistory.length} ${t('perfSamplesUnit')}`;
    ramFoot.textContent = `${perfHistory.length} ${t('perfSamplesUnit')}`;
    srvRamFoot.textContent = t('perfNoServerMetric');
    return;
  }

  const firstAt = perfHistory[0].at;
  const last = perfHistory[perfHistory.length - 1];
  const spanSeconds = Math.round((last.at - firstAt) / 1000);

  // 1. CPU Chart (%)
  cpuSvg.removeAttribute('hidden');
  cpuEmpty.hidden = true;
  buildChartAxes(cpuSvg, '100%', '50%', '0%', spanSeconds);
  for (const seg of seriesPoints(perfHistory.map((s) => s.hostCpu), 100)) {
    if (seg.length >= 2) {
      cpuSvg.append(svgEl('polyline', { points: seg.map(([x, y]) => `${x},${y}`).join(' '), class: 'chart-line-host' }));
    }
  }
  const serverCpuSegs = seriesPoints(perfHistory.map((s) => s.procCpu), 100);
  for (const seg of serverCpuSegs) {
    if (seg.length >= 2) {
      const areaPts = `${seg[0][0]},88 ${seg.map(([x, y]) => `${x},${y}`).join(' ')} ${seg[seg.length - 1][0]},88`;
      cpuSvg.append(svgEl('polygon', { points: areaPts, class: 'chart-area-server' }));
      cpuSvg.append(svgEl('polyline', { points: seg.map(([x, y]) => `${x},${y}`).join(' '), class: 'chart-line-server' }));
    }
  }
  const hasServerCpu = perfHistory.some((s) => s.procCpu != null);
  cpuFoot.textContent = hasServerCpu
    ? `${t('perfLegendServer')}: ${last.procCpu != null ? `${Math.round(last.procCpu)}%` : '—'} · ${t('perfLegendHost')}: ${last.hostCpu}% (${perfHistory.length} ${t('perfSamplesUnit')})`
    : `${t('perfNoServerMetric')} · ${t('perfLegendHost')}: ${last.hostCpu}% (${perfHistory.length} ${t('perfSamplesUnit')})`;

  // 2. Host RAM Chart (%)
  ramSvg.removeAttribute('hidden');
  ramEmpty.hidden = true;
  buildChartAxes(ramSvg, '100%', '50%', '0%', spanSeconds);
  for (const seg of seriesPoints(perfHistory.map((s) => s.hostRam), 100)) {
    if (seg.length >= 2) {
      ramSvg.append(svgEl('polyline', { points: seg.map(([x, y]) => `${x},${y}`).join(' '), class: 'chart-line-host' }));
    }
  }
  ramFoot.textContent = `${t('systemRam')}: ${last.hostRam}% (${perfHistory.length} ${t('perfSamplesUnit')})`;

  // 3. Dedicated Managed Server RAM History (MiB, real samples only)
  const validSrvRam = perfHistory.map((s) => s.procRamMiB).filter((v) => v != null && Number.isFinite(v));
  if (validSrvRam.length >= 2) {
    srvRamSvg.removeAttribute('hidden');
    srvRamEmpty.hidden = true;
    const peak = Math.max(...validSrvRam);
    const axisMax = Math.max(128, Math.ceil((peak * 1.15) / 64) * 64);
    buildChartAxes(srvRamSvg, `${axisMax}`, `${Math.round(axisMax / 2)}`, '0', spanSeconds);
    for (const seg of seriesPoints(perfHistory.map((s) => s.procRamMiB), axisMax)) {
      if (seg.length >= 2) {
        const areaPts = `${seg[0][0]},88 ${seg.map(([x, y]) => `${x},${y}`).join(' ')} ${seg[seg.length - 1][0]},88`;
        srvRamSvg.append(svgEl('polygon', { points: areaPts, class: 'chart-area-server' }));
        srvRamSvg.append(svgEl('polyline', { points: seg.map(([x, y]) => `${x},${y}`).join(' '), class: 'chart-line-server' }));
      }
    }
    srvRamFoot.textContent =
      last.procRamMiB != null
        ? `${t('serverRam')}: ${last.procRamMiB} MiB (${validSrvRam.length} ${t('perfSamplesUnit')})`
        : `${t('perfNoServerMetric')} · peak ${peak} MiB`;
  } else {
    srvRamSvg.setAttribute('hidden', '');
    srvRamEmpty.hidden = false;
    srvRamFoot.textContent = last.procRamMiB != null ? `${t('serverRam')}: ${last.procRamMiB} MiB` : t('perfNoServerMetric');
  }
}

function renderSpark(sample, running) {
  const number = new Intl.NumberFormat(lang, { maximumFractionDigits: 2 });
  for (const [id, key] of [
    ['sparkTps', 'tps1m'],
    ['sparkMedian', 'medianMspt1m'],
    ['sparkP95', 'p95Mspt1m'],
  ]) {
    $(id).textContent = sample?.[key] == null ? '—' : number.format(sample[key]);
  }
  delete $('sparkMeasure').dataset.runBusy;
  $('sparkMeasure').disabled = !running || sample?.status === 'sampling';
  $('sparkState').textContent =
    sample?.status === 'sampling'
      ? t('sparkWaiting')
      : sample?.status === 'unavailable'
      ? t('sparkMissing')
      : sample?.measuredAt
      ? `spark · ${new Date(sample.measuredAt).toLocaleTimeString(lang)}`
      : t('sparkHint');
}

$('sparkMeasure').onclick = () =>
  run(async () => {
    await api('spark-measure');
    renderSpark({ status: 'sampling' }, true);
  }, $('sparkMeasure'));

async function refreshOllamaModels() {
  const statusEl = $('ollamaStatus');
  const listEl = $('ollamaModels');
  const res = await api('ollama-models').catch(() => ({ available: false, models: [] }));
  if (!res.available) {
    statusEl.textContent = t('ollamaUnavailable');
    statusEl.hidden = false;
    listEl.replaceChildren();
    listEl.hidden = true;
    return;
  }
  statusEl.textContent = res.models.length ? `${t('ollamaDetected')}: ${res.models.length}` : t('ollamaUnavailable');
  statusEl.hidden = false;
  listEl.replaceChildren();
  if (res.models.length) {
    for (const model of res.models) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip-btn';
      btn.textContent = model;
      btn.onclick = () => {
        $('aiModel').value = model;
      };
      listEl.append(btn);
    }
    listEl.hidden = false;
  } else {
    listEl.hidden = true;
  }
}

$('ollamaRefresh').onclick = () => run(refreshOllamaModels, $('ollamaRefresh'));
$('aiEnabled').onchange = () => {
  const checked = $('aiEnabled').checked;
  $('aiFields').disabled = !checked;
  if (checked) refreshOllamaModels();
};

$('aiForm').onsubmit = (event) => {
  event.preventDefault();
  if (!$('aiEnabled').checked || $('aiSend').disabled) return;
  run(async () => {
    $('aiAnswer').textContent = '';
    $('aiAnswer').hidden = true;
    $('aiWait').textContent = t('aiWait');
    $('aiSend').disabled = true;
    try {
      const response = await api('ai-advice', {
        enabled: true,
        model: $('aiModel').value.trim(),
        prompt: $('aiPrompt').value,
        language: lang,
      });
      if ($('aiEnabled').checked) {
        $('aiAnswer').textContent = response.answer;
        $('aiAnswer').hidden = false;
      }
    } finally {
      $('aiWait').textContent = '';
      $('aiSend').disabled = false;
    }
  });
};

function runRemote(action, operation) {
  return run(async () => {
    const data = {
      host: $('sshHost').value.trim(),
      user: $('sshUser').value.trim(),
      port: $('sshPort').valueAsNumber,
      knownHostsFile: $('sshKnownHosts').value,
      identityFile: $('sshIdentity').value,
      remotePath: $('remotePath').value,
      localPath: $('remoteLocalPath').value,
      service: $('service').value.trim(),
      operation,
    };
    if (action !== 'remote-list' && operation !== 'status') {
      const target = `${data.user}@${data.host}:${data.port}`;
      const detail = operation ? `${t(operation)} · ${data.service}` : `${data.remotePath} · ${data.localPath}`;
      if (
        !(await askConfirm(
          t('remoteConfirm'),
          `${target}\n${detail}`,
          operation === 'stop' || operation === 'restart'
        ))
      ) {
        return;
      }
      data.confirmed = true;
    }
    $('remoteOutput').textContent = '';
    $('remoteOutput').hidden = true;
    const result = await api(action, data);
    $('remoteOutput').textContent = result.output || result.path || t('remoteDone');
    $('remoteOutput').hidden = false;
  });
}

$('remoteList').onclick = () => runRemote('remote-list');
$('remoteDownload').onclick = () => runRemote('remote-download');
$('remoteUpload').onclick = () => runRemote('remote-upload');
for (const operation of ['status', 'start', 'stop', 'restart']) {
  const id = `remote${operation[0].toUpperCase()}${operation.slice(1)}`;
  $(id).onclick = () => runRemote('remote-service', operation);
}

function renderSchedule(status) {
  const plan = status.backupSchedule;
  if (scheduleFolder !== status.selected) {
    scheduleFolder = status.selected;
    $('scheduleDestination').value = plan?.destination ?? '';
    $('scheduleMinutes').value = plan?.minutes ?? 1440;
    $('scheduleManaged').checked = Boolean(plan?.active);
  }
  $('scheduleSave').disabled = !status.selected;
  delete $('scheduleDisable').dataset.runBusy;
  $('scheduleDisable').disabled = !plan?.active;

  const container = $('scheduleState');
  container.replaceChildren();
  const rows = [];
  if (plan?.active) {
    rows.push(
      status.backupDeferred
        ? t('scheduleDeferred')
        : `${t('scheduleNext')}: ${new Date(plan.nextAt).toLocaleString(lang)}`
    );
  } else {
    rows.push(t('scheduleOff'));
  }
  if (plan?.lastBackup) rows.push(`${t('scheduleLast')}: ${plan.lastBackup}`);
  if (plan?.error) rows.push(`${t('error')}: ${technical(plan.error, lang)}`);

  for (const text of rows) {
    const row = document.createElement('div');
    row.className = 'result-meta';
    row.textContent = text;
    container.append(row);
  }
}

$('scheduleForm').onsubmit = (event) => {
  event.preventDefault();
  run(async () => {
    const backupSchedule = await api('schedule-save', {
      destination: $('scheduleDestination').value,
      minutes: $('scheduleMinutes').valueAsNumber,
      managedOnly: $('scheduleManaged').checked,
    });
    renderSchedule({ selected: scheduleFolder, backupSchedule });
  });
};

$('scheduleDisable').onclick = () =>
  run(async () => {
    await api('schedule-disable');
    $('scheduleManaged').checked = false;
    renderSchedule({ selected: scheduleFolder });
  }, $('scheduleDisable'));

function setPercentBar(id, percent) {
  const el = $(id);
  if (!el) return;
  const clamped = Number.isFinite(percent) ? Math.min(100, Math.max(0, Math.round(percent))) : 0;
  el.style.setProperty('--pct', `${clamped}%`);
}

async function refreshStatus() {
  try {
    const s = await api('status');
    lastStatus = s;
    renderSpark(s.tickMetrics, s.running);
    renderSchedule(s);

    const state = s.serverState || (s.running ? 'running' : 'stopped');
    applyStateIndicators(state);

    const hostCpu = s.usage.cpu;
    const hostRam = s.usage.ram;
    const procCpuPct = s.processUsage ? Math.min(100, Math.round(s.processUsage.cpu)) : null;
    const procRamNum = s.processUsage ? Math.round(s.processUsage.memory / 1048576) : null;
    const procRamMiB = procRamNum !== null ? `${procRamNum} MiB` : '—';

    $('cpu').textContent = `${hostCpu}%`;
    $('ram').textContent = `${hostRam}%`;
    $('processCpu').textContent = s.processUsage ? `${Math.round(s.processUsage.cpu)}%` : '—';
    $('processRam').textContent = procRamMiB;
    $('overviewCpu').textContent = $('processCpu').textContent;
    $('overviewRam').textContent = procRamMiB;
    $('railCpu').textContent = $('processCpu').textContent;
    $('railRam').textContent = procRamMiB;
    $('railHostCpu').textContent = `${hostCpu}%`;
    $('railHostRam').textContent = `${hostRam}%`;

    setPercentBar('railCpuBar', procCpuPct ?? 0);
    setPercentBar('perfCpuBar', procCpuPct ?? 0);
    setPercentBar('railHostCpuBar', hostCpu);
    setPercentBar('hostCpuBar', hostCpu);
    setPercentBar('railHostRamBar', hostRam);
    setPercentBar('hostRamBar', hostRam);

    perfHistory.push({
      at: Date.now(),
      hostCpu,
      hostRam,
      procCpu: s.processUsage ? s.processUsage.cpu : null,
      procRamMiB: procRamNum,
      running: s.running,
    });
    if (perfHistory.length > MAX_PERF_SAMPLES) perfHistory.shift();
    renderPerfCharts();

    const appMiB = `${Math.round(s.appMemory / 1048576)} MiB`;
    $('appmemory').textContent = `${t('appmemory')}: ${appMiB}`;
    $('footerBackend').textContent = appMiB;

    if (Array.isArray(s.lines)) {
      if (s.lines.length < consoleOffset) consoleOffset = 0;
      allConsoleLines = s.lines;
      renderConsoleLines();
    }
  } catch {
    // Keep polling softly if backend is momentarily busy
  }
}

async function poll() {
  await refreshStatus();
  setTimeout(poll, 3000);
}

$('language').onchange = () => {
  lang = $('language').value;
  localStorage.lang = lang;
  translate();
  api('language', { language: lang }).catch(() => {});
  if (lastInspection) render(lastInspection);
  if (lastDiagnosis) renderDoctor(lastDiagnosis);
  if ($('propertyHistory').textContent) run(renderHistory);
};

$('theme').onclick = () => {
  document.body.classList.toggle('light');
  localStorage.theme = document.body.classList.contains('light') ? 'light' : 'dark';
  updateThemeButtonLabel();
};

for (const button of document.querySelectorAll('[data-page]')) {
  button.addEventListener('click', () => switchPage(button.dataset.page));
}

document.querySelectorAll('[data-jump]').forEach((btn) => {
  btn.addEventListener('click', () => switchPage(btn.dataset.jump));
});

$('collapse').onclick = () => {
  const collapsed = $('shell').classList.toggle('collapsed');
  $('collapse').setAttribute('aria-expanded', String(!collapsed));
};

translate();
api('language', { language: lang }).catch(() => {});
poll();
