import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PROPERTY_SCHEMA } from '../src/properties.js';
import { dict } from '../src/ui/strings.js';
import { diagnosis, findingText, technical } from '../src/ui/translation.js';

globalThis.__VH_MANUAL_INIT__ = true;
const uiApp = await import('../src/ui/app.js');
const {
  DEFAULT_PROPERTY_SCHEMA,
  normalizePropertySchema,
  setActivePropertySchema,
  getActivePropertySchema,
  getPropertyKind,
  validatePropertyValueClient,
  formatFailureMessage,
  formatBackupWarnings,
  initApp,
  refreshStatus,
} = uiApp;

function createMockElement(id = '', tagName = 'div') {
  const listeners = new Map();
  const attrs = new Map();
  const children = [];
  const classSet = new Set();
  const styleProps = new Map();

  const el = {
    id,
    tagName: tagName.toUpperCase(),
    value: '',
    valueAsNumber: NaN,
    checked: false,
    disabled: false,
    hidden: false,
    open: false,
    scrollTop: 0,
    scrollHeight: 0,
    min: '',
    max: '',
    step: '',
    placeholder: '',
    validity: { badInput: false, valid: true },
    dataset: {},
    style: {
      setProperty(k, v) {
        styleProps.set(k, String(v));
      },
      getPropertyValue(k) {
        return styleProps.get(k) || '';
      },
    },
    classList: {
      toggle(cls, force) {
        if (force === undefined) {
          if (classSet.has(cls)) classSet.delete(cls);
          else classSet.add(cls);
          return classSet.has(cls);
        }
        if (force) classSet.add(cls);
        else classSet.delete(cls);
        return force;
      },
      contains(cls) {
        return classSet.has(cls);
      },
      add(cls) {
        classSet.add(cls);
      },
      remove(cls) {
        classSet.delete(cls);
      },
    },
    get className() {
      return [...classSet].join(' ');
    },
    set className(val) {
      classSet.clear();
      for (const part of String(val || '').split(/\s+/).filter(Boolean)) classSet.add(part);
    },
    get children() {
      return children;
    },
    get textContent() {
      if (children.length === 0) return el._text || '';
      return children.map((c) => c.textContent).join('');
    },
    set textContent(val) {
      children.length = 0;
      el._text = String(val ?? '');
    },
    _text: '',
    setAttribute(k, v) {
      const str = String(v);
      attrs.set(k, str);
      if (k === 'hidden') el.hidden = true;
      if (k === 'placeholder') el.placeholder = str;
    },
    removeAttribute(k) {
      attrs.delete(k);
      if (k === 'hidden') el.hidden = false;
    },
    getAttribute(k) {
      return attrs.get(k) ?? null;
    },
    hasAttribute(k) {
      return attrs.has(k);
    },
    append(...nodes) {
      children.push(...nodes);
    },
    replaceChildren(...nodes) {
      children.length = 0;
      el._text = '';
      children.push(...nodes);
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, event = {}) {
      if (typeof el[`on${type}`] === 'function') el[`on${type}`](event);
      for (const fn of listeners.get(type) || []) fn(event);
    },
    click() {
      el.dispatch('click', { preventDefault() {} });
    },
    showModal() {
      el.open = true;
    },
    close() {
      el.open = false;
    },
    querySelector(sel) {
      return el.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel) {
      const out = [];
      const attrMatch = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(sel);
      function walk(node) {
        for (const child of node.children) {
          if (attrMatch) {
            const [, attrName, attrVal] = attrMatch;
            const dataKey = attrName.startsWith('data-')
              ? attrName.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())
              : null;
            const actual = dataKey && child.dataset && dataKey in child.dataset
              ? child.dataset[dataKey]
              : child.getAttribute(attrName);
            if (actual !== null && actual !== undefined && (attrVal === undefined || actual === attrVal)) {
              out.push(child);
            }
          }
          walk(child);
        }
      }
      walk(el);
      return out;
    },
  };
  return el;
}

function createDomHarness(t, apiHandler) {
  const byId = new Map();
  const make = (id, tag = 'div') => {
    const el = createMockElement(id, tag);
    if (id) byId.set(id, el);
    return el;
  };

  const body = make('', 'body');
  const ids = [
    'shell', 'collapse', 'selectedName', 'selectedBadge', 'selected', 'copyPath', 'browse', 'folder', 'select',
    'noticeBar', 'notice', 'noticeClose', 'inspect', 'overviewEmpty', 'overviewContent', 'overviewPlatform',
    'overviewCpu', 'overviewRam', 'overviewStatus', 'serverType', 'overviewTable', 'overviewSummary',
    'overviewBrowse', 'status', 'jar', 'start', 'restart', 'stop', 'forceStop', 'lifecycleFailure',
    'consoleCount', 'consoleFollow', 'consoleCopy', 'consoleClear', 'console', 'command', 'send',
    'railStatus', 'railFailureItem', 'railFailure', 'railJar', 'railCpu', 'railCpuBar', 'railRam',
    'railHostCpu', 'railHostCpuBar', 'railHostRam', 'railHostRamBar', 'logpath', 'analyzefile', 'analyze',
    'diagnostics', 'repairPreview', 'repairResults', 'ollamaRefresh', 'aiForm', 'aiEnabled', 'ollamaStatus',
    'ollamaModels', 'aiFields', 'aiModel', 'aiPrompt', 'aiSend', 'aiWait', 'aiAnswer', 'modsCount',
    'modsFilter', 'inventory', 'query', 'search', 'mcversion', 'loader', 'versions', 'results', 'findings',
    'appmemory', 'processCpu', 'perfCpuBar', 'processRam', 'cpu', 'hostCpuBar', 'ram', 'hostRamBar',
    'cpuChart', 'cpuChartEmpty', 'cpuChartFoot', 'ramChart', 'ramChartEmpty', 'ramChartFoot',
    'serverRamChart', 'serverRamChartEmpty', 'serverRamChartFoot', 'sparkMeasure', 'sparkTps',
    'sparkMedian', 'sparkP95', 'sparkState', 'tuningPreview', 'tuningResults', 'benchmarkBaseline', 'benchmarkAfter', 'benchmarkCompare', 'benchmarkResult', 'memoryPlayers', 'memoryMods', 'memoryRecommend', 'memoryResult', 'securityInventory', 'securityOsv', 'securityRefresh', 'securityCancel', 'securityResult', 'propFilter',
    'propertiesList', 'propTypeBadge', 'propertyKey', 'propHelpText', 'propControlBool', 'propControlEnum',
    'propControlNum', 'propertyValue', 'propertySave', 'historyRefresh', 'propertyHistory', 'destination',
    'backup', 'backupWarnings', 'source', 'backupVerify', 'restore', 'backupVerifyResult', 'scheduleForm',
    'scheduleDestination', 'scheduleMinutes', 'scheduleManaged', 'scheduleSave', 'scheduleDisable',
    'scheduleState', 'automationPreset', 'automationDestination', 'automationMinutes', 'automationManaged', 'automationCreate', 'automationRefresh', 'automationRules', 'retentionRoot', 'retentionKeep', 'retentionDaily', 'retentionWeekly', 'retentionMonthly', 'retentionPreview', 'retentionApply', 'retentionList', 'retentionResult', 'retentionQuarantines', 'recoveryBackupRoot', 'recoveryRoot', 'recoverySnapshot', 'recoveryName', 'recoveryStart', 'recoveryRefresh', 'recoveryCancel', 'recoveryResult', 'backupListRefresh', 'backupList', 'sshHost', 'sshPort', 'sshUser', 'sshKnownHosts',
    'sshIdentity', 'remotePath', 'remoteLocalPath', 'remoteList', 'remoteDownload', 'remoteUpload',
    'service', 'remoteStatus', 'remoteStart', 'remoteStop', 'remoteRestart', 'remoteOutput', 'machineId', 'machinePreview', 'machineEnroll', 'machineList', 'machineReview', 'machineResults', 'containerExecutable', 'containerId', 'containerPreview', 'containerEnroll', 'containerRemove', 'containerStatus', 'containerStart', 'containerStop', 'containerResult', 'accessLabel', 'accessRole', 'accessHours', 'accessCreate', 'accessList', 'accessSecret', 'accessResults', 'pluginPort', 'pluginFingerprint', 'pluginManifest', 'pluginConnect', 'pluginList', 'pluginResults', 'pluginId', 'pluginKind', 'pluginOperation', 'pluginPayload', 'pluginDispatch', 'pluginStatus', 'pluginCancel', 'pluginJob', 'language',
    'theme', 'statusFooter', 'footerServer', 'footerBackend', 'main', 'confirmDialog', 'confirmTitle',
    'confirmMessage', 'confirmDetail', 'confirmCancel', 'confirmOk',
  ];
  for (const id of ids) make(id);

  // Add boolean buttons inside propControlBool
  const boolTrue = make('', 'button');
  boolTrue.dataset.boolVal = 'true';
  const boolFalse = make('', 'button');
  boolFalse.dataset.boolVal = 'false';
  byId.get('propControlBool').append(boolTrue, boolFalse);
  byId.get('consoleFollow').checked = true;

  const mockDocument = {
    documentElement: { lang: 'tr' },
    body,
    getElementById(id) {
      return byId.get(id) || null;
    },
    createElement(tag) {
      return createMockElement('', tag);
    },
    createElementNS(_ns, tag) {
      return createMockElement('', tag);
    },
    querySelectorAll(sel) {
      if (sel === '[data-bool-val]') return [boolTrue, boolFalse];
      return [];
    },
  };

  const prev = {
    document: globalThis.document,
    localStorage: globalThis.localStorage,
    sessionStorage: globalThis.sessionStorage,
    fetch: globalThis.fetch,
  };
  t.after(() => {
    globalThis.document = prev.document;
    globalThis.localStorage = prev.localStorage;
    globalThis.sessionStorage = prev.sessionStorage;
    globalThis.fetch = prev.fetch;
    setActivePropertySchema(null);
  });

  globalThis.document = mockDocument;
  globalThis.localStorage = { lang: 'en', theme: 'dark' };
  globalThis.sessionStorage = { vhToken: 'test-token' };
  globalThis.fetch = async (_url, init) => {
    const bodyJson = JSON.parse(init.body);
    const outcome = await apiHandler(bodyJson.action, bodyJson.data || {});
    return {
      status: outcome.status ?? 200,
      async json() {
        return outcome.error ? { error: outcome.error, code: outcome.code } : { result: outcome.result };
      },
    };
  };

  initApp({ poll: false });
  return { byId };
}

test('UI DEFAULT_PROPERTY_SCHEMA maintains 100% parity with backend PROPERTY_SCHEMA', () => {
  assert.deepEqual([...DEFAULT_PROPERTY_SCHEMA.booleanKeys].sort(), [...PROPERTY_SCHEMA.booleanKeys].sort());
  assert.deepEqual(
    Object.keys(DEFAULT_PROPERTY_SCHEMA.enumValues).sort(),
    Object.keys(PROPERTY_SCHEMA.enumValues).sort()
  );
  for (const key of Object.keys(PROPERTY_SCHEMA.enumValues)) {
    assert.deepEqual([...DEFAULT_PROPERTY_SCHEMA.enumValues[key]], [...PROPERTY_SCHEMA.enumValues[key]]);
  }
  assert.equal(Object.hasOwn(DEFAULT_PROPERTY_SCHEMA.enumValues, 'level-type'), false);
  assert.deepEqual(
    Object.keys(DEFAULT_PROPERTY_SCHEMA.intRanges).sort(),
    Object.keys(PROPERTY_SCHEMA.intRanges).sort()
  );
  for (const [key, range] of Object.entries(PROPERTY_SCHEMA.intRanges)) {
    assert.deepEqual([...DEFAULT_PROPERTY_SCHEMA.intRanges[key]], [...range]);
  }
  assert.deepEqual([...DEFAULT_PROPERTY_SCHEMA.intRanges['max-chained-neighbor-updates']], [-1, 10000000]);
});

test('getPropertyKind keeps unknown custom keys as string even when value is true or false', () => {
  assert.deepEqual(getPropertyKind('pvp', 'true'), { kind: 'boolean' });
  assert.deepEqual(getPropertyKind('difficulty', 'hard'), {
    kind: 'enum',
    options: ['peaceful', 'easy', 'normal', 'hard', '0', '1', '2', '3'],
  });
  assert.deepEqual(getPropertyKind('server-port', '25565'), { kind: 'number', range: [1, 65535] });

  // Critical R2.1 regression: custom keys with true/false/123 must stay string!
  assert.deepEqual(getPropertyKind('custom.mod.flag', 'true'), { kind: 'string' });
  assert.deepEqual(getPropertyKind('custom.mod.flag', 'false'), { kind: 'string' });
  assert.deepEqual(getPropertyKind('custom.number.setting', '42'), { kind: 'string' });
  assert.deepEqual(getPropertyKind('level-type', 'minecraft:normal'), { kind: 'string' });
  assert.deepEqual(getPropertyKind('level-type', 'biomesoplenty:overworld'), { kind: 'string' });
});

test('validatePropertyValueClient validates typed fields, rejects invalid ports, and accepts custom level-type', () => {
  assert.throws(() => validatePropertyValueClient('server-port', '99999'), /outside supported range/);
  assert.throws(() => validatePropertyValueClient('server-port', '0'), /outside supported range/);
  assert.throws(() => validatePropertyValueClient('server-port', 'abc'), /Invalid integer property value/);
  assert.throws(() => validatePropertyValueClient('pvp', 'yes'), /Invalid boolean property value/);
  assert.throws(() => validatePropertyValueClient('difficulty', 'impossible'), /Invalid choice property value/);
  assert.throws(() => validatePropertyValueClient('motd', 'bad\\'), /Invalid property key or value/);

  assert.doesNotThrow(() => validatePropertyValueClient('server-port', '25565'));
  assert.doesNotThrow(() => validatePropertyValueClient('max-chained-neighbor-updates', '-1'));
  assert.doesNotThrow(() => validatePropertyValueClient('difficulty', '2'));
  assert.doesNotThrow(() => validatePropertyValueClient('level-type', 'biomesoplenty:overworld'));
  assert.doesNotThrow(() => validatePropertyValueClient('custom.mod.flag', 'true'));
});

test('normalizePropertySchema adopts server schema when provided', () => {
  const custom = normalizePropertySchema({
    booleanKeys: ['custom-bool'],
    enumValues: { difficulty: ['easy', 'hard'] },
    intRanges: { 'server-port': [1024, 65535] },
  });
  assert.equal(custom.booleanKeys.has('custom-bool'), true);
  assert.equal(custom.booleanKeys.has('pvp'), false);
  assert.deepEqual(getPropertyKind('custom-bool', 'anything', custom), { kind: 'boolean' });
  assert.throws(() => validatePropertyValueClient('server-port', '80', custom), /outside supported range/);
});

test('UI has zero innerHTML/unsafe DOM sinks and includes open level-type preset datalist', async () => {
  const appSource = await readFile(new URL('../src/ui/app.js', import.meta.url), 'utf8');
  const htmlSource = await readFile(new URL('../src/ui/index.html', import.meta.url), 'utf8');
  assert.equal(/\binnerHTML\b|\bouterHTML\b|\binsertAdjacentHTML\b|document\.write/.test(appSource), false);
  assert.equal(/\binnerHTML\b|\bouterHTML\b|\binsertAdjacentHTML\b|<script(?![^>]*src="\/app\.js")/.test(htmlSource), false);
  assert.match(htmlSource, /<datalist id="levelTypePresets">/);
});

test('3-language parity holds across dict and all §3.4 frozen error strings and diagnoses.eula', () => {
  const enKeys = Object.keys(dict.en).sort();
  assert.deepEqual(Object.keys(dict.tr).sort(), enKeys);
  assert.deepEqual(Object.keys(dict.ru).sort(), enKeys);

  const requiredUiKeys = [
    'backupLegacyWarning',
    'confirmLegacyRestore',
    'backupLiveWarning',
    'backupVerifiedBadge',
    'backupUnverifiedBadge',
    'failureEula',
    'failurePort',
    'failureJava',
    'failureCorruptJar',
    'failureLocked',
    'forceStop',
  ];
  for (const key of requiredUiKeys) {
    assert.ok(dict.en[key], `en missing ${key}`);
    assert.ok(dict.tr[key], `tr missing ${key}`);
    assert.ok(dict.ru[key], `ru missing ${key}`);
  }

  const frozenErrors = [
    'Invalid boolean property value',
    'Invalid choice property value',
    'Invalid integer property value',
    'Integer property value is outside supported range',
    'Invalid property key or value',
    'Insufficient disk space for backup',
    'Backup manifest is corrupt',
    'Backup is incomplete',
    'Unverified legacy backup requires explicit confirmation',
    'Configured JAVA_HOME does not contain a valid java executable',
    'Java executable not found',
    'The configured server port is already in use',
    'Server folder is already in use by another VoxelHelm session',
    'Server folder is already locked by another VoxelHelm process',
    'Server EULA has not been accepted',
    'Accept eula.txt manually to start this server',
    'Server is already starting, running, or stopping',
    'Server did not stop within 60 seconds; stop timed out',
  ];
  for (const msg of frozenErrors) {
    assert.notEqual(technical(msg, 'tr'), msg, `tr missing translation for: ${msg}`);
    assert.notEqual(technical(msg, 'ru'), msg, `ru missing translation for: ${msg}`);
  }

  const eulaItem = { code: 'eula', cause: 'EULA not accepted', solution: 'Accept manually' };
  assert.notEqual(diagnosis(eulaItem, 'tr')[0], eulaItem.cause);
  assert.notEqual(diagnosis(eulaItem, 'ru')[0], eulaItem.cause);
  assert.equal(formatFailureMessage('eula-not-accepted', 'en'), dict.en.failureEula);
  assert.equal(formatBackupWarnings([{ code: 'live-server-warning', message: 'session.lock' }], 'en')[0], dict.en.backupLiveWarning);
});

test('DOM flow rejects invalid port without losing input, keeps custom boolean-looking key as string, and accepts custom level-type', async (t) => {
  const apiCalls = [];
  const { byId } = createDomHarness(t, async (action, data) => {
    apiCalls.push({ action, data });
    if (action === 'properties-read') {
      return {
        result: {
          exists: true,
          schema: {
            booleanKeys: [...PROPERTY_SCHEMA.booleanKeys],
            enumValues: PROPERTY_SCHEMA.enumValues,
            intRanges: PROPERTY_SCHEMA.intRanges,
          },
          entries: [
            { key: 'server-port', value: '25565' },
            { key: 'custom.mod.flag', value: 'true' },
            { key: 'level-type', value: 'minecraft:normal' },
          ],
        },
      };
    }
    if (action === 'property') {
      return { result: { backup: 'server.properties.vh-backup-1' } };
    }
    if (action === 'property-history') {
      return { result: [] };
    }
    return { result: { ok: true } };
  });

  // 1. Trigger select to load properties and server schema
  byId.get('folder').value = 'C:\\mc-server';
  byId.get('select').click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(getActivePropertySchema().booleanKeys.has('pvp'), true);

  // 2. Reject invalid port 99999 before confirm/API call and preserve user input
  byId.get('propertyKey').value = 'server-port';
  byId.get('propertyKey').dispatch('input');
  assert.equal(byId.get('propControlNum').hidden, false);
  byId.get('propControlNum').value = '99999';
  byId.get('propControlNum').dispatch('input');
  byId.get('propertySave').click();
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(apiCalls.some((c) => c.action === 'property'), false);
  assert.match(byId.get('notice').textContent, /outside supported range/);
  assert.equal(byId.get('propertyKey').value, 'server-port');
  assert.equal(byId.get('propertyValue').value, '99999');
  assert.equal(byId.get('propControlNum').value, '99999');

  // 3. Unknown custom key with 'true' stays string editor (text input visible, bool control hidden)
  byId.get('propertyKey').value = 'custom.mod.flag';
  byId.get('propertyValue').value = 'true';
  byId.get('propertyKey').dispatch('input');
  assert.equal(byId.get('propertyValue').hidden, false);
  assert.equal(byId.get('propControlBool').hidden, true);
  assert.equal(byId.get('propTypeBadge').textContent, dict.en.propTypeString);

  // 4. level-type uses text input with levelTypePresets datalist and accepts custom/modded value
  byId.get('propertyKey').value = 'level-type';
  byId.get('propertyValue').value = 'biomesoplenty:overworld';
  byId.get('propertyKey').dispatch('input');
  assert.equal(byId.get('propertyValue').hidden, false);
  assert.equal(byId.get('propControlEnum').hidden, true);
  assert.equal(byId.get('propertyValue').getAttribute('list'), 'levelTypePresets');

  byId.get('propertySave').click();
  await new Promise((r) => setTimeout(r, 10));
  byId.get('confirmOk').click();
  await new Promise((r) => setTimeout(r, 20));
  const saved = apiCalls.find((c) => c.action === 'property');
  assert.deepEqual(saved?.data, { key: 'level-type', value: 'biomesoplenty:overworld' });
});

test('DOM flow enforces legacy unverified confirmation with allowUnverified: true, surfaces live warnings, and renders lastFailureCode', async (t) => {
  const apiCalls = [];
  let statusPayload = {
    selected: 'C:\\mc-server',
    running: false,
    serverState: 'crashed',
    lastFailureCode: 'eula-not-accepted',
    lines: [],
    usage: { cpu: 10, ram: 40 },
    processUsage: null,
    tickMetrics: null,
    backupSchedule: null,
    appMemory: 64 * 1048576,
  };

  const { byId } = createDomHarness(t, async (action, data) => {
    apiCalls.push({ action, data });
    if (action === 'backup-verify') {
      return {
        result: {
          verified: false,
          legacy: true,
          warning: 'Legacy backup has no integrity manifest; files could not be verified before restore.',
          files: 4,
        },
      };
    }
    if (action === 'restore') {
      return {
        result: {
          path: data.destination,
          warnings: [{ code: 'legacy-unverified-backup', message: 'Legacy backup' }],
        },
      };
    }
    if (action === 'backup') {
      return {
        result: {
          path: data.destination,
          warnings: [{ code: 'live-server-warning', message: 'Server session.lock detected' }],
        },
      };
    }
    if (action === 'status') {
      return { result: statusPayload };
    }
    return { result: { ok: true } };
  });

  // 1. Legacy restore: cancel first -> must NOT send restore
  byId.get('source').value = 'C:\\backups\\legacy-world';
  byId.get('destination').value = 'C:\\restored\\world-1';
  byId.get('restore').click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(byId.get('confirmDialog').open, true);
  assert.match(byId.get('backupVerifyResult').textContent, new RegExp(dict.en.backupUnverifiedBadge));
  assert.equal(byId.get('backupVerifyResult').textContent.includes(dict.en.backupVerifiedBadge), false);
  byId.get('confirmCancel').click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(apiCalls.some((c) => c.action === 'restore'), false);

  // 2. Legacy restore: confirm -> sends restore with allowUnverified: true
  byId.get('restore').click();
  await new Promise((r) => setTimeout(r, 10));
  byId.get('confirmOk').click();
  await new Promise((r) => setTimeout(r, 20));
  const restoreCall = apiCalls.find((c) => c.action === 'restore');
  assert.deepEqual(restoreCall?.data, {
    source: 'C:\\backups\\legacy-world',
    destination: 'C:\\restored\\world-1',
    allowUnverified: true,
  });

  // 3. Live-server warning surfaced on backup
  byId.get('backup').click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(byId.get('backupWarnings').hidden, false);
  assert.equal(byId.get('backupWarnings').textContent, dict.en.backupLiveWarning);

  // 4. Lifecycle failure rendering for EULA, port-in-use, bad-java, corrupt-jar, folder-locked
  await refreshStatus();
  assert.equal(byId.get('status').textContent, dict.en.crashed);
  assert.equal(byId.get('lifecycleFailure').hidden, false);
  assert.equal(byId.get('lifecycleFailure').textContent, dict.en.failureEula);
  assert.equal(byId.get('railFailure').textContent, dict.en.failureEula);

  for (const [code, expectedKey] of [
    ['port-in-use', 'failurePort'],
    ['bad-java', 'failureJava'],
    ['corrupt-jar', 'failureCorruptJar'],
    ['folder-locked', 'failureLocked'],
  ]) {
    statusPayload = { ...statusPayload, lastFailureCode: code };
    await refreshStatus();
    assert.equal(byId.get('lifecycleFailure').textContent, dict.en[expectedKey]);
  }
});

test('translation dictionary lookups ignore Object.prototype keys', () => {
  for (const protoKey of ['constructor', 'toString', '__proto__', 'valueOf']) {
    assert.equal(technical(protoKey, 'tr', protoKey), protoKey);
    assert.deepEqual(diagnosis({ code: protoKey, cause: 'c', solution: 's' }, 'tr'), ['c', 's']);
    assert.equal(findingText({ kind: protoKey, reason: 'raw reason' }, 'ru'), 'raw reason');
  }
});

test('benchmark controls capture samples and compare persisted measurements', async t => {
  const captures = [], comparisons = [];
  const { byId } = createDomHarness(t, async (action, data) => {
    if (action === 'benchmark-capture') { captures.push(data.label); return { result: { id: data.label } }; }
    if (action === 'benchmark-list') return { result: [{ id: 'after-id', label: 'after' }, { id: 'before-id', label: 'baseline' }] };
    if (action === 'benchmark-compare') { comparisons.push(data); return { result: { metrics: { tps1m: { before: 18, after: 20 } } } }; }
    return { result: {} };
  });
  byId.get('benchmarkBaseline').click();
  await new Promise(resolve => setTimeout(resolve, 20));
  byId.get('benchmarkAfter').click();
  await new Promise(resolve => setTimeout(resolve, 20));
  byId.get('benchmarkCompare').click();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(captures, ['baseline', 'after']);
  assert.deepEqual(comparisons, [{ baselineId: 'before-id', afterId: 'after-id' }]);
  assert.match(byId.get('benchmarkResult').textContent, /18 → 20/);
});

test('memory recommendation validates input and displays advisory JVM arguments', async t => {
  const calls = [];
  const { byId } = createDomHarness(t, async (action, data) => {
    if (action === 'jvm-memory-recommendation') { calls.push(data); return { result: { status: 'constrained', suggestedArgs: ['-Xms512M', '-Xmx1024M'] } }; }
    return { result: {} };
  });
  byId.get('memoryPlayers').value = '-1'; byId.get('memoryMods').value = '5';
  byId.get('memoryRecommend').click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(calls.length, 0); assert.match(byId.get('memoryResult').textContent, /whole numbers/);
  byId.get('memoryPlayers').value = '10'; byId.get('memoryRecommend').click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(calls, [{ expectedPlayers: 10, modCount: 5 }]);
  assert.match(byId.get('memoryResult').textContent, /-Xmx1024M/);
  assert.match(byId.get('memoryResult').textContent, /limits/);
});

test('local security scan starts and displays scoped job findings as text', async t => {
  const calls = [];
  const { byId } = createDomHarness(t, async (action, data) => {
    if (action === 'security-scan-start') { calls.push([action, data]); return { result: { jobId: 'scan-one', status: 'running', phase: 'inventory', completed: 0, total: 1 } }; }
    if (action === 'security-scan-status') { calls.push([action, data]); return { result: { status: 'succeeded', phase: 'completed', completed: 1, total: 1, result: { files: [{ file: 'mod.jar', status: 'identified', nestedCoverage: 'none' }], advisories: [{ name: 'g:a', version: '1', vulnerabilities: [{ id: 'CVE-123' }], complete: true }] } } }; }
    return { result: {} };
  });
  byId.get('securityInventory').click(); await new Promise(resolve => setTimeout(resolve, 20));
  byId.get('securityRefresh').click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(calls, [['security-scan-start', { mode: 'inventory' }], ['security-scan-status', { jobId: 'scan-one' }]]);
  assert.match(byId.get('securityResult').textContent, /mod\.jar: identified/);
  assert.match(byId.get('securityResult').textContent, /CVE-123/);
});

test('a delayed security job response does not replace the newly selected server view', async t => {
  let finishStart, entered;
  const started = new Promise(resolve => { entered = resolve; });
  const { byId } = createDomHarness(t, async action => {
    if (action === 'security-scan-start') { entered(); return new Promise(resolve => { finishStart = resolve; }); }
    if (action === 'properties-read') return { result: { exists: true, entries: [] } };
    if (action === 'property-history') return { result: [] };
    return { result: { ok: true } };
  });
  byId.get('securityInventory').click();
  await started;
  byId.get('folder').value = 'C:\\different-server';
  byId.get('select').click();
  await new Promise(resolve => setTimeout(resolve, 30));
  finishStart({ result: { jobId: 'old-job', status: 'running', phase: 'inventory', completed: 0, total: 1 } });
  await new Promise(resolve => setTimeout(resolve, 30));
  byId.get('securityRefresh').click();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.match(byId.get('securityResult').textContent, /Start a scan first/);
});

test('automation controls require managed backup confirmation and create the selected event rule', async t => {
  const calls = [];
  const { byId } = createDomHarness(t, async (action, data) => {
    if (action === 'automation-rule-create') { calls.push(data); return { result: { id: 'rule-one' } }; }
    if (action === 'automation-list') return { result: { rules: [], historyError: null } };
    return { result: {} };
  });
  byId.get('automationPreset').value = 'backup-stop';
  byId.get('automationDestination').value = 'C:\\backups';
  byId.get('automationCreate').click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(calls.length, 0); assert.match(byId.get('automationRules').textContent, /confirm managed-only/);
  byId.get('automationManaged').checked = true;
  byId.get('automationCreate').click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(byId.get('confirmDialog').open, true);
  byId.get('confirmOk').click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(calls, [{ confirmed: true, action: 'backup.create', params: { destination: 'C:\\backups', managedOnly: true }, trigger: { type: 'event', event: 'server.stopped' } }]);
});

test('verified recovery control asks for confirmation and displays job status', async t => {
  const calls = [];
  const { byId } = createDomHarness(t, async (action, data) => {
    if (action === 'backup-recovery-start') { calls.push(data); return { result: { jobId: 'recovery-one', status: 'running', phase: 'queued' } }; }
    if (action === 'backup-recovery-status') return { result: { status: 'succeeded', phase: 'completed', result: { destination: 'recovered-copy' } } };
    return { result: {} };
  });
  for (const [id, value] of [['recoveryBackupRoot', 'backups'], ['recoveryRoot', 'recovery'], ['recoverySnapshot', 'snapshot'], ['recoveryName', 'copy']]) byId.get(id).value = value;
  byId.get('recoveryStart').click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(calls.length, 0); assert.equal(byId.get('confirmDialog').open, true);
  byId.get('confirmOk').click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(calls, [{ backupRoot: 'backups', recoveryRoot: 'recovery', snapshotName: 'snapshot', destinationName: 'copy', confirmed: true }]);
  byId.get('recoveryRefresh').click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.match(byId.get('recoveryResult').textContent, /succeeded.*recovered-copy/);
});

test('retention requires an unchanged preview and confirms the exact candidate list', async t => {
  const applies = [];
  const { byId } = createDomHarness(t, async (action, data) => {
    if (action === 'backup-retention-preview') return { result: { keep: [{ name: 'keep' }], candidates: [{ name: 'old-one' }, { name: 'old-two' }], unverified: [], excluded: [], ticket: 'ticket-one' } };
    if (action === 'backup-retention-apply') { applies.push(data); return { result: { quarantineId: 'q-one' } }; }
    return { result: {} };
  });
  for (const [id, value] of [['retentionRoot', 'backup-root'], ['retentionKeep', '3'], ['retentionDaily', '7'], ['retentionWeekly', '4'], ['retentionMonthly', '3']]) byId.get(id).value = value;
  byId.get('retentionPreview').click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.match(byId.get('retentionResult').textContent, /old-one, old-two/);
  byId.get('retentionKeep').value = '4'; byId.get('retentionApply').click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(applies.length, 0); assert.match(byId.get('retentionResult').textContent, /Preview/);
  byId.get('retentionKeep').value = '3'; byId.get('retentionPreview').click(); await new Promise(resolve => setTimeout(resolve, 20));
  byId.get('retentionApply').click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.match(byId.get('confirmDetail').textContent, /old-one\nold-two/);
  byId.get('confirmOk').click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(applies, [{ ticket: 'ticket-one', confirmed: true }]);
});

test('retention purge displays exact quarantined snapshots before irreversible confirmation', async t => {
  const actions = [];
  const { byId } = createDomHarness(t, async (action, data) => {
    actions.push(action);
    if (action === 'backup-retention-quarantine-list') return { result: [{ quarantineId: 'q-one', snapshots: ['old-one', 'old-two'] }] };
    return { result: {} };
  });
  byId.get('retentionRoot').value = 'backup-root';
  byId.get('retentionList').click(); await new Promise(resolve => setTimeout(resolve, 20));
  const row = byId.get('retentionQuarantines').children[0];
  row.children[2].click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.match(byId.get('confirmDetail').textContent, /backup-root\nold-one\nold-two/);
  assert.match(byId.get('confirmMessage').textContent, /Permanently delete/);
  byId.get('confirmCancel').click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(actions.includes('backup-retention-quarantine-purge'), false);
});

test('container enrollment confirms the reviewed executable and container ID', async t => {
  const enrollments = [], hash = 'a'.repeat(64), id = 'b'.repeat(64);
  const { byId } = createDomHarness(t, async (action, data) => {
    if (action === 'docker-preview') return { result: { executable: data.executable, sha256: hash, size: 123 } };
    if (action === 'docker-enroll') { enrollments.push(data); return { result: { containerId: data.containerId, sha256: data.sha256 } }; }
    return { result: {} };
  });
  byId.get('containerExecutable').value = 'C:\\docker.exe'; byId.get('containerId').value = id;
  byId.get('containerPreview').click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.match(byId.get('containerResult').textContent, /SHA-256/);
  byId.get('containerEnroll').click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.match(byId.get('confirmDetail').textContent, new RegExp(id));
  byId.get('confirmOk').click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(enrollments, [{ executable: 'C:\\docker.exe', sha256: hash, containerId: id, confirmed: true }]);
});

test('machine enrollment confirms reviewed SSH identity and host-key fingerprints', async t => {
  const enrollments = [];
  const { byId } = createDomHarness(t, async (action, data) => {
    if (action === 'machine-preview') return { result: { host: data.host, user: data.user, port: data.port, service: data.service, knownHostsSha256: 'a'.repeat(64), identitySha256: 'b'.repeat(64) } };
    if (action === 'machine-enroll') { enrollments.push(data); return { result: {} }; }
    if (action === 'machine-list') return { result: [] };
    return { result: {} };
  });
  for (const [id, value] of [['machineId', 'machine-one'], ['sshHost', 'example.invalid'], ['sshUser', 'server'], ['sshPort', '22'], ['service', 'minecraft.service'], ['sshKnownHosts', 'known'], ['sshIdentity', 'identity']]) byId.get(id).value = value;
  byId.get('machinePreview').click(); await new Promise(resolve => setTimeout(resolve, 20));
  byId.get('machineEnroll').click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.match(byId.get('confirmDetail').textContent, /known_hosts SHA-256/);
  byId.get('confirmOk').click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(enrollments.length, 1); assert.equal(enrollments[0].confirmed, true);
  assert.equal(enrollments[0].knownHostsSha256, 'a'.repeat(64));
});

test('credential controls issue only after confirmation and show the token once', async t => {
  const issued = [];
  const { byId } = createDomHarness(t, async (action, data) => {
    if (action === 'access-context') return { result: { serverId: 'server-one', selected: 'C:\\server-one' } };
    if (action === 'access-credential-create') { issued.push(data); return { result: { token: 'one-time-secret' } }; }
    if (action === 'properties-read') return { result: { exists: true, entries: [] } };
    if (action === 'property-history') return { result: [] };
    return { result: { ok: true } };
  });
  byId.get('folder').value = 'C:\\server-one'; byId.get('select').click(); await new Promise(resolve => setTimeout(resolve, 20));
  byId.get('accessLabel').value = 'reader'; byId.get('accessRole').value = 'viewer'; byId.get('accessHours').value = '24';
  byId.get('accessCreate').click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(issued.length, 0); assert.equal(byId.get('confirmDialog').open, true);
  byId.get('confirmOk').click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(issued, [{ label: 'reader', grants: [{ role: 'viewer', serverId: 'server-one' }], ttlSeconds: 86400 }]);
  assert.equal(byId.get('accessSecret').value, 'one-time-secret');
});

test('trusted plugin controls confirm pinned peer and bind dispatch to the reviewed connection', async t => {
  const calls = [], fingerprint = 'a'.repeat(64), manifest = { id: 'example', commands: [{ name: 'inspect', permission: 'server.read' }], events: [] };
  const { byId } = createDomHarness(t, async (action, data) => {
    if (action === 'plugin-connect') { calls.push([action, data]); return { result: { pluginId: 'example' } }; }
    if (action === 'plugin-list') return { result: [{ pluginId: 'example', port: 1234, fingerprint, connectionId: 'connection-one', manifest }] };
    if (action === 'plugin-dispatch') { calls.push([action, data]); return { result: { jobId: 'job-one', status: 'running' } }; }
    return { result: {} };
  });
  byId.get('pluginPort').value = '1234'; byId.get('pluginFingerprint').value = fingerprint; byId.get('pluginManifest').value = JSON.stringify(manifest);
  byId.get('pluginConnect').click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.match(byId.get('confirmDetail').textContent, /server.read/); byId.get('confirmOk').click(); await new Promise(resolve => setTimeout(resolve, 20));
  byId.get('pluginKind').value = 'command'; byId.get('pluginOperation').value = 'inspect'; byId.get('pluginPayload').value = '{"x":1}';
  byId.get('pluginDispatch').click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.match(byId.get('confirmDetail').textContent, /SHA-256/); byId.get('confirmOk').click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(calls[0][1].confirmed, true); assert.equal(calls[1][1].expectedConnectionId, 'connection-one');
  assert.deepEqual(calls[1][1].payload, { x: 1 });
});

test('status restores selected-server context after a desktop reload', async t => {
  const issued = [];
  const { byId } = createDomHarness(t, async (action, data) => {
    if (action === 'status') return { result: { selected: 'C:\\restored-server', running: false, serverState: 'stopped', lines: [], usage: { cpu: 0, ram: 0 }, processUsage: null, tickMetrics: null, backupSchedule: null, appMemory: 0 } };
    if (action === 'access-context') return { result: { serverId: 'restored-id', selected: 'C:\\restored-server' } };
    if (action === 'access-credential-create') { issued.push(data); return { result: { token: 'secret' } }; }
    return { result: {} };
  });
  await refreshStatus();
  byId.get('accessLabel').value = 'reader'; byId.get('accessRole').value = 'viewer'; byId.get('accessHours').value = '1';
  byId.get('accessCreate').click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(byId.get('confirmDialog').open, true);
  byId.get('confirmOk').click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(issued[0].grants[0].serverId, 'restored-id');
});

test('late status cannot overwrite a newer explicit server selection', async t => {
  let finishStatus, entered;
  const started = new Promise(resolve => { entered = resolve; });
  const { byId } = createDomHarness(t, async action => {
    if (action === 'status') { entered(); return new Promise(resolve => { finishStatus = resolve; }); }
    if (action === 'access-context') return { result: { serverId: 'new-server-id', selected: 'C:\\new-server' } };
    if (action === 'properties-read') return { result: { exists: true, entries: [] } };
    if (action === 'property-history') return { result: [] };
    return { result: { ok: true } };
  });
  const status = refreshStatus(); await started;
  byId.get('folder').value = 'C:\\new-server'; byId.get('select').click(); await new Promise(resolve => setTimeout(resolve, 20));
  finishStatus({ result: { selected: 'C:\\old-server', running: false, usage: { cpu: 0, ram: 0 }, lines: [], appMemory: 0 } }); await status;
  byId.get('accessLabel').value = 'reader'; byId.get('accessRole').value = 'viewer'; byId.get('accessHours').value = '1';
  byId.get('accessCreate').click(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.match(byId.get('confirmDetail').textContent, /new-server/);
  assert.doesNotMatch(byId.get('confirmDetail').textContent, /old-server/);
  byId.get('confirmCancel').click();
});
