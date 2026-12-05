import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  PROPERTY_SCHEMA,
  findSimpleProperty,
  readPropertyFile,
  replacePropertyFile,
  updateProperty,
  validatePropertyValue,
} from '../src/properties.js';
import { repairDistances } from '../src/tuning.js';
import { propertyTransactions } from '../src/transactions.js';
import { detectEnvironment, resolveJava, resolveJavaStrict, verifyJavaExecutable } from '../src/environment.js';
import { diagnoseFile } from '../src/doctor.js';

test('PROPERTY_SCHEMA exposes expected boolean, enum, and integer definitions with open level-type', () => {
  assert.equal(PROPERTY_SCHEMA.booleanKeys.size, 28);
  assert.ok(PROPERTY_SCHEMA.booleanKeys.has('pvp'));
  assert.ok(PROPERTY_SCHEMA.booleanKeys.has('online-mode'));
  assert.ok(PROPERTY_SCHEMA.booleanKeys.has('use-native-transport'));

  assert.deepEqual(Object.keys(PROPERTY_SCHEMA.enumValues).sort(), ['difficulty', 'gamemode']);
  assert.equal(Object.hasOwn(PROPERTY_SCHEMA.enumValues, 'level-type'), false);

  assert.equal(Object.keys(PROPERTY_SCHEMA.intRanges).length, 16);
  assert.deepEqual(PROPERTY_SCHEMA.intRanges['server-port'], [1, 65535]);
  assert.deepEqual(PROPERTY_SCHEMA.intRanges['view-distance'], [2, 32]);
  assert.deepEqual(PROPERTY_SCHEMA.intRanges['simulation-distance'], [3, 32]);
  assert.deepEqual(PROPERTY_SCHEMA.intRanges['max-chained-neighbor-updates'], [-1, 10000000]);
});

test('validatePropertyValue enforces typed constraints while preserving unknown custom keys and level-type', () => {
  // Valid typed values
  assert.doesNotThrow(() => validatePropertyValue('server-port', '1'));
  assert.doesNotThrow(() => validatePropertyValue('server-port', '25565'));
  assert.doesNotThrow(() => validatePropertyValue('server-port', '65535'));
  assert.doesNotThrow(() => validatePropertyValue('simulation-distance', '3'));
  assert.doesNotThrow(() => validatePropertyValue('simulation-distance', '32'));
  assert.doesNotThrow(() => validatePropertyValue('view-distance', '2'));
  assert.doesNotThrow(() => validatePropertyValue('max-chained-neighbor-updates', '-1'));
  assert.doesNotThrow(() => validatePropertyValue('max-chained-neighbor-updates', '10000000'));
  assert.doesNotThrow(() => validatePropertyValue('pvp', 'true'));
  assert.doesNotThrow(() => validatePropertyValue('pvp', 'false'));
  assert.doesNotThrow(() => validatePropertyValue('difficulty', 'hard'));
  assert.doesNotThrow(() => validatePropertyValue('difficulty', '3'));
  assert.doesNotThrow(() => validatePropertyValue('gamemode', 'spectator'));

  // Open string keys & custom level-type
  assert.doesNotThrow(() => validatePropertyValue('level-type', 'terralith:overworld'));
  assert.doesNotThrow(() => validatePropertyValue('custom.mod.flag', 'true'));
  assert.doesNotThrow(() => validatePropertyValue('motd', ''));
  assert.doesNotThrow(() => validatePropertyValue('custom.path', 'foo\\\\'));

  // Invalid integer ports & ranges
  for (const badPort of ['0', '65536', '99999', '-1', '999999999999999999999']) {
    assert.throws(() => validatePropertyValue('server-port', badPort), /Integer property value is outside supported range/);
  }
  for (const nonInt of ['abc', '25565.5', ' 25565', '', '1e3']) {
    assert.throws(() => validatePropertyValue('server-port', nonInt), /Invalid integer property value/);
  }
  assert.throws(() => validatePropertyValue('simulation-distance', '2'), /Integer property value is outside supported range/);
  assert.throws(() => validatePropertyValue('max-chained-neighbor-updates', '-2'), /Integer property value is outside supported range/);

  // Invalid booleans & enums
  for (const badBool of ['yes', '1', 'TRUE', '']) {
    assert.throws(() => validatePropertyValue('online-mode', badBool), /Invalid boolean property value/);
  }
  assert.throws(() => validatePropertyValue('difficulty', 'impossible'), /Invalid choice property value/);
  assert.throws(() => validatePropertyValue('gamemode', 'godmode'), /Invalid choice property value/);

  // Invalid key/value syntax
  assert.throws(() => validatePropertyValue('', 'x'), /Invalid property key or value/);
  assert.throws(() => validatePropertyValue('bad key', 'x'), /Invalid property key or value/);
  assert.throws(() => validatePropertyValue(null, 'x'), /Invalid property key or value/);
  assert.throws(() => validatePropertyValue('motd', 123), /Invalid property key or value/);
  assert.throws(() => validatePropertyValue('motd', 'a\nb'), /Invalid property key or value/);
  assert.throws(() => validatePropertyValue('motd', 'a\0b'), /Invalid property key or value/);
  assert.throws(() => validatePropertyValue('motd', 'trail\\'), /Invalid property key or value/);
  assert.throws(() => validatePropertyValue('motd', 'x'.repeat(4097)), /Invalid property key or value/);
});

test('updateProperty rejects invalid typed inputs before reading, backing up, or writing disk', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-prop-val-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'server.properties');
  const original =
    '# header\r\nserver-port=25565\r\npvp=true\ndifficulty=normal\rlevel-type=minecraft:normal\r\ncustom.mod.flag=false\n';
  await fs.writeFile(file, original, 'utf8');

  let recorded = 0;
  const recordSpy = () => async () => {
    recorded++;
  };

  await assert.rejects(updateProperty(file, 'server-port', '99999', recordSpy('server-port')), /outside supported range/);
  await assert.rejects(updateProperty(file, 'server-port', '0', recordSpy('server-port')), /outside supported range/);
  await assert.rejects(updateProperty(file, 'server-port', '65536', recordSpy('server-port')), /outside supported range/);
  await assert.rejects(updateProperty(file, 'server-port', '12.5', recordSpy('server-port')), /Invalid integer property value/);
  await assert.rejects(updateProperty(file, 'server-port', 'notaport', recordSpy('server-port')), /Invalid integer property value/);
  await assert.rejects(updateProperty(file, 'pvp', 'maybe', recordSpy('pvp')), /Invalid boolean property value/);
  await assert.rejects(updateProperty(file, 'difficulty', 'insane', recordSpy('difficulty')), /Invalid choice property value/);
  await assert.rejects(updateProperty(file, 'simulation-distance', '2', recordSpy('simulation-distance')), /outside supported range/);

  // Validation runs before file access: nonexistent file still reports validation error, not ENOENT
  await assert.rejects(
    updateProperty(path.join(dir, 'missing.properties'), 'server-port', '99999', recordSpy('server-port')),
    /outside supported range/
  );

  assert.equal(recorded, 0);
  assert.equal(await fs.readFile(file, 'utf8'), original);
  assert.deepEqual(await fs.readdir(dir), ['server.properties']);
});

test('updateProperty preserves mixed line endings, unknown custom keys, level-type, and backup/rollback', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-prop-ok-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const serverDir = path.join(dir, 'server');
  const journalDir = path.join(dir, 'journal');
  await fs.mkdir(serverDir);
  const file = path.join(serverDir, 'server.properties');
  const initial = 'server-port=25565\r\nlevel-type=minecraft:normal\ncustom.mod.flag=false\r';
  await fs.writeFile(file, initial, 'utf8');

  const tx = propertyTransactions(journalDir, serverDir);
  const backup1 = await updateProperty(file, 'server-port', '25566', tx.record('server-port'));
  assert.equal(await fs.readFile(backup1, 'utf8'), initial);
  await updateProperty(file, 'level-type', 'modded:skyblock', tx.record('level-type'));
  await updateProperty(file, 'custom.mod.flag', 'true', tx.record('custom.mod.flag'));

  const expected = 'server-port=25566\r\nlevel-type=modded:skyblock\ncustom.mod.flag=true\r';
  assert.equal(await fs.readFile(file, 'utf8'), expected);
  assert.equal(findSimpleProperty(expected, 'custom.mod.flag')?.value, 'true');

  const { contents } = await readPropertyFile(file);
  const backup2 = await replacePropertyFile(file, contents, Buffer.from(expected));
  assert.equal(await fs.readFile(backup2, 'utf8'), expected);

  const history = await tx.history();
  assert.equal(history.length, 3);
  await tx.undo(history[0].id);
  assert.equal(await fs.readFile(file, 'utf8'), 'server-port=25566\r\nlevel-type=modded:skyblock\ncustom.mod.flag=false\r');
});

test('repairDistances clamps simulation-distance to [3, 32] and view-distance to [2, 32]', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-tune-clamp-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'server.properties');
  const journal = propertyTransactions(path.join(dir, 'history'), dir);

  // simulation-distance=2 is invalid (<3) while view-distance=2 is valid (>=2)
  await fs.writeFile(file, 'view-distance=2\r\nsimulation-distance=2\n', 'utf8');
  const proposals = await repairDistances(dir);
  assert.deepEqual(
    proposals.map(({ key, proposed }) => [key, proposed]),
    [['simulation-distance', 3]]
  );
  await repairDistances(dir, { key: 'simulation-distance', approval: proposals[0].ticket, record: journal.record });
  assert.equal(await fs.readFile(file, 'utf8'), 'view-distance=2\r\nsimulation-distance=3\n');

  // Valid boundary simulation-distance=3 produces no repairs; view-distance=1 clamps to 2
  await fs.writeFile(file, 'view-distance=1\nsimulation-distance=3\n', 'utf8');
  const viewOnly = await repairDistances(dir);
  assert.deepEqual(
    viewOnly.map(({ key, proposed }) => [key, proposed]),
    [['view-distance', 2]]
  );
});

test('resolveJava remains non-throwing while resolveJavaStrict and verifyJavaExecutable reject broken JAVA_HOME', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-java-strict-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const serverDir = path.join(dir, 'server');
  await fs.mkdir(serverDir);

  const missingHome = path.join(dir, 'missing-jdk');
  const emptyHome = path.join(dir, 'empty-jdk');
  const brokenHome = path.join(dir, 'broken-jdk');
  await fs.mkdir(path.join(emptyHome, 'bin'), { recursive: true });
  await fs.mkdir(path.join(brokenHome, 'bin'), { recursive: true });
  const exeName = process.platform === 'win32' ? 'java.exe' : 'java';
  const brokenBin = path.join(brokenHome, 'bin', exeName);
  await fs.writeFile(brokenBin, 'not a valid executable', 'utf8');

  // Non-throwing resolveJava() & detectEnvironment() do not throw when JAVA_HOME is broken
  const origJavaHome = process.env.JAVA_HOME;
  t.after(() => {
    if (origJavaHome === undefined) delete process.env.JAVA_HOME;
    else process.env.JAVA_HOME = origJavaHome;
  });

  process.env.JAVA_HOME = missingHome;
  await assert.doesNotReject(async () => resolveJava());
  const envResult = await detectEnvironment(serverDir);
  assert.ok(Array.isArray(envResult.evidence));

  // resolveJavaStrict() explicitly fails on invalid/missing/non-executable JAVA_HOME
  for (const badHome of [missingHome, emptyHome, brokenHome, 'relative/jdk']) {
    await assert.rejects(
      resolveJavaStrict({ ...process.env, JAVA_HOME: badHome }),
      /Configured JAVA_HOME does not contain a valid java executable/
    );
  }

  // verifyJavaExecutable() rejects non-absolute, .cmd/.bat, missing, directory, and broken files
  await assert.rejects(verifyJavaExecutable('java'), /Java executable not found/);
  await assert.rejects(verifyJavaExecutable(path.join(dir, 'java.cmd')), /Java executable not found/);
  await assert.rejects(verifyJavaExecutable(path.join(dir, 'java.bat')), /Java executable not found/);
  await assert.rejects(verifyJavaExecutable(path.join(dir, 'absent', exeName)), /Java executable not found/);
  await assert.rejects(verifyJavaExecutable(brokenHome), /Java executable not found/);
  await assert.rejects(verifyJavaExecutable(brokenBin), /.+/);

  // When PATH has no java and JAVA_HOME is unset, resolveJavaStrict rejects clearly
  await assert.rejects(resolveJavaStrict({ PATH: dir }), /Java executable not found/);

  // If system Java exists on PATH, verifyJavaExecutable and resolveJavaStrict succeed with it
  const systemJava = await resolveJava({ PATH: process.env.PATH || '' });
  if (systemJava) {
    assert.equal(await verifyJavaExecutable(systemJava), systemJava);
    const derivedHome = path.dirname(path.dirname(systemJava));
    const resolved = await resolveJavaStrict({ ...process.env, JAVA_HOME: derivedHome });
    assert.ok(resolved);
  }
});

test('diagnoseFile detects EULA failures without creating or modifying eula.txt', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-doctor-eula-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const logFile = path.join(dir, 'latest.log');
  const eulaFile = path.join(dir, 'eula.txt');
  await fs.writeFile(eulaFile, 'eula=false\n', 'utf8');
  await fs.writeFile(
    logFile,
    '[12:00:00] [main/INFO]: Starting minecraft server\n' +
      '[12:00:01] [main/WARN]: Failed to load eula.txt\n' +
      '[12:00:01] [main/INFO]: You need to agree to the EULA in order to run the server. Go to eula.txt for more info.\n',
    'utf8'
  );

  const report = await diagnoseFile(logFile);
  const eulaFinding = report.findings.find((f) => f.code === 'eula');
  assert.ok(eulaFinding);
  assert.equal(eulaFinding.confidence, 'high');
  assert.equal(eulaFinding.evidence[0].line, 2);
  assert.equal(eulaFinding.evidence[1].line, 3);
  assert.equal(await fs.readFile(eulaFile, 'utf8'), 'eula=false\n');
});
