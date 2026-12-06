import { promises as fs, createReadStream } from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { StringDecoder } from 'node:string_decoder';
import yauzl from 'yauzl';
import { redact } from './doctor.js';
const execute = promisify(execFile);
const MAX_ENV_LOG_BYTES = 10 * 1024 * 1024;
const MAX_ROOT_JAR_BYTES = 256 * 1024 * 1024;

export async function verifyJavaExecutable(javaPath) {
  if (
    typeof javaPath !== 'string' ||
    !javaPath.trim() ||
    !path.isAbsolute(javaPath) ||
    /\.(?:cmd|bat)$/i.test(javaPath)
  ) {
    throw Error('Java executable not found');
  }
  try {
    await fs.access(javaPath, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
    const st = await fs.stat(javaPath);
    if (!st.isFile()) throw Error('Java executable not found');
    const real = await fs.realpath(javaPath);
    if (/\.(?:cmd|bat)$/i.test(real)) throw Error('Java executable could not be resolved safely');
  } catch (error) {
    if (error.message === 'Java executable could not be resolved safely') throw error;
    throw Error('Java executable not found');
  }
  try {
    await execute(javaPath, ['-version'], { timeout: 5000, windowsHide: true });
  } catch (error) {
    throw Error('Java executable failed verification: ' + error.message);
  }
  return javaPath;
}

export async function resolveJava(env = process.env) {
  const executable = process.platform === 'win32' ? 'java.exe' : 'java';
  const javaHome = env.JAVA_HOME?.trim().replace(/^"|"$/g, '');
  const folders = (env.PATH || '').split(path.delimiter).map(folder => folder.replace(/^"|"$/g, ''));
  if (javaHome && path.isAbsolute(javaHome)) folders.unshift(path.join(javaHome, 'bin'));
  for (const folder of folders) {
    if (!path.isAbsolute(folder)) continue;
    const candidate = path.join(folder, executable);
    try {
      if (/\.(?:cmd|bat)$/i.test(candidate)) continue;
      await fs.access(candidate, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
      const candidateStat = await fs.stat(candidate);
      if (!candidateStat.isFile()) continue;
      const realCandidate = await fs.realpath(candidate);
      if (/\.(?:cmd|bat)$/i.test(realCandidate) || !(await fs.stat(realCandidate)).isFile()) continue;
      try {
        const probe = await execute(candidate, ['-XshowSettings:properties', '-version'], { timeout: 5000, windowsHide: true });
        const home = /^\s*java\.home\s*=\s*(.+)$/m.exec(probe.stderr + '\n' + probe.stdout)?.[1]?.trim();
        if (home && path.isAbsolute(home)) {
          const actual = path.join(home, 'bin', executable);
          if (!/\.(?:cmd|bat)$/i.test(actual)) {
            await fs.access(actual, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
            const actualStat = await fs.stat(actual);
            if (actualStat.isFile()) {
              const realActual = await fs.realpath(actual);
              if (!/\.(?:cmd|bat)$/i.test(realActual) && (await fs.stat(realActual)).isFile()) {
                return actual;
              }
            }
          }
        }
      } catch {}
      return candidate;
    } catch {}
  }
  return null;
}

export async function resolveJavaStrict(env = process.env) {
  const executable = process.platform === 'win32' ? 'java.exe' : 'java';
  const rawJavaHome = env.JAVA_HOME;
  if (rawJavaHome !== undefined && rawJavaHome.trim() !== '') {
    const javaHome = rawJavaHome.trim().replace(/^"|"$/g, '');
    if (!javaHome || !path.isAbsolute(javaHome)) {
      throw Error('Configured JAVA_HOME does not contain a valid java executable');
    }
    const candidate = path.join(javaHome, 'bin', executable);
    try {
      return await verifyJavaExecutable(candidate);
    } catch {
      throw Error('Configured JAVA_HOME does not contain a valid java executable');
    }
  }

  const folders = (env.PATH || '').split(path.delimiter).map(folder => folder.replace(/^"|"$/g, ''));
  for (const folder of folders) {
    if (!path.isAbsolute(folder)) continue;
    const candidate = path.join(folder, executable);
    try {
      await verifyJavaExecutable(candidate);
      try {
        const probe = await execute(candidate, ['-XshowSettings:properties', '-version'], { timeout: 5000, windowsHide: true });
        const home = /^\s*java\.home\s*=\s*(.+)$/m.exec(probe.stderr + '\n' + probe.stdout)?.[1]?.trim();
        if (home) {
          const actual = path.join(home, 'bin', executable);
          if (path.isAbsolute(home)) {
            return await verifyJavaExecutable(actual);
          }
        }
      } catch {}
      return candidate;
    } catch {}
  }
  throw Error('Java executable not found');
}

async function jarVersion(file) {
  const st = await fs.lstat(file);
  if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_ROOT_JAR_BYTES) throw Error('Invalid server JAR file');
  const zip = await new Promise((resolve, reject) => yauzl.open(file, {lazyEntries:true}, (error, value) => error ? reject(error) : resolve(value)));
  return new Promise((resolve, reject) => {
    let count = 0, done = false;
    const finish = (error, value) => { if (done) return; done = true; zip.close(); error ? reject(error) : resolve(value); };
    zip.on('error', error => finish(error));
    zip.on('end', () => finish(null, null));
    zip.on('entry', entry => {
      if (++count > 100000) return finish(Error('JAR entry limit exceeded'));
      if (entry.fileName !== 'version.json') return zip.readEntry();
      if (entry.uncompressedSize > 1024 * 1024) return finish(Error('version.json exceeds limit'));
      zip.openReadStream(entry, (error, stream) => {
        if (error) return finish(error);
        const chunks = []; let size = 0;
        stream.on('data', chunk => { size += chunk.length; if (size > 1024 * 1024) { stream.destroy(); finish(Error('version.json exceeds limit')); } else chunks.push(chunk); });
        stream.on('error', err => finish(err));
        stream.on('end', () => { try { const value = JSON.parse(Buffer.concat(chunks).toString('utf8')); finish(null, typeof value.id === 'string' ? value.id : null); } catch (err) { finish(err); } });
      });
    });
    zip.readEntry();
  });
}

export async function detectEnvironment(dir) {
  const evidence = [];
  const java = await resolveJava();
  try {
    if (!java || /\.(?:cmd|bat)$/i.test(java)) throw Error('Java executable could not be resolved safely');
    const {stderr, stdout} = await execute(java, ['-version'], {timeout:5000, windowsHide:true});
    const output = (stderr+'\n'+stdout).split(/\r?\n/);
    const raw = output.find(line=>/^(?:openjdk|java) version "/i.test(line)) || output[0];
    evidence.push({field:'java', value:/version "([^"]+)"/.exec(raw)?.[1] || null, source:java, detail:raw});
  } catch (error) { evidence.push({field:'java', value:null, source:java || 'PATH', detail:error.message}); }
  for (const entry of await fs.readdir(dir, {withFileTypes:true})) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.jar')) continue;
    try { const version = await jarVersion(path.join(dir, entry.name)); if (version) evidence.push({field:'minecraft', value:version, source:entry.name + ' / version.json', detail:'Embedded game version'}); }
    catch (error) { evidence.push({field:'jar', value:null, source:entry.name, detail:error.message}); }
  }
  try {
    const logsDir = path.join(dir, 'logs');
    const latestFile = path.join(logsDir, 'latest.log');
    const dirStat = await fs.lstat(logsDir);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) throw Error('Expected regular logs directory');
    const fileStat = await fs.lstat(latestFile);
    if (!fileStat.isFile() || fileStat.isSymbolicLink()) throw Error('Expected regular latest.log file');
    const stream = createReadStream(latestFile);
    const decoder = new StringDecoder('utf8'); let pending = ''; let dropping = false; let readBytes = 0;
    const consume = line => {
      let match = /Loading Minecraft ([\w.+-]+) with (Fabric|Quilt) Loader ([\w.+-]+)/i.exec(line);
      if (match) { evidence.push({field:'minecraft',value:match[1],source:'latest.log',detail:redact(line.slice(0,500))}); evidence.push({field:'loader',value:match[2]+' '+match[3],source:'latest.log',detail:redact(line.slice(0,500))}); }
      else if ((match = /Starting minecraft server version ([\w.+-]+)/i.exec(line))) evidence.push({field:'minecraft',value:match[1],source:'latest.log',detail:redact(line.slice(0,500))});
    };
    const feed = text => { for (const char of text) { if (char === '\n') { if (!dropping && evidence.length < 200) consume(pending.replace(/\r$/, '')); pending=''; dropping=false; } else if (!dropping) { if (pending.length < 16384) pending += char; else { pending=''; dropping=true; } } } };
    for await (const chunk of stream) {
      readBytes += chunk.length;
      if (readBytes > MAX_ENV_LOG_BYTES) { stream.destroy(); break; }
      feed(decoder.write(chunk));
    }
    feed(decoder.end()); if (pending && !dropping && evidence.length < 200) consume(pending);
  } catch (error) { if (error.code !== 'ENOENT') evidence.push({field:'log',value:null,source:'latest.log',detail:error.message}); }
  const conflicts = [];
  for (const field of ['minecraft','loader']) { const values = [...new Set(evidence.filter(item => item.field === field).map(item => item.value))]; if (values.length > 1) conflicts.push({field,values}); }
  return {evidence, conflicts, note:'Log evidence may describe a previous run. The selected Java path is used for managed launches only.'};
}
