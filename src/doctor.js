import { createReadStream, promises as fs } from 'node:fs';
import { isIPv6 } from 'node:net';
import { StringDecoder } from 'node:string_decoder';
import { SMART_DOCTOR_RULES, scoreDiagnostics } from './doctor-rules.js';

export { SMART_DOCTOR_RULES, scoreDiagnostics };

const MAX_DOCTOR_BYTES = 64 * 1024 * 1024;
const BUCKET_SIZE = 28;

// Mathematically sound pure-literal prefilter extractor:
// Any rule whose every top-level alternation branch contains a mandatory >=4-char literal outside groups/charclasses
// enters the fast prefilter; remaining rules (e.g. non-optional alternations only inside groups) stay in ALWAYS_CHECK_RULES.
function splitTopLevelAlternatives(src) {
  const out = [];
  let depth = 0;
  let inClass = false;
  let cur = '';
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '\\' && i + 1 < src.length) {
      cur += c + src[++i];
      continue;
    }
    if (c === '[' && !inClass) { inClass = true; cur += c; continue; }
    if (c === ']' && inClass) { inClass = false; cur += c; continue; }
    if (!inClass) {
      if (c === '(') depth++;
      else if (c === ')') depth = Math.max(0, depth - 1);
      else if (c === '|' && depth === 0) {
        out.push(cur);
        cur = '';
        continue;
      }
    }
    cur += c;
  }
  out.push(cur);
  return out;
}

function mandatoryLiteralFromBranch(branch) {
  const scrubbed = branch
    .replace(/\((?:[^()\\]|\\.)*\)(?:\{[^}]+\}|[*+?])?/g, ' ')
    .replace(/\[(?:[^\]\\]|\\.)+\](?:\{[^}]+\}|[*+?])?/g, ' ')
    .replace(/\\[sdw][*+?]?/gi, ' ')
    .replace(/(?:\\.|[^\\])(?:[*?]|\{0(?:,\d*)?\})/g, ' ')
    .replace(/\\([.*+?^${}()|[\]\\])/g, (_, ch) => `\u0001${ch}`)
    .replace(/[.*+?^${}()|]/g, ' ')
    .replace(/\u0001(.)/g, '$1');
  const matches = [...scrubbed.matchAll(/[A-Za-z0-9_.:-]{4,}/g)].sort((a, b) => b[0].length - a[0].length);
  return matches[0]?.[0] || null;
}

const literalPool = new Set();
const prefilteredRules = [];
const ALWAYS_CHECK_RULES = [];

for (const rule of SMART_DOCTOR_RULES) {
  const branches = splitTopLevelAlternatives(rule[4].source);
  const branchLits = branches.map(mandatoryLiteralFromBranch);
  if (branchLits.every(Boolean)) {
    for (const lit of branchLits) literalPool.add(lit.toLowerCase());
    prefilteredRules.push(rule);
  } else {
    ALWAYS_CHECK_RULES.push(rule);
  }
}

const FAST_LITERAL_PREFILTER = literalPool.size
  ? new RegExp([...literalPool].map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i')
  : null;

const PREFILTER_BUCKETS = [];
for (let i = 0; i < prefilteredRules.length; i += BUCKET_SIZE) {
  const slice = prefilteredRules.slice(i, i + BUCKET_SIZE);
  const prefilter = new RegExp(slice.map((entry) => `(?:${entry[4].source})`).join('|'), 'i');
  PREFILTER_BUCKETS.push({ prefilter, rules: slice });
}

function createDiagnosticScanner() {
  const found = new Map();
  let lineNo = 0;
  const started = performance.now();

  function recordRule(line, scanSlice, [code, category, confidence, severity, re, cause, solution]) {
    if (!re.test(scanSlice)) return;
    let entry = found.get(code);
    if (!entry) {
      entry = { code, category, confidence, severity, autoFix: false, cause, solution, evidence: [] };
      found.set(code, entry);
    }
    if (entry.evidence.length < 3) entry.evidence.push({ line: lineNo, text: redact(line.slice(0, 2000)) });
  }

  function processLine(line) {
    lineNo++;
    const scanSlice = line.slice(0, 8192);
    for (const rule of ALWAYS_CHECK_RULES) recordRule(line, scanSlice, rule);
    if (FAST_LITERAL_PREFILTER && !FAST_LITERAL_PREFILTER.test(scanSlice)) return;
    for (const bucket of PREFILTER_BUCKETS) {
      if (!bucket.prefilter.test(scanSlice)) continue;
      for (const rule of bucket.rules) recordRule(line, scanSlice, rule);
    }
  }

  function skipLine() {
    lineNo++;
  }

  function finish() {
    const findings = [...found.values()];
    return {
      findings,
      summary: scoreDiagnostics(findings),
      rulesEvaluated: SMART_DOCTOR_RULES.length,
      lines: lineNo,
      elapsedMs: Math.round(performance.now() - started),
    };
  }

  return { processLine, skipLine, finish };
}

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

export function diagnoseText(text) {
  const scanner = createDiagnosticScanner();
  const input = String(text || '');
  let pos = 0;
  while (pos <= input.length) {
    const nl = input.indexOf('\n', pos);
    const end = nl === -1 ? input.length : nl;
    if (pos === input.length && nl === -1) break;
    if (end - pos <= 65536) {
      let line = input.slice(pos, end);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      scanner.processLine(line);
    } else {
      scanner.skipLine();
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  return scanner.finish();
}

export async function diagnoseFile(file) {
  const st = await fs.lstat(file);
  if (!st.isFile() || st.isSymbolicLink()) throw Error('Expected a regular log or report file');
  const scanner = createDiagnosticScanner();
  let totalBytes = 0;
  const stream = createReadStream(file, { highWaterMark: 64 * 1024 });
  const decoder = new StringDecoder('utf8');
  let pending = '';
  let dropping = false;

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
          scanner.processLine(line);
        } else {
          scanner.skipLine();
        }
      } else {
        scanner.skipLine();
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
    if (dropping) scanner.skipLine();
    else scanner.processLine(pending);
  }
  return scanner.finish();
}
