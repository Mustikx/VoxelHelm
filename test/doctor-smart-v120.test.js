import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { SMART_DOCTOR_RULES, diagnoseFile, diagnoseText, scoreDiagnostics } from '../src/doctor.js';

const RULE_FIXTURES = [
  ['java-version', 'java', 'UnsupportedClassVersionError: compiled by a more recent Java Runtime (class file version 65.0), this version of the Java Runtime only recognizes up to 61.0'],
  ['memory', 'memory', 'Exception in thread "Server thread" java.lang.OutOfMemoryError: Java heap space'],
  ['missing-dependency', 'mods', "Mod 'lithium' requires version >=0.15.0 of fabricloader which is missing!"],
  ['mixin', 'mixin', 'org.spongepowered.asm.mixin.transformer.throwables.MixinTransformerError: Mixin apply failed sodium.mixins.json:ChunkMixin'],
  ['duplicate', 'mods', 'Duplicate mods found: fabric-api-0.91.0.jar and fabric-api-0.92.0.jar'],
  ['port', 'network', '[Server thread/WARN]: **** FAILED TO BIND TO PORT!'],
  ['disk', 'disk', 'java.io.IOException: No space left on device'],
  ['watchdog', 'performance', '[Server Watchdog/FATAL]: A single server tick took 60.05 seconds (should be max 0.05)'],
  ['plugin', 'plugins', '[Server thread/ERROR]: Failed to load plugin WorldGuard'],
  ['lag', 'performance', "[Server thread/WARN]: Can't keep up! Is the server overloaded? Running 2540ms or 50 ticks behind"],
  ['eula', 'permissions', '[ServerMain/ERROR]: You need to agree to the EULA in order to run the server. Go to eula.txt for more info.'],
  ['java-unrecognized-flag', 'java', "Unrecognized VM option 'UseConcMarkSweepGC'"],
  ['java-invalid-heap', 'java', 'Invalid maximum heap size: -Xmx16384Z'],
  ['java-module-inaccessible', 'java', 'java.lang.reflect.InaccessibleObjectException: Unable to make private field accessible: module java.base'],
  ['java-jni-link', 'java', 'java.lang.UnsatisfiedLinkError: no lwjgl in java.library.path'],
  ['java-gc-conflict', 'java', 'Error occurred during initialization of VM: Multiple garbage collectors selected'],
  ['java-32bit-limit', 'java', 'Error: Could not reserve enough space for 2097152KB object heap'],
  ['java-missing-jdk-tools', 'java', 'java.lang.NoClassDefFoundError: com/sun/tools/attach/VirtualMachine'],
  ['oom-gc-overhead', 'memory', 'java.lang.OutOfMemoryError: GC overhead limit exceeded'],
  ['oom-metaspace', 'memory', 'java.lang.OutOfMemoryError: Metaspace'],
  ['oom-direct-buffer', 'memory', 'java.lang.OutOfMemoryError: Direct buffer memory'],
  ['oom-native-thread', 'memory', 'java.lang.OutOfMemoryError: unable to create native thread: possibly out of memory'],
  ['oom-swap-paging', 'memory', 'Native memory allocation (mmap) failed: Out of memory'],
  ['oom-array-limit', 'memory', 'java.lang.OutOfMemoryError: Requested array size exceeds VM limit'],
  ['oom-linux-sigkill-137', 'memory', '/opt/java/bin/java terminated with exit code 137'],
  ['loader-wrong-fabric-forge', 'mods', 'Attempted to load a Forge mod on Fabric'],
  ['loader-mc-version-mismatch', 'mods', 'Mod create requires minecraft 1.20.1 only'],
  ['loader-client-only-dist', 'mods', 'Attempted to load class net/minecraft/client/gui/screens/Screen for invalid dist DEDICATED_SERVER'],
  ['loader-fml-loading-error', 'mods', 'net.minecraftforge.fml.ModLoadingException: Mod failed during initialization'],
  ['loader-quilt-resolution', 'mods', 'Quilt Loader could not resolve mod dependency graph'],
  ['loader-kotlin-missing', 'mods', 'java.lang.NoClassDefFoundError: kotlin/jvm/internal/Intrinsics'],
  ['loader-fabric-api-missing', 'mods', 'Mod iris requires fabric-api >=0.96.0'],
  ['loader-mod-version-range', 'mods', 'Incompatible mod found! Mod ID sodium version 0.5.8 conflicts with iris'],
  ['loader-sponge-conflict', 'mods', 'Mohist server encountered mixin error while initializing plugins'],
  ['mixin-inject-not-found', 'mixin', 'org.spongepowered.asm.mixin.injection.throwables.InvalidInjectionException: target was not found'],
  ['mixin-redirect-conflict', 'mixin', '@Redirect target net.minecraft.world.World.tick was already redirected'],
  ['mixin-overwrite-conflict', 'mixin', 'Critical injection failure in foo.mixins.json'],
  ['mixin-accessor-missing', 'mixin', 'org.spongepowered.asm.mixin.gen.throwables.InvalidAccessorException: field missing'],
  ['mixin-json-malformed', 'mixin', 'MixinException: Error parsing broken.mixins.json'],
  ['mixin-bootstrap-early', 'mixin', 'org.spongepowered.asm.launch.MixinSubsystemException: Failed to select Mixin service'],
  ['dep-noclassdef', 'dependencies', 'java.lang.NoClassDefFoundError: software/bernie/geckolib/animatable/GeoEntity'],
  ['dep-classnotfound', 'dependencies', 'java.lang.ClassNotFoundException: com.example.MissingApi'],
  ['dep-nosuchmethod', 'dependencies', "java.lang.NoSuchMethodError: 'void net.minecraft.server.MinecraftServer.tickChildren()'"],
  ['dep-nosuchfield', 'dependencies', 'java.lang.NoSuchFieldError: COMPASS'],
  ['dep-incompatible-class', 'dependencies', 'java.lang.IncompatibleClassChangeError: Found interface Foo, but class was expected'],
  ['dep-library-download-fail', 'dependencies', 'Failed to download library org.apache.commons:commons-lang3'],
  ['dep-circular-load', 'dependencies', 'InvalidPluginException: Circular plugin dependency detected'],
  ['config-toml-nightconfig', 'config', 'com.electronwill.nightconfig.core.io.ParsingException: Not enough data available in forge.toml'],
  ['config-yaml-syntax', 'config', "org.yaml.snakeyaml.scanner.ScannerException: found character '\\t' that cannot start any token"],
  ['config-json-syntax', 'config', 'com.google.gson.JsonSyntaxException: Expected colon near line 12'],
  ['config-properties-invalid', 'config', 'Invalid value for property view-distance in server.properties'],
  ['config-datapack-load', 'config', 'Failed to load datapacks, cannot proceed cleanly'],
  ['config-minimessage', 'config', 'MiniMessage ParsingException: unclosed formatting tag'],
  ['config-eula-parse', 'config', 'Failed to save eula.txt in server root'],
  ['config-level-seed-bad', 'config', 'Failed to parse seed from configuration'],
  ['net-bind-address-unavailable', 'network', 'java.net.BindException: Cannot assign requested address: bind'],
  ['net-rcon-bind', 'network', 'Could not start RCON listener on configured port'],
  ['net-query-bind', 'network', 'Query failed to initialize on UDP socket'],
  ['net-voicechat-udp', 'network', 'Simple Voice Chat failed to bind UDP socket'],
  ['net-socket-closed', 'network', 'java.net.SocketException: Socket closed'],
  ['net-epoll-fallback', 'network', 'Failed to initialize epoll; falling back to NIO'],
  ['net-netty-leak', 'network', "LEAK: ByteBuf.release() was not called before it's garbage-collected"],
  ['world-session-lock', 'world', 'session.lock: already locked (possibly by other Minecraft instance)'],
  ['world-corrupt-level-dat', 'world', 'Failed to load level.dat: ZipException: Not in GZIP format'],
  ['world-corrupt-chunk-mca', 'world', 'Failed to read chunk [12, -4] in r.0.-1.mca'],
  ['world-ticking-entity', 'world', 'net.minecraft.ReportedException: Exception ticking entity minecraft:zombie'],
  ['world-ticking-block', 'world', 'net.minecraft.ReportedException: Exception ticking block entity minecraft:hopper'],
  ['world-downgrade-unsupported', 'world', 'World was saved in a newer version (DataVersion 3955 unsupported)'],
  ['world-chunk-save-fail', 'world', 'Failed to save chunk [4, 5] in overworld'],
  ['world-corrupt-playerdata', 'world', 'Failed to load player data for 069a79f4-44e9-4726-a5be-fca90e38aaf5'],
  ['world-missing-dimension', 'world', 'Unknown dimension custom:sky_realm in level.dat'],
  ['world-entity-uuid-dup', 'world', 'Keeping entity minecraft:villager with duplicate UUID 1234-5678'],
  ['perf-thread-deadlock', 'performance', 'Found 1 Java-level deadlock: waiting for monitor lock'],
  ['perf-async-catcher', 'performance', 'java.lang.IllegalStateException: Asynchronous entity track!'],
  ['perf-spark-low-tps', 'performance', '[Server thread/INFO]: TPS from last 1m, 5m, 15m: 11.4, 12.8, 14.0'],
  ['perf-spark-high-mspt', 'performance', 'Tick durations (min/med/95%ile/max ms): 22.1/68.4/112.0/210.5'],
  ['perf-sync-chunk-stall', 'performance', 'Chunk generation took 4215ms on main thread'],
  ['perf-entity-spam', 'performance', 'Too many entities in spawn chunks (count=4200)'],
  ['disk-readonly-fs', 'disk', 'java.nio.file.FileSystemException: /srv/world: Read-only file system'],
  ['disk-too-many-files', 'disk', 'java.io.IOException: Too many open files (EMFILE)'],
  ['disk-win-file-locked', 'disk', 'The process cannot access the file because it is being used by another process.'],
  ['disk-quota-exceeded', 'disk', 'java.io.IOException: Disk quota exceeded'],
  ['disk-io-generic', 'disk', 'java.io.IOException: Input/output error'],
  ['disk-temp-unwritable', 'disk', 'java.io.IOException: Unable to create temporary file in java.io.tmpdir'],
  ['perm-access-denied', 'permissions', 'java.nio.file.AccessDeniedException: /srv/mc/server.properties'],
  ['perm-non-exec-binary', 'permissions', 'cannot execute binary file: Exec format error'],
  ['perm-security-manager', 'permissions', 'java.security.AccessControlException: access denied'],
  ['perm-root-warning', 'permissions', 'Running Minecraft as root is discouraged in production'],
  ['perm-ssl-truststore', 'permissions', 'javax.net.ssl.SSLHandshakeException: PKIX path building failed'],
  ['plugin-invalid-descriptor', 'plugins', 'org.bukkit.plugin.InvalidPluginException: Invalid plugin.yml in Demo.jar'],
  ['plugin-unknown-dependency', 'plugins', 'org.bukkit.plugin.UnknownDependencyException: Unknown dependency Vault'],
  ['plugin-api-version', 'plugins', 'Unsupported API version 1.21 for this Paper build'],
  ['plugin-already-enabled', 'plugins', 'Plugin already initialized: Essentials'],
  ['plugin-nms-obsolete', 'plugins', 'java.lang.UnsupportedOperationException: Unsupported CraftBukkit NMS net.minecraft.server.v1_19_R1'],
  ['plugin-nag-author', 'plugins', "Nag author(s): [Dev] of 'OldPlugin' about deprecated async chat"],
  ['plugin-remapper-fail', 'plugins', 'Paper Remapper: Failed to remap plugin Legacy.jar'],
  ['net-auth-servers-down', 'network', 'Authentication servers are down. Please try again later, sorry!'],
  ['net-protocol-mismatch', 'network', 'Outdated client! Please use 1.21.4'],
  ['net-velocity-secret', 'network', 'Unable to verify player details from Velocity proxy'],
  ['net-bungee-forwarding', 'network', 'If you wish to use IP forwarding, please enable it in your BungeeCord config as well!'],
  ['net-dns-unknown-host', 'network', 'java.net.UnknownHostException: api.modrinth.com'],
  ['db-sqlite-busy', 'database', '[SQLITE_BUSY] The database file is locked (database is locked)'],
  ['db-sql-auth-fail', 'database', 'com.mysql.cj.jdbc.exceptions.CommunicationsException: Communications link failure'],
  ['jvm-sigsegv-hs-err', 'crash', '# A fatal error has been detected by the Java Runtime Environment: EXCEPTION_ACCESS_VIOLATION'],
  ['jvm-corrupt-jar', 'crash', 'Error: Invalid or corrupt jarfile server.jar'],
  ['jvm-stackoverflow', 'crash', 'java.lang.StackOverflowError'],
];

test('SMART_DOCTOR_RULES defines >= 100 distinct rules matching every fixture entry', () => {
  assert.ok(SMART_DOCTOR_RULES.length >= 100, `Expected >= 100 rules, got ${SMART_DOCTOR_RULES.length}`);
  assert.equal(RULE_FIXTURES.length, SMART_DOCTOR_RULES.length, 'Every rule must have a fixture');
  const uniqueCodes = new Set(SMART_DOCTOR_RULES.map((r) => r[0]));
  assert.equal(uniqueCodes.size, SMART_DOCTOR_RULES.length);
});

for (const [code, expectedCategory, sampleLine] of RULE_FIXTURES) {
  test(`smart doctor matches rule '${code}' safely without autoFix`, () => {
    const res = diagnoseText(sampleLine);
    const match = res.findings.find((f) => f.code === code);
    assert.ok(match, `Expected finding '${code}' for sample line: ${sampleLine}`);
    assert.equal(match.category, expectedCategory);
    assert.equal(match.autoFix, false);
    assert.ok(match.cause.length > 10);
    assert.ok(match.solution.length > 10);
    assert.ok(match.evidence.length === 1);
  });
}

test('clean normal Minecraft logs trigger zero false positives (including Sponge item chat & healthy 20 TPS)', async () => {
  const cleanLog = [
    '[12:00:00] [Server thread/INFO]: Starting minecraft server version 1.21.4',
    '[12:00:01] [Server thread/INFO]: Loading properties',
    '[12:00:02] [Server thread/INFO]: Default game type: SURVIVAL',
    '[12:00:03] [Server thread/INFO]: Preparing level "world"',
    '[12:00:05] [Server thread/INFO]: Done (2.104s)! For help, type "help"',
    '[12:01:00] [Server thread/INFO]: <Alex> Found wet Sponge in an ocean monument!',
    '[12:01:10] [Server thread/INFO]: Compatibility level set to JAVA_21 (sodium.mixins.json)',
    '[12:01:20] [Server thread/INFO]: TPS from last 1m, 5m, 15m: *20.0, 20.0, 20.0',
    '[12:01:30] [Server thread/INFO]: Tick durations (min/med/95%ile/max ms): 4.2/8.9/14.1/22.0',
    '[12:02:00] [Server thread/INFO]: Steve joined the game',
    '[12:02:30] [Server thread/INFO]: Stopping the server cleanly',
  ].join('\n');
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vh-doctor-clean-'));
  try {
    const file = path.join(tmpDir, 'latest.log');
    await fs.writeFile(file, cleanLog, 'utf8');
    const fileRes = await diagnoseFile(file);
    const textRes = diagnoseText(cleanLog);
    assert.equal(fileRes.findings.length, 0, `Unexpected clean findings: ${JSON.stringify(fileRes.findings)}`);
    assert.equal(textRes.findings.length, 0);
    assert.equal(fileRes.summary.score, 100);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('smart doctor stays immune to ReDoS on 8KB pathological lines and redacts embedded credentials', () => {
  const evilLine = `[Server thread/ERROR]: requires ${'a'.repeat(4000)} password=supersecret123 192.168.1.50 Bearer tok_live_abc`;
  const started = performance.now();
  const res = diagnoseText(evilLine);
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 50, `Expected < 50ms on pathological line, took ${elapsed}ms`);
  assert.ok(res.elapsedMs < 50);
  const evilToken = `OutOfMemoryError: Java heap space Bearer tok_live_xyz password=hunter2 10.0.0.5`;
  const redRes = diagnoseText(evilToken);
  assert.equal(redRes.findings[0].evidence[0].text.includes('hunter2'), false);
  assert.equal(redRes.findings[0].evidence[0].text.includes('tok_live_xyz'), false);
  assert.equal(redRes.findings[0].evidence[0].text.includes('10.0.0.5'), false);
});

test('scoreDiagnostics penalizes critical/error/warn findings accurately and clamps to 0', () => {
  const s = scoreDiagnostics([
    { category: 'memory', severity: 'critical' },
    { category: 'mods', severity: 'error' },
    { category: 'config', severity: 'warn' },
    { category: 'network', severity: 'info' },
  ]);
  assert.equal(s.score, 100 - 30 - 15 - 5 - 1);
  assert.equal(s.totalFindings, 4);
  assert.equal(scoreDiagnostics([{ severity: 'critical' }, { severity: 'critical' }, { severity: 'critical' }, { severity: 'critical' }]).score, 0);
});
