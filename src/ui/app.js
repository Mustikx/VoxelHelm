import { dict, propertyDescriptions } from './strings.js';
import { technical, diagnosis, findingText } from './translation.js';
import { initV2Views } from './v2-views.js';

const $ = (id) => document.getElementById(id);
const SVG_NS = 'http://www.w3.org/2000/svg';
const continuesProperty = /(?<!\\)(?:\\\\)*\\$/;

let token = '';
let lang =
  typeof localStorage !== 'undefined' && Object.hasOwn(dict, localStorage.lang) ? localStorage.lang : 'tr';
let lastInspection = null;
let lastDiagnosis = null;
let lastStatus = null;
let currentFolderPath = '';
let selectionVersion = 0, clearSelectedState = () => {};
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
let pollTimer = null;

export const DEFAULT_PROPERTY_SCHEMA = Object.freeze({
  booleanKeys: new Set([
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
  ]),
  enumValues: Object.freeze({
    difficulty: Object.freeze(['peaceful', 'easy', 'normal', 'hard', '0', '1', '2', '3']),
    gamemode: Object.freeze(['survival', 'creative', 'adventure', 'spectator', '0', '1', '2', '3']),
  }),
  intRanges: Object.freeze({
    'view-distance': Object.freeze([2, 32]),
    'simulation-distance': Object.freeze([3, 32]),
    'max-players': Object.freeze([0, 100000]),
    'server-port': Object.freeze([1, 65535]),
    'rcon.port': Object.freeze([1, 65535]),
    'query.port': Object.freeze([1, 65535]),
    'spawn-protection': Object.freeze([0, 1000]),
    'max-tick-time': Object.freeze([-1, 600000]),
    'player-idle-timeout': Object.freeze([0, 10000]),
    'rate-limit': Object.freeze([0, 10000]),
    'network-compression-threshold': Object.freeze([-1, 65536]),
    'entity-broadcast-range-percentage': Object.freeze([10, 1000]),
    'max-world-size': Object.freeze([1, 29999984]),
    'op-permission-level': Object.freeze([0, 4]),
    'function-permission-level': Object.freeze([1, 4]),
    'max-chained-neighbor-updates': Object.freeze([-1, 10000000]),
  }),
});

export function normalizePropertySchema(raw) {
  if (!raw || typeof raw !== 'object') {
    return {
      booleanKeys: new Set(DEFAULT_PROPERTY_SCHEMA.booleanKeys),
      enumValues: Object.fromEntries(
        Object.entries(DEFAULT_PROPERTY_SCHEMA.enumValues).map(([k, v]) => [k, [...v]])
      ),
      intRanges: Object.fromEntries(
        Object.entries(DEFAULT_PROPERTY_SCHEMA.intRanges).map(([k, v]) => [k, [...v]])
      ),
    };
  }
  const booleanKeys = raw.booleanKeys
    ? new Set(Array.isArray(raw.booleanKeys) ? raw.booleanKeys : [...raw.booleanKeys])
    : new Set(DEFAULT_PROPERTY_SCHEMA.booleanKeys);
  const enumValues =
    raw.enumValues && typeof raw.enumValues === 'object'
      ? Object.fromEntries(
          Object.entries(raw.enumValues).map(([k, v]) => [k, Array.isArray(v) ? [...v] : []])
        )
      : Object.fromEntries(
          Object.entries(DEFAULT_PROPERTY_SCHEMA.enumValues).map(([k, v]) => [k, [...v]])
        );
  const intRanges =
    raw.intRanges && typeof raw.intRanges === 'object'
      ? Object.fromEntries(
          Object.entries(raw.intRanges).map(([k, v]) => [
            k,
            Array.isArray(v) && v.length >= 2 ? [Number(v[0]), Number(v[1])] : [0, 0],
          ])
        )
      : Object.fromEntries(
          Object.entries(DEFAULT_PROPERTY_SCHEMA.intRanges).map(([k, v]) => [k, [...v]])
        );
  return { booleanKeys, enumValues, intRanges };
}

let activeSchema = normalizePropertySchema(null);

export function getActivePropertySchema() {
  return activeSchema;
}

export function setActivePropertySchema(raw) {
  activeSchema = normalizePropertySchema(raw);
  if (typeof document !== 'undefined' && $('propertyKey')) {
    syncTypedEditorControls();
  }
  return activeSchema;
}

function t(key, language = lang) {
  const table = dict[language] || dict.en;
  return Object.hasOwn(table, key) ? table[key] : key;
}

export function getPropertyKind(key, _value, schema = activeSchema) {
  const cleanKey = (key || '').trim();
  if (schema.booleanKeys.has(cleanKey)) {
    return { kind: 'boolean' };
  }
  if (Object.hasOwn(schema.enumValues, cleanKey)) {
    return { kind: 'enum', options: schema.enumValues[cleanKey] };
  }
  if (Object.hasOwn(schema.intRanges, cleanKey)) {
    return { kind: 'number', range: schema.intRanges[cleanKey] };
  }
  return { kind: 'string' };
}

export function validatePropertyValueClient(key, value, schema = activeSchema) {
  if (
    typeof key !== 'string' ||
    !/^[A-Za-z0-9_.-]+$/.test(key) ||
    typeof value !== 'string' ||
    value.length > 4096 ||
    /[\0\r\n]/.test(value) ||
    continuesProperty.test(value)
  ) {
    throw Error('Invalid property key or value');
  }

  if (schema.booleanKeys.has(key)) {
    if (value !== 'true' && value !== 'false') throw Error('Invalid boolean property value');
  } else if (Object.hasOwn(schema.enumValues, key)) {
    if (!schema.enumValues[key].includes(value)) throw Error('Invalid choice property value');
  } else if (Object.hasOwn(schema.intRanges, key)) {
    const [min, max] = schema.intRanges[key];
    if (!/^-?\d+$/.test(value)) throw Error('Invalid integer property value');
    const num = Number(value);
    if (!Number.isSafeInteger(num) || num < min || num > max) {
      throw Error('Integer property value is outside supported range');
    }
  }
}

export function formatFailureMessage(failureCode, language = lang) {
  if (!failureCode) return '';
  const map = {
    'eula-not-accepted': 'failureEula',
    'port-in-use': 'failurePort',
    'bad-java': 'failureJava',
    'corrupt-jar': 'failureCorruptJar',
    'folder-locked': 'failureLocked',
    'launch-error': 'failureLaunch',
    'unexpected-exit': 'failureUnexpected',
  };
  if (Object.hasOwn(map, failureCode)) {
    return t(map[failureCode], language);
  }
  return technical(String(failureCode), language);
}

export function formatBackupWarnings(warnings, language = lang) {
  const list = Array.isArray(warnings) ? warnings : warnings ? [warnings] : [];
  const out = [];
  for (const item of list) {
    const code = item && typeof item === 'object' ? item.code : null;
    const rawMsg = item && typeof item === 'object' ? item.message || '' : String(item || '');
    if (code === 'live-server-warning' || /session\.lock|live backup/i.test(rawMsg)) {
      out.push(t('backupLiveWarning', language));
    } else if (code === 'legacy-unverified-backup' || /legacy backup has no integrity manifest/i.test(rawMsg)) {
      out.push(t('backupLegacyWarning', language));
    } else if (rawMsg) {
      out.push(technical(rawMsg, language));
    }
  }
  return out;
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
  const forceStopBtn = $('forceStop');
  if (forceStopBtn) {
    forceStopBtn.hidden = !activeRun;
    forceStopBtn.disabled = lifecycleBusy || !activeRun;
  }
  const canCommand = state === 'running' || state === 'starting';
  $('command').disabled = !canCommand;
  $('send').disabled = !canCommand;
}

function applyStateIndicators(state, lastFailureCode = lastStatus?.lastFailureCode || null) {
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

  const failureText = formatFailureMessage(lastFailureCode, lang);
  const failureEl = $('lifecycleFailure');
  if (failureEl) {
    failureEl.textContent = failureText;
    failureEl.hidden = !failureText;
  }
  const railFailureItem = $('railFailureItem');
  const railFailure = $('railFailure');
  if (railFailureItem && railFailure) {
    railFailure.textContent = failureText || '—';
    railFailureItem.hidden = !failureText;
  }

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
    applyStateIndicators(state, lastStatus.lastFailureCode || null);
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
    helpEl.textContent = cleanKey === 'level-type' ? `${descriptions[cleanKey]} ${t('levelTypeHint')}` : descriptions[cleanKey];
    helpEl.hidden = false;
  } else if (cleanKey === 'level-type') {
    helpEl.textContent = t('levelTypeHint');
    helpEl.hidden = false;
  } else {
    helpEl.textContent = '';
    helpEl.hidden = true;
  }

  boolBox.hidden = true;
  enumSel.hidden = true;
  numInput.hidden = true;
  textInput.hidden = false;
  if (cleanKey === 'level-type') {
    textInput.setAttribute('list', 'levelTypePresets');
  } else {
    textInput.removeAttribute('list');
  }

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
    if (res?.schema) {
      setActivePropertySchema(res.schema);
    } else {
      const schemaRes = await api('properties-schema').catch(() => null);
      if (schemaRes && (schemaRes.booleanKeys || schemaRes.enumValues || schemaRes.intRanges || schemaRes.schema)) {
        setActivePropertySchema(schemaRes.schema || schemaRes);
      }
    }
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

async function openNativePicker(targetId, kind = 'directory') {
  const action = kind === 'file' ? 'choose-file' : 'choose';
  const x = await api(action);
  if (x?.path) $(targetId).value = x.path;
}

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

function renderBackupWarnings(warnings) {
  const container = $('backupWarnings');
  if (!container) return;
  container.replaceChildren();
  const formatted = formatBackupWarnings(warnings, lang);
  if (!formatted.length) {
    container.hidden = true;
    return;
  }
  for (const text of formatted) {
    const line = document.createElement('div');
    line.className = 'notice-line';
    line.textContent = text;
    container.append(line);
  }
  container.hidden = false;
}

function renderBackupVerification(status, error = null) {
  const container = $('backupVerifyResult');
  if (!container) return;
  container.replaceChildren();
  if (!status && !error) {
    container.hidden = true;
    return;
  }

  const row = document.createElement('div');
  row.className = 'result-item';
  const head = document.createElement('div');
  head.className = 'result-row-head';
  const group = document.createElement('div');
  group.className = 'result-title-group';

  if (error) {
    group.append(createBadge(t('backupCorruptBadge'), 'danger'));
    head.append(group);
    row.append(head);
    const meta = document.createElement('div');
    meta.className = 'result-meta';
    meta.textContent = technical(error.message, lang, error.code);
    row.append(meta);
    container.append(row);
    container.hidden = false;
    return;
  }

  if (status.verified === true) {
    group.append(createBadge(t('backupVerifiedBadge'), 'accent'));
    if (typeof status.files === 'number') {
      group.append(createBadge(`${status.files} ${t('backupFilesCount')}`, 'subtle'));
    }
    head.append(group);
    row.append(head);
    if (status.manifest?.createdAt) {
      const meta = document.createElement('div');
      meta.className = 'result-meta tabular';
      meta.textContent = new Date(status.manifest.createdAt).toLocaleString(lang);
      row.append(meta);
    }
  } else {
    group.append(createBadge(t('backupUnverifiedBadge'), 'warn'));
    if (typeof status.files === 'number') {
      group.append(createBadge(`${status.files} ${t('backupFilesCount')}`, 'subtle'));
    }
    head.append(group);
    row.append(head);
    const warn = document.createElement('div');
    warn.className = 'result-meta';
    warn.textContent = t('backupLegacyWarning');
    row.append(warn);
  }

  container.append(row);
  container.hidden = false;
}

async function verifyBackupSource(sourcePath) {
  try {
    const result = await api('backup-verify', { source: sourcePath, path: sourcePath });
    renderBackupVerification(result);
    return { supported: true, result };
  } catch (error) {
    if (error.message === 'Unknown action') {
      return { supported: false, result: null };
    }
    renderBackupVerification(null, error);
    throw error;
  }
}

async function refreshBackupList(rootOverride = null) {
  const listEl = $('backupList');
  if (!listEl) return;
  const root = String(rootOverride ?? $('scheduleDestination')?.value ?? '').trim();
  listEl.replaceChildren();
  if (!root) return;
  try {
    const items = await api('backup-list', { root, path: root });
    if (!Array.isArray(items) || !items.length) return;
    for (const item of items) {
      const row = document.createElement('div');
      row.className = 'result-item';
      const head = document.createElement('div');
      head.className = 'result-row-head';
      const group = document.createElement('div');
      group.className = 'result-title-group';

      const nameEl = document.createElement('span');
      nameEl.className = 'result-title mono';
      nameEl.textContent = item.name || item.path;
      group.append(nameEl);

      if (item.verified === true) {
        group.append(createBadge(t('backupVerifiedBadge'), 'accent'));
      } else {
        group.append(createBadge(t('backupUnverifiedBadge'), 'warn'));
      }
      if (typeof item.files === 'number') {
        group.append(createBadge(`${item.files} ${t('backupFilesCount')}`, 'subtle'));
      }

      const useBtn = document.createElement('button');
      useBtn.type = 'button';
      useBtn.className = 'ghost-sm';
      useBtn.textContent = t('backupSelectSource');
      useBtn.onclick = () => {
        $('source').value = item.path;
        renderBackupVerification(item);
      };

      head.append(group, useBtn);
      row.append(head);

      const metaParts = [];
      if (item.createdAt) metaParts.push(new Date(item.createdAt).toLocaleString(lang));
      if (item.verified !== true) metaParts.push(t('backupLegacyWarning'));
      if (metaParts.length) {
        const meta = document.createElement('div');
        meta.className = 'result-meta';
        meta.textContent = metaParts.join(' · ');
        row.append(meta);
      }

      listEl.append(row);
    }
  } catch {
    // Keep backup list resilient if backend has no backup-list or root doesn't exist
  }
}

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

function renderSchedule(status) {
  const plan = status.backupSchedule;
  if (scheduleFolder !== status.selected) {
    scheduleFolder = status.selected;
    $('scheduleDestination').value = plan?.destination ?? '';
    $('scheduleMinutes').value = plan?.minutes ?? 1440;
    $('scheduleManaged').checked = Boolean(plan?.active);
    if (plan?.destination) refreshBackupList(plan.destination).catch(() => {});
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
  if (plan?.warning) rows.push(formatBackupWarnings([plan.warning], lang)[0]);
  if (plan?.error) rows.push(`${t('error')}: ${technical(plan.error, lang)}`);

  for (const text of rows) {
    const row = document.createElement('div');
    row.className = 'result-meta';
    row.textContent = text;
    container.append(row);
  }
}

function setPercentBar(id, percent) {
  const el = $(id);
  if (!el) return;
  const clamped = Number.isFinite(percent) ? Math.min(100, Math.max(0, Math.round(percent))) : 0;
  el.style.setProperty('--pct', `${clamped}%`);
}

export async function refreshStatus() {
  const version = selectionVersion;
  try {
    const s = await api('status');
    if (version !== selectionVersion) return;
    if (Object.hasOwn(s, 'selected')) {
      const selected = typeof s.selected === 'string' ? s.selected : '';
      if (selected !== currentFolderPath) { currentFolderPath = selected; selectionVersion++; clearSelectedState(); }
    }
    lastStatus = s;
    renderSpark(s.tickMetrics, s.running);
    renderSchedule(s);

    const state = s.serverState || (s.running ? 'running' : 'stopped');
    applyStateIndicators(state, s.lastFailureCode || null);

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
  pollTimer = setTimeout(poll, 3000);
}

export function initApp(options = {}) {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }

  token =
    (typeof location !== 'undefined' && location.hash ? location.hash.slice(1) : '') ||
    (typeof sessionStorage !== 'undefined' ? sessionStorage.vhToken || sessionStorage.mstToken || '' : '');
  if (typeof location !== 'undefined' && location.hash && typeof sessionStorage !== 'undefined') {
    sessionStorage.vhToken = token;
    if (typeof history !== 'undefined' && typeof history.replaceState === 'function') {
      history.replaceState(null, '', location.pathname);
    }
  }

  lang = typeof localStorage !== 'undefined' && Object.hasOwn(dict, localStorage.lang) ? localStorage.lang : 'tr';
  $('language').value = lang;
  document.body.classList.toggle('light', typeof localStorage !== 'undefined' && localStorage.theme === 'light');

  $('noticeClose').onclick = () => message('');

  $('copyPath').onclick = () =>
    run(async () => {
      if (currentFolderPath && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(currentFolderPath);
        message(t('pathCopied'), 'success');
      }
    });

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

  $('propFilter').addEventListener('input', () => {
    propFilterText = $('propFilter').value;
    renderPropertiesList();
  });

  for (const [id, label] of [['benchmarkBaseline', 'baseline'], ['benchmarkAfter', 'after']]) {
    const button = $(id);
    if (button) button.onclick = () => run(async () => {
      await api('benchmark-capture', { label });
      $('benchmarkResult').textContent = t('benchmarkCaptured');
    }, button);
  }
  const benchmarkCompare = $('benchmarkCompare');
  if (benchmarkCompare) benchmarkCompare.onclick = () => run(async () => {
    const samples = await api('benchmark-list');
    const baseline = samples.find(sample => sample.label === 'baseline');
    const after = samples.find(sample => sample.label === 'after');
    if (!baseline || !after) { $('benchmarkResult').textContent = t('benchmarkMissing'); return; }
    const result = await api('benchmark-compare', { baselineId: baseline.id, afterId: after.id });
    const names = { tps1m: t('sparkTps'), medianMspt1m: t('sparkMedian'), p95Mspt1m: t('sparkP95'), processCpuPercent: 'CPU (%)', processRssBytes: 'RSS (bytes)' };
    $('benchmarkResult').textContent = Object.entries(result.metrics).map(([key, value]) => `${names[key] || key}: ${value.before} → ${value.after}`).join(' · ');
  }, benchmarkCompare);
  const memoryRecommend = $('memoryRecommend');
  if (memoryRecommend) memoryRecommend.onclick = () => run(async () => {
    const values = [$('memoryPlayers').value, $('memoryMods').value];
    if (values.some(value => !/^\d+$/.test(value) || Number(value) > 10000)) { $('memoryResult').textContent = t('memoryInvalid'); return; }
    const report = await api('jvm-memory-recommendation', { expectedPlayers: Number(values[0]), modCount: Number(values[1]) });
    $('memoryResult').textContent = report.status === 'insufficient-headroom' ? t('memoryInsufficient') : `${report.suggestedArgs.join(' ')}${report.status === 'constrained' ? ' · ' + t('memoryConstrained') : ''}`;
  }, memoryRecommend);
  let securityJobId = null;
  const securityResult = $('securityResult');
  function showSecurityJob(job) {
    const lines = [`${job.status} · ${job.phase} (${job.completed}/${job.total})`];
    if (job.errorCode) lines.push(job.errorCode);
    for (const file of job.result?.files || []) lines.push(`${file.file}: ${file.status} (${file.nestedCoverage})`);
    for (const advisory of job.result?.advisories || []) lines.push(`${advisory.name} ${advisory.version}: ${advisory.vulnerabilities.map(item => item.id).join(', ') || '—'}${advisory.complete ? '' : ' (partial)'}`);
    securityResult.textContent = lines.join('\n');
  }
  for (const [id, mode] of [['securityInventory', 'inventory'], ['securityOsv', 'osv']]) {
    const button = $(id);
    if (button) button.onclick = () => run(async () => {
      if (mode === 'osv' && !(await askConfirm(t('securityConsent'), '', false))) return;
      const selectedAtStart = currentFolderPath;
      const job = await api('security-scan-start', { mode, ...(mode === 'osv' ? { allowNetwork: true } : {}) });
      if (currentFolderPath !== selectedAtStart) return;
      securityJobId = job.jobId; showSecurityJob(job);
    }, button);
  }
  const securityRefresh = $('securityRefresh');
  if (securityRefresh) securityRefresh.onclick = () => run(async () => {
    if (!securityJobId) { securityResult.textContent = t('securityNoJob'); return; }
    const jobId = securityJobId;
    const job = await api('security-scan-status', { jobId });
    if (securityJobId === jobId) showSecurityJob(job);
  }, securityRefresh);
  const securityCancel = $('securityCancel');
  if (securityCancel) securityCancel.onclick = () => run(async () => {
    if (!securityJobId) { securityResult.textContent = t('securityNoJob'); return; }
    const jobId = securityJobId;
    await api('security-scan-cancel', { jobId });
    if (securityJobId !== jobId) return;
    const job = await api('security-scan-status', { jobId });
    if (securityJobId === jobId) showSecurityJob(job);
  }, securityCancel);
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
      const key = $('propertyKey').value.trim();
      const numInput = $('propControlNum');
      if (!numInput.hidden && numInput.validity?.badInput) {
        throw Error('Invalid integer property value');
      }
      const value = $('propertyValue').value;
      validatePropertyValueClient(key, value);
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

  $('browse').onclick = () => run(() => openNativePicker('folder', 'directory'), $('browse'));
  $('overviewBrowse').onclick = () => run(() => openNativePicker('folder', 'directory'), $('overviewBrowse'));
  document.querySelectorAll('[data-browse-target]').forEach((btn) => {
    btn.addEventListener('click', () =>
      run(() => openNativePicker(btn.dataset.browseTarget, btn.dataset.browseKind || 'directory'), btn)
    );
  });

  $('select').onclick = () =>
    run(async () => {
      selectionVersion++;
      const folderPath = $('folder').value;
      const inspection = await api('select', { path: folderPath });
      selectionVersion++;
      currentFolderPath = folderPath;
      $('folder').value = '';
      $('propertyHistory').replaceChildren();
      $('tuningResults').replaceChildren();
      if ($('benchmarkResult')) $('benchmarkResult').textContent = '';
      if ($('memoryResult')) $('memoryResult').textContent = '';  
      securityJobId = null;
      if (securityResult) securityResult.textContent = '';
      if (automationRules) automationRules.replaceChildren();
      recoveryJobId = null;
      if (recoveryResult) recoveryResult.textContent = '';
      retentionPlan = null;
      if (retentionResult) retentionResult.replaceChildren();
      if (retentionQuarantines) retentionQuarantines.replaceChildren();
      containerReview = null;
      if (containerResult) containerResult.textContent = '';
      machineReview = null;
      if (machineReviewOutput) machineReviewOutput.textContent = '';
      if (machineResults) machineResults.replaceChildren();
      if (accessSecret) accessSecret.value = '';
      pluginJobId = null;
      if (pluginJob) pluginJob.textContent = '';
      if (pluginResults) pluginResults.replaceChildren();   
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
        applyStateIndicators('starting', null);
      } finally {
        lifecycleBusy = false;
        updateLifecycleButtons();
        refreshStatus().catch(() => {});
      }
    });

  $('restart').onclick = () =>
    run(async () => {
      if (!(await askConfirm(t('confirmRestart'), $('jar').value || '', true))) return;
      lifecycleBusy = true;
      updateLifecycleButtons();
      applyStateIndicators('stopping', null);
      try {
        await api('restart', { jar: $('jar').value });
        applyStateIndicators('starting', null);
      } finally {
        lifecycleBusy = false;
        updateLifecycleButtons();
        refreshStatus().catch(() => {});
      }
    });

  $('stop').onclick = () =>
    run(async () => {
      if (!(await askConfirm(t('confirmStop'), '', true))) return;
      lifecycleBusy = true;
      updateLifecycleButtons();
      try {
        await api('stop');
        applyStateIndicators('stopping', null);
      } finally {
        lifecycleBusy = false;
        updateLifecycleButtons();
        refreshStatus().catch(() => {});
      }
    });

  if ($('forceStop')) {
    $('forceStop').onclick = () =>
      run(async () => {
        if (!(await askConfirm(t('confirmStop'), t('forceStop'), true))) return;
        lifecycleBusy = true;
        updateLifecycleButtons();
        try {
          await api('stop', { force: true });
          applyStateIndicators('stopping', null);
        } finally {
          lifecycleBusy = false;
          updateLifecycleButtons();
          refreshStatus().catch(() => {});
        }
      });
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
      renderBackupWarnings([]);
      const res = await api('backup', { destination: $('destination').value });
      const warnings = formatBackupWarnings(res?.warnings || (res?.warning ? [res.warning] : []), lang);
      renderBackupWarnings(warnings);
      message(warnings.length ? `${res.path} · ${warnings[0]}` : res.path, warnings.length ? 'info' : 'success');
      refreshBackupList().catch(() => {});
    }, $('backup'));

  if ($('source')) {
    $('source').addEventListener('input', () => {
      renderBackupVerification(null, null);
    });
  }

  if ($('backupVerify')) {
    $('backupVerify').onclick = () =>
      run(async () => {
        await verifyBackupSource($('source').value);
      }, $('backupVerify'));
  }

  $('restore').onclick = () =>
    run(async () => {
      renderBackupWarnings([]);
      const source = $('source').value;
      const destination = $('destination').value;
      const check = await verifyBackupSource(source);
      let res;
      if (check.supported) {
        if (check.result?.verified === false && check.result?.legacy === true) {
          const ok = await askConfirm(t('confirmLegacyRestore'), `${t('backupLegacyWarning')}\n${source}`, true);
          if (!ok) return;
          res = await api('restore', { source, destination, allowUnverified: true });
        } else {
          res = await api('restore', { source, destination });
        }
      } else {
        try {
          res = await api('restore', { source, destination });
        } catch (err) {
          if (err.message === 'Unverified legacy backup requires explicit confirmation') {
            renderBackupVerification({ verified: false, legacy: true });
            const ok = await askConfirm(t('confirmLegacyRestore'), `${t('backupLegacyWarning')}\n${source}`, true);
            if (!ok) return;
            res = await api('restore', { source, destination, allowUnverified: true });
          } else {
            throw err;
          }
        }
      }
      const warnings = formatBackupWarnings(res?.warnings || (res?.warning ? [res.warning] : []), lang);
      renderBackupWarnings(warnings);
      message(warnings.length ? `${res.path} · ${warnings[0]}` : res.path, warnings.length ? 'info' : 'success');
    }, $('restore'));

  if ($('backupListRefresh')) {
    $('backupListRefresh').onclick = () => run(() => refreshBackupList(), $('backupListRefresh'));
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

  $('sparkMeasure').onclick = () =>
    run(async () => {
      await api('spark-measure');
      renderSpark({ status: 'sampling' }, true);
    }, $('sparkMeasure'));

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

  $('remoteList').onclick = () => runRemote('remote-list');
  $('remoteDownload').onclick = () => runRemote('remote-download');
  $('remoteUpload').onclick = () => runRemote('remote-upload');
  for (const operation of ['status', 'start', 'stop', 'restart']) {
    const id = `remote${operation[0].toUpperCase()}${operation.slice(1)}`;
    $(id).onclick = () => runRemote('remote-service', operation);
  }

  const automationRules = $('automationRules');
  async function refreshAutomation() {
    const selectedAtStart = currentFolderPath;
    const result = await api('automation-list');
    if (currentFolderPath !== selectedAtStart) return;
    automationRules.replaceChildren();
    for (const rule of result.rules) {
      const row = document.createElement('div');
      const label = document.createElement('span');
      label.textContent = `${rule.action} · ${rule.trigger.type === 'event' ? rule.trigger.event : rule.trigger.milliseconds / 60000 + ' min'}${rule.disabledReason ? ' · ' + rule.disabledReason : ''}`;
      row.append(label);
      for (const [action, textKey, confirmKey] of [['automation-rule-remove', 'automationRemove', 'automationRemoveConfirm'], ...(rule.disabledReason ? [['automation-rule-resume', 'automationResume', 'automationResumeConfirm']] : [])]) {
        const button = document.createElement('button'); button.type = 'button'; button.textContent = t(textKey);
        button.onclick = () => run(async () => {
          if (currentFolderPath !== selectedAtStart || !(await askConfirm(t(confirmKey), label.textContent, false))) return;
          if (currentFolderPath !== selectedAtStart) return;
          await api(action, { ruleId: rule.id, confirmed: true }); await refreshAutomation();
        }, button);
        row.append(button);
      }
      automationRules.append(row);
    }
    if (result.historyError) { const warning = document.createElement('p'); warning.textContent = result.historyError; automationRules.append(warning); }
  }
  const automationRefresh = $('automationRefresh');
  if (automationRefresh) automationRefresh.onclick = () => run(refreshAutomation, automationRefresh);
  const automationCreate = $('automationCreate');
  if (automationCreate) automationCreate.onclick = () => run(async () => {
    const selectedAtStart = currentFolderPath, preset = $('automationPreset').value;
    if (!['backup-stop', 'backup-interval', 'stop-health', 'stop-interval'].includes(preset)) return;
    const backup = preset.startsWith('backup-'), interval = preset.endsWith('interval');
    const minutes = Number($('automationMinutes').value);
    if ((interval && (!Number.isInteger(minutes) || minutes < 1 || minutes > 35791)) || (backup && (!$('automationManaged').checked || !$('automationDestination').value.trim()))) { automationRules.textContent = t('automationInvalid'); return; }
    const trigger = interval ? { type: 'interval', milliseconds: minutes * 60000 } : { type: 'event', event: backup ? 'server.stopped' : 'health.degraded' };
    const data = { confirmed: true, action: backup ? 'backup.create' : 'server.stop', params: backup ? { destination: $('automationDestination').value, managedOnly: true } : {}, trigger };
    if (!(await askConfirm(t('automationConfirm'), `${data.action} · ${interval ? minutes + ' min' : trigger.event}${backup ? ' · ' + data.params.destination : ''}`, false))) return;
    if (currentFolderPath !== selectedAtStart) return;
    await api('automation-rule-create', data); await refreshAutomation();
  }, automationCreate);
  let recoveryJobId = null;
  const recoveryResult = $('recoveryResult');
  function showRecovery(job) {
    recoveryResult.textContent = [job.status, job.phase, job.errorCode, job.result?.destination, job.cleanupWarning ? 'cleanup-warning' : null].filter(Boolean).join(' · ');
  }
  const recoveryStart = $('recoveryStart');
  if (recoveryStart) recoveryStart.onclick = () => run(async () => {
    const selectedAtStart = currentFolderPath;
    const data = { backupRoot: $('recoveryBackupRoot').value, recoveryRoot: $('recoveryRoot').value, snapshotName: $('recoverySnapshot').value, destinationName: $('recoveryName').value, confirmed: true };
    if (!(await askConfirm(t('recoveryConfirm'), `${data.backupRoot} / ${data.snapshotName} → ${data.recoveryRoot} / ${data.destinationName}`, false))) return;
    if (currentFolderPath !== selectedAtStart) return;
    const job = await api('backup-recovery-start', data);
    if (currentFolderPath !== selectedAtStart) return;
    recoveryJobId = job.jobId; showRecovery(job);
  }, recoveryStart);
  const recoveryRefresh = $('recoveryRefresh');
  if (recoveryRefresh) recoveryRefresh.onclick = () => run(async () => {
    if (!recoveryJobId) { recoveryResult.textContent = t('recoveryNoJob'); return; }
    const jobId = recoveryJobId, job = await api('backup-recovery-status', { jobId });
    if (recoveryJobId === jobId) showRecovery(job);
  }, recoveryRefresh);
  const recoveryCancel = $('recoveryCancel');
  if (recoveryCancel) recoveryCancel.onclick = () => run(async () => {
    if (!recoveryJobId) { recoveryResult.textContent = t('recoveryNoJob'); return; }
    const jobId = recoveryJobId; await api('backup-recovery-cancel', { jobId });
    if (recoveryJobId !== jobId) return;
    const job = await api('backup-recovery-status', { jobId });
    if (recoveryJobId === jobId) showRecovery(job);
  }, recoveryCancel);
  let retentionPlan = null;
  const retentionResult = $('retentionResult'), retentionQuarantines = $('retentionQuarantines');
  function retentionInput() {
    const values = ['retentionKeep', 'retentionDaily', 'retentionWeekly', 'retentionMonthly'].map(id => $(id).value);
    if (values.some((value, index) => !/^\d+$/.test(value) || Number(value) > 3650 || (index === 0 && Number(value) < 1))) return null;
    const [keepLast, daily, weekly, monthly] = values.map(Number);
    return { root: $('retentionRoot').value, policy: { keepLast, daily, weekly, monthly } };
  }
  const retentionPreview = $('retentionPreview');
  if (retentionPreview) retentionPreview.onclick = () => run(async () => {
    const input = retentionInput(), selected = currentFolderPath;
    retentionPlan = null;
    if (!input) { retentionResult.textContent = t('retentionInvalid'); return; }
    const plan = await api('backup-retention-preview', input);
    if (selected !== currentFolderPath || JSON.stringify(input) !== JSON.stringify(retentionInput())) return;
    retentionPlan = { input, selected, plan };
    retentionResult.textContent = `${t('retentionKeepResult')}: ${plan.keep.map(item => item.name).join(', ') || '—'}\n${t('retentionCandidateResult')}: ${plan.candidates.map(item => item.name).join(', ') || '—'}\n${t('retentionUnverified')}: ${plan.unverified.length} · ${t('retentionExcluded')}: ${plan.excluded.length}`;
  }, retentionPreview);
  const retentionApply = $('retentionApply');
  if (retentionApply) retentionApply.onclick = () => run(async () => {
    const saved = retentionPlan;
    if (!saved || saved.selected !== currentFolderPath || JSON.stringify(saved.input) !== JSON.stringify(retentionInput())) { retentionResult.textContent = t('retentionNeedPreview'); return; }
    const detail = `${saved.input.root}\n${saved.plan.candidates.map(item => item.name).join('\n') || '—'}`;
    if (!(await askConfirm(t('retentionConfirm'), detail, false))) return;
    if (retentionPlan !== saved || saved.selected !== currentFolderPath || JSON.stringify(saved.input) !== JSON.stringify(retentionInput())) return;
    retentionPlan = null;
    const result = await api('backup-retention-apply', { ticket: saved.plan.ticket, confirmed: true });
    if (saved.selected === currentFolderPath) retentionResult.textContent = result.quarantineId || '—';
  }, retentionApply);
  const retentionList = $('retentionList');
  if (retentionList) retentionList.onclick = () => run(async () => {
    const root = $('retentionRoot').value, selected = currentFolderPath;
    const entries = await api('backup-retention-quarantine-list', { root });
    if (selected !== currentFolderPath || root !== $('retentionRoot').value) return;
    retentionQuarantines.replaceChildren();
    for (const entry of entries) {
      const row = document.createElement('div'), label = document.createElement('span');
      label.textContent = `${entry.quarantineId}: ${entry.snapshots.join(', ')}`; row.append(label);
      for (const [action, textKey, confirmKey, dangerous] of [['backup-retention-quarantine-restore', 'retentionRestore', 'retentionRestoreConfirm', false], ['backup-retention-quarantine-purge', 'retentionPurge', 'retentionPurgeConfirm', true]]) {
        const button = document.createElement('button'); button.type = 'button'; button.textContent = t(textKey);
        button.onclick = () => run(async () => {
          if (selected !== currentFolderPath || root !== $('retentionRoot').value || !(await askConfirm(t(confirmKey), `${root}\n${entry.snapshots.join('\n')}`, dangerous))) return;
          if (selected !== currentFolderPath || root !== $('retentionRoot').value) return;
          await api(action, { root, quarantineId: entry.quarantineId, confirmed: true }); row.remove();
        }, button);
        row.append(button);
      }
      retentionQuarantines.append(row);
    }
  }, retentionList);
  let containerReview = null;
  const containerResult = $('containerResult');
  const containerPreview = $('containerPreview');
  if (containerPreview) containerPreview.onclick = () => run(async () => {
    const executable = $('containerExecutable').value, selected = currentFolderPath;
    containerReview = null;
    const review = await api('docker-preview', { executable });
    if (selected !== currentFolderPath || executable !== $('containerExecutable').value) return;
    containerReview = { selected, input: executable, review };
    containerResult.textContent = `${review.executable}\nSHA-256: ${review.sha256}\n${review.size} bytes`;
  }, containerPreview);
  const containerEnroll = $('containerEnroll');
  if (containerEnroll) containerEnroll.onclick = () => run(async () => {
    const saved = containerReview, containerId = $('containerId').value;
    if (!saved || saved.selected !== currentFolderPath || saved.input !== $('containerExecutable').value) { containerResult.textContent = t('containerNeedPreview'); return; }
    if (!(await askConfirm(t('containerConfirm'), `${saved.review.executable}\nSHA-256: ${saved.review.sha256}\n${containerId}`, true))) return;
    if (saved !== containerReview || saved.selected !== currentFolderPath || saved.input !== $('containerExecutable').value || containerId !== $('containerId').value) return;
    const result = await api('docker-enroll', { executable: saved.review.executable, sha256: saved.review.sha256, containerId, confirmed: true });
    if (saved.selected === currentFolderPath) containerResult.textContent = `${result.containerId}\nSHA-256: ${result.sha256}`;
  }, containerEnroll);
  const containerRemove = $('containerRemove');
  if (containerRemove) containerRemove.onclick = () => run(async () => {
    const selected = currentFolderPath, info = await api('docker-info');
    if (!info.configured || selected !== currentFolderPath) return;
    if (!(await askConfirm(t('containerRemoveConfirm'), `${info.containerId}\nSHA-256: ${info.sha256}`, false)) || selected !== currentFolderPath) return;
    await api('docker-remove', { confirmed: true, expectedContainerId: info.containerId, expectedSha256: info.sha256 }); containerReview = null; containerResult.textContent = '';
  }, containerRemove);
  for (const operation of ['status', 'start', 'stop']) {
    const button = $('container' + operation[0].toUpperCase() + operation.slice(1));
    if (button) button.onclick = () => run(async () => {
      const selected = currentFolderPath, info = await api('docker-info');
      if (!info.configured || selected !== currentFolderPath) { containerResult.textContent = t('containerNeedPreview'); return; }
      if (operation !== 'status' && !(await askConfirm(t('containerActionConfirm'), `${operation} · ${info.containerId}\nSHA-256: ${info.sha256}`, true))) return;
      if (selected !== currentFolderPath) return;
      const result = await api('docker-manage', { operation, expectedContainerId: info.containerId, expectedSha256: info.sha256, ...(operation === 'status' ? {} : { confirmed: true }) });
      if (selected === currentFolderPath) containerResult.textContent = `${result.containerId}\n${result.running ? 'running' : 'stopped'}`;
    }, button);
  }
  let machineReview = null;
  const machineReviewOutput = $('machineReview'), machineResults = $('machineResults');
  function machineInput() {
    return { machineId: $('machineId').value, host: $('sshHost').value, user: $('sshUser').value, port: Number($('sshPort').value), service: $('service').value, knownHostsFile: $('sshKnownHosts').value, identityFile: $('sshIdentity').value };
  }
  const machinePreview = $('machinePreview');
  if (machinePreview) machinePreview.onclick = () => run(async () => {
    const selected = currentFolderPath, input = machineInput(); machineReview = null;
    const review = await api('machine-preview', input);
    if (selected !== currentFolderPath || JSON.stringify(input) !== JSON.stringify(machineInput())) return;
    machineReview = { selected, input, review };
    machineReviewOutput.textContent = `${review.user}@${review.host}:${review.port} · ${review.service}\nknown_hosts SHA-256: ${review.knownHostsSha256}\nidentity SHA-256: ${review.identitySha256}`;
  }, machinePreview);
  const machineEnroll = $('machineEnroll');
  if (machineEnroll) machineEnroll.onclick = () => run(async () => {
    const saved = machineReview;
    if (!saved || saved.selected !== currentFolderPath || JSON.stringify(saved.input) !== JSON.stringify(machineInput())) { machineReviewOutput.textContent = t('machineNeedPreview'); return; }
    if (!(await askConfirm(t('machineConfirm'), `${saved.input.machineId}\n${machineReviewOutput.textContent}`, true))) return;
    if (saved !== machineReview || saved.selected !== currentFolderPath || JSON.stringify(saved.input) !== JSON.stringify(machineInput())) return;
    await api('machine-enroll', { ...saved.input, knownHostsSha256: saved.review.knownHostsSha256, identitySha256: saved.review.identitySha256, confirmed: true });
    machineReview = null; await refreshMachines();
  }, machineEnroll);
  async function refreshMachines() {
    const selected = currentFolderPath, records = await api('machine-list');
    if (selected !== currentFolderPath) return;
    machineResults.replaceChildren();
    for (const record of records) {
      const row = document.createElement('div'), label = document.createElement('span');
      label.textContent = `${record.machineId} · ${record.user}@${record.host}:${record.port} · ${record.service} · ${record.knownHostsSha256}`; row.append(label);
      for (const [operation, textKey] of [['status', 'remoteStatus'], ['start', 'start'], ['stop', 'stop'], ['restart', 'restart'], ['remove', 'machineRemove']]) {
        const button = document.createElement('button'); button.type = 'button'; button.textContent = t(textKey);
        button.onclick = () => run(async () => {
          if (selected !== currentFolderPath) return;
          if (operation !== 'status' && !(await askConfirm(t(operation === 'remove' ? 'machineRemoveConfirm' : 'machineActionConfirm'), `${operation} · ${label.textContent}`, true))) return;
          if (selected !== currentFolderPath) return;
          const data = { machineId: record.machineId, expectedProfileDigest: record.profileDigest, ...(operation === 'remove' ? { confirmed: true } : { operation, ...(operation === 'status' ? {} : { confirmed: true }) }) };
          const result = await api(operation === 'remove' ? 'machine-remove' : 'machine-manage', data);
          if (selected !== currentFolderPath) return;
          if (operation === 'remove') row.remove(); else machineReviewOutput.textContent = result.output;
        }, button);
        row.append(button);
      }
      machineResults.append(row);
    }
  }
  const machineList = $('machineList');
  if (machineList) machineList.onclick = () => run(refreshMachines, machineList);
  const accessSecret = $('accessSecret'), accessResults = $('accessResults');
  const accessCreate = $('accessCreate');
  if (accessCreate) accessCreate.onclick = () => run(async () => {
    const selected = currentFolderPath, label = $('accessLabel').value.trim(), role = $('accessRole').value, hours = Number($('accessHours').value);
    if (!selected || !label || !['viewer', 'operator', 'administrator'].includes(role) || !Number.isInteger(hours) || hours < 1 || hours > 8760) { accessResults.textContent = t('accessInvalid'); return; }
    const context = await api('access-context');
    if (!context.serverId || !context.selected || selected !== currentFolderPath) return;
    if (!(await askConfirm(t('accessConfirm'), `${label} · ${role} · ${hours} h\n${context.selected}\n${context.serverId}`, role === 'administrator'))) return;
    if (selected !== currentFolderPath) return;
    accessSecret.value = '';
    const credential = await api('access-credential-create', { label, grants: [{ role, serverId: context.serverId }], ttlSeconds: hours * 3600 });
    accessSecret.value = credential.token;
  }, accessCreate);
  const accessList = $('accessList');
  if (accessList) accessList.onclick = () => run(async () => {
    const records = await api('access-credential-list'); accessResults.replaceChildren();
    for (const record of records) {
      const row = document.createElement('div'), label = document.createElement('span');
      label.textContent = `${record.label} · ${record.id} · ${JSON.stringify(record.grants)} · ${new Date(record.expiresAt).toLocaleString()}`; row.append(label);
      const button = document.createElement('button'); button.type = 'button'; button.textContent = t('accessRevoke');
      button.onclick = () => run(async () => {
        if (!(await askConfirm(t('accessRevokeConfirm'), label.textContent, true))) return;
        await api('access-credential-revoke', { id: record.id }); row.remove();
      }, button); row.append(button); accessResults.append(row);
    }
  }, accessList);
  let pluginJobId = null;
  const pluginResults = $('pluginResults'), pluginJob = $('pluginJob');
  const pluginConnect = $('pluginConnect');
  if (pluginConnect) pluginConnect.onclick = () => run(async () => {
    const selected = currentFolderPath, port = Number($('pluginPort').value), fingerprint = $('pluginFingerprint').value, raw = $('pluginManifest').value;
    let manifest; try { manifest = JSON.parse(raw); } catch { pluginJob.textContent = t('pluginInvalid'); return; }
    if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[a-f0-9]{64}$/.test(fingerprint)) { pluginJob.textContent = t('pluginInvalid'); return; }
    if (!(await askConfirm(t('pluginConnectConfirm'), `127.0.0.1:${port}\nSHA-256: ${fingerprint}\n${JSON.stringify(manifest, null, 2)}`, true))) return;
    if (selected !== currentFolderPath || port !== Number($('pluginPort').value) || fingerprint !== $('pluginFingerprint').value || raw !== $('pluginManifest').value) return;
    const result = await api('plugin-connect', { confirmed: true, port, fingerprint, manifest });
    if (selected === currentFolderPath) { $('pluginId').value = result.pluginId; await refreshPlugins(); }
  }, pluginConnect);
  async function refreshPlugins() {
    const selected = currentFolderPath, records = await api('plugin-list');
    if (selected !== currentFolderPath) return;
    pluginResults.replaceChildren();
    for (const record of records) {
      const row = document.createElement('div'), label = document.createElement('pre');
      label.textContent = `${record.pluginId} · 127.0.0.1:${record.port}\nSHA-256: ${record.fingerprint}\n${JSON.stringify(record.manifest, null, 2)}`; row.append(label);
      const button = document.createElement('button'); button.type = 'button'; button.textContent = t('pluginDisconnect');
      button.onclick = () => run(async () => {
        if (selected !== currentFolderPath || !(await askConfirm(t('pluginDisconnectConfirm'), label.textContent, false))) return;
        if (selected !== currentFolderPath) return;
        await api('plugin-disconnect', { pluginId: record.pluginId }); await refreshPlugins();
      }, button); row.append(button); pluginResults.append(row);
    }
  }
  const pluginList = $('pluginList'); if (pluginList) pluginList.onclick = () => run(refreshPlugins, pluginList);
  const pluginDispatch = $('pluginDispatch');
  if (pluginDispatch) pluginDispatch.onclick = () => run(async () => {
    const selected = currentFolderPath, pluginId = $('pluginId').value, kind = $('pluginKind').value, operation = $('pluginOperation').value, raw = $('pluginPayload').value;
    let payload; try { payload = JSON.parse(raw); } catch { pluginJob.textContent = t('pluginInvalid'); return; }
    const records = await api('plugin-list');
    const peer = records.find(item => item.pluginId === pluginId);
    if (!peer || selected !== currentFolderPath) { pluginJob.textContent = t('pluginInvalid'); return; }
    if (!(await askConfirm(t('pluginDispatchConfirm'), `${pluginId} · ${kind} · ${operation}\nSHA-256: ${peer.fingerprint}\n${JSON.stringify(payload, null, 2)}`, true))) return;
    if (selected !== currentFolderPath || pluginId !== $('pluginId').value || kind !== $('pluginKind').value || operation !== $('pluginOperation').value || raw !== $('pluginPayload').value) return;
    const job = await api('plugin-dispatch', { pluginId, kind, operation, payload, expectedConnectionId: peer.connectionId });
    if (selected === currentFolderPath) { pluginJobId = job.jobId; pluginJob.textContent = JSON.stringify(job, null, 2); }
  }, pluginDispatch);
  for (const [id, action] of [['pluginStatus', 'plugin-job-status'], ['pluginCancel', 'plugin-job-cancel']]) {
    const button = $(id); if (!button) continue;
    button.onclick = () => run(async () => {
      if (!pluginJobId) { pluginJob.textContent = t('pluginNoJob'); return; }
      const jobId = pluginJobId, result = await api(action, { jobId });
      if (jobId === pluginJobId) pluginJob.textContent = JSON.stringify(result, null, 2);
    }, button);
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
      refreshBackupList(backupSchedule?.destination).catch(() => {});
    });
  };

  $('scheduleDisable').onclick = () =>
    run(async () => {
      await api('schedule-disable');
      $('scheduleManaged').checked = false;
      renderSchedule({ selected: scheduleFolder });
    }, $('scheduleDisable'));

  $('language').onchange = () => {
    lang = $('language').value;
    if (typeof localStorage !== 'undefined') localStorage.lang = lang;
    translate();
    api('language', { language: lang }).catch(() => {});
    if (lastInspection) render(lastInspection);
    if (lastDiagnosis) renderDoctor(lastDiagnosis);
    if ($('propertyHistory').textContent) run(renderHistory);
  };

  $('theme').onclick = () => {
    document.body.classList.toggle('light');
    if (typeof localStorage !== 'undefined') {
      localStorage.theme = document.body.classList.contains('light') ? 'light' : 'dark';
    }
    updateThemeButtonLabel();
  };

  const navButtons = [...document.querySelectorAll('[data-page]')];
  for (const button of navButtons) {
    button.addEventListener('click', () => switchPage(button.dataset.page));
    button.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const idx = navButtons.indexOf(button);
      if (idx < 0) return;
      e.preventDefault();
      const next = navButtons[(idx + (e.key === 'ArrowDown' ? 1 : -1) + navButtons.length) % navButtons.length];
      next?.focus?.();
    });
  }

  document.querySelectorAll('[data-jump]').forEach((btn) => {
    btn.addEventListener('click', () => switchPage(btn.dataset.jump));
  });

  $('collapse').onclick = () => {
    const collapsed = $('shell').classList.toggle('collapsed');
    $('collapse').setAttribute('aria-expanded', String(!collapsed));
  };

  clearSelectedState = () => {
    securityJobId = null; if (securityResult) securityResult.textContent = '';
    if (automationRules) automationRules.replaceChildren();
    recoveryJobId = null; if (recoveryResult) recoveryResult.textContent = '';
    retentionPlan = null; if (retentionResult) retentionResult.replaceChildren(); if (retentionQuarantines) retentionQuarantines.replaceChildren();
    containerReview = null; if (containerResult) containerResult.textContent = '';
    machineReview = null; if (machineReviewOutput) machineReviewOutput.textContent = ''; if (machineResults) machineResults.replaceChildren();
    pluginJobId = null; if (pluginJob) pluginJob.textContent = ''; if (pluginResults) pluginResults.replaceChildren();
    if (accessSecret) accessSecret.value = '';
    if ($('benchmarkResult')) $('benchmarkResult').textContent = '';
    if ($('memoryResult')) $('memoryResult').textContent = '';
  };

  initV2Views({
    api,
    run,
    t: (key) => dict[lang]?.[key] || dict.en[key] || key,
    notify: (msg) => message(msg, 'info'),
    confirmAction: (title, detail) => askConfirm(title, detail),
  });
  translate();
  api('language', { language: lang }).catch(() => {});
  if (options.poll !== false) {
    poll();
  }
}

if (typeof document !== 'undefined' && typeof globalThis.__VH_MANUAL_INIT__ === 'undefined') {
  initApp();
}
