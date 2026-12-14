import { createReadStream, promises as fs } from 'node:fs';
import { isIPv6 } from 'node:net';
import { StringDecoder } from 'node:string_decoder';

const MAX_DOCTOR_BYTES = 64 * 1024 * 1024;

export function stripControlChars(text) {
  return String(text)
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[^\r\n]?/g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '');
}

export function redact(text) {
  return stripControlChars(text)
    .replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, '$1[REDACTED]@')
    .replace(/\[([0-9a-f:.]+)\](?::\d{1,5})?/gi, (m, inner) => (isIPv6(inner) ? '[IP]' : m))
    .replace(/(?<![0-9a-f:])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?:%\w+)?(?![0-9a-f:])/gi, (m) => {
      if (isIPv6(m.split('%')[0])) return '[IP]';
      return m;
    })
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b(?::\d{1,5})?/g, '[IP]')
    .replace(
      /\b(?:client[_-]?secret|refresh[_-]?token|access[_-]?token|password|passwd|token|secret|api[_-]?key|access[_-]?key)["']?\s*[:=]\s*(?:"(?:\\[^\r\n]|[^"\\\r\n])*(?:"|\\(?=\r?\n|$)|(?=\r?\n|$))|'(?:\\[^\r\n]|[^'\\\r\n])*(?:'|\\(?=\r?\n|$)|(?=\r?\n|$))|[^\s,;"']+)/gi,
      (m) => m.replace(/([:=]\s*).*/, '$1[REDACTED]')
    )
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]');
}

const rules = [
  ['java-version', /UnsupportedClassVersionError|class file version .*only recognizes/i, 'high', 'The Java runtime cannot load this class.', 'Check the Java version required by the named server or mod and install that version.'],
  ['memory', /OutOfMemoryError|Java heap space/i, 'high', 'Java exhausted a memory pool.', 'Inspect heap usage and available RAM before adjusting memory; inspect the full stack trace.'],
  ['missing-dependency', /requires (?:version [^\r\n]{1,120}? of )?[^\s\r\n]{1,120}[^\r\n]{0,200}?(?:missing|not found)|Missing or unsupported mandatory dependencies|Mod resolution encountered an incompatible mod set/i, 'medium', 'The loader reports a dependency problem.', 'Read the loader details and install matching dependencies for the same Minecraft and loader versions.'],
  ['mixin', /Mixin apply failed|MixinTransformerError|MixinApplyError/i, 'high', 'A mixin failed while loading a mod.', 'Find the first named mod and cause in the full report; check its loader and Minecraft compatibility.'],
  ['duplicate', /Duplicate mod(s)? (?:found|detected)|Found a duplicate mod/i, 'high', 'The loader reports duplicate mod IDs.', 'Compare the listed files and versions. Move duplicates only after making a backup.'],
  ['port', /FAILED TO BIND TO PORT|Address already in use/i, 'high', 'The configured port is unavailable.', 'Check whether another server is using the port.'],
  ['disk', /No space left on device|There is not enough space on the disk/i, 'high', 'The operating system reports insufficient disk space.', 'Free space and verify the world and backup before restarting.'],
  ['watchdog', /A single server tick took|Watchdog detected/i, 'medium', 'The server watchdog reported a stalled tick.', 'Inspect the thread dump and profile the implicated plugin, mod or world operation.'],
  ['plugin', /Could not load .*plugin|Failed to load plugin/i, 'medium', 'A plugin failed to load.', 'Inspect the following exception and check the plugin requirements.'],
  ['lag', /Can.t keep up!|Can.t keep up, /i, 'medium', 'The server reports it is falling behind.', 'Profile tick times and investigate world generation, entities, mods and plugins.'],
  ['eula', /You need to agree to the EULA|Failed to load eula\.txt|Go to eula\.txt for more info/i, 'high', 'The Minecraft EULA has not been accepted.', 'Review the Mojang EULA and accept eula.txt manually if you agree.']
];

export async function diagnoseFile(file) {
  const st = await fs.lstat(file);
  if (!st.isFile() || st.isSymbolicLink()) throw Error('Expected a regular log or report file');
  const found = new Map();
  let lineNo = 0;
  let totalBytes = 0;
  const started = performance.now();
  const stream = createReadStream(file, { highWaterMark: 64 * 1024 });
  const decoder = new StringDecoder('utf8');
  let pending = '';
  let dropping = false;

  function processLine(line) {
    lineNo++;
    const scanSlice = line.slice(0, 8192);
    for (const [code, re, confidence, cause, solution] of rules) {
      if (!re.test(scanSlice)) continue;
      let entry = found.get(code);
      if (!entry) {
        entry = { code, confidence, cause, solution, evidence: [] };
        found.set(code, entry);
      }
      if (entry.evidence.length < 3) entry.evidence.push({ line: lineNo, text: redact(line.slice(0, 2000)) });
    }
  }

  function consume(text) {
    let pos = 0;
    while (pos < text.length) {
      const nl = text.indexOf('\n', pos);
      if (nl === -1) {
        if (!dropping) {
          const rem = text.length - pos;
          if (pending.length + rem <= 65536) {
            pending += text.slice(pos);
          } else {
            pending = '';
            dropping = true;
          }
        }
        break;
      }
      if (!dropping) {
        const segLen = nl - pos;
        if (pending.length + segLen <= 65536) {
          let line = pending ? pending + text.slice(pos, nl) : text.slice(pos, nl);
          if (line.endsWith('\r')) line = line.slice(0, -1);
          processLine(line);
        } else {
          lineNo++;
        }
      } else {
        lineNo++;
      }
      pending = '';
      dropping = false;
      pos = nl + 1;
    }
  }

  for await (const chunk of stream) {
    totalBytes += chunk.length;
    if (totalBytes > MAX_DOCTOR_BYTES) {
      stream.destroy();
      throw Error('Log file exceeds diagnostic read limit (64 MiB)');
    }
    consume(decoder.write(chunk));
  }
  consume(decoder.end());
  if (pending || dropping) {
    if (dropping) lineNo++;
    else processLine(pending);
  }
  return { findings: [...found.values()], lines: lineNo, elapsedMs: Math.round(performance.now() - started) };
}
