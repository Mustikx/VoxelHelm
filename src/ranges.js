export function mavenRange(version, range) {
  if (range === '') return true;
  if (typeof range !== 'string' || !numeric(version)) return null;
  const clauses = range.trim().split(/(?<=[\])])\s*,\s*(?=[\[(])/);
  let matched = false;
  for (const clause of clauses) {
    const exact = /^\[([\d.]+)\]$/.exec(clause);
    if (exact && numeric(exact[1])) {
      matched ||= compare(version, exact[1]) === 0;
      continue;
    }
    const interval = /^([\[(])\s*([\d.]*)\s*,\s*([\d.]*)\s*([\])])$/.exec(clause);
    if (!interval) return null;
    const [, left, low, high, right] = interval;
    if ((low && !numeric(low)) || (high && !numeric(high))) return null;
    matched ||= (!low || compare(version, low) >= (left === '[' ? 0 : 1))
      && (!high || compare(version, high) <= (right === ']' ? 0 : -1));
  }
  return matched;
}
function numeric(value) {
  return typeof value === 'string' && /^\d+(?:\.\d+)*$/.test(value);
}
function compare(a, b) {
  const left = a.split('.').map(BigInt), right = b.split('.').map(BigInt);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    if ((left[i] ?? 0n) !== (right[i] ?? 0n)) return (left[i] ?? 0n) > (right[i] ?? 0n) ? 1 : -1;
  }
  return 0;
}

function fabricVersion(input) {
  const match = /^(\d+(?:\.\d+)*)(?:-([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*|))?(?:\+\S*)?$/.exec(input);
  if (!match) return null;
  const components = match[1].split('.').map(Number);
  if (components.some(value => value > 2147483647)) return null;
  return { components, prerelease: match[2] };
}

const component = (version, index) => version.components[index] ?? 0;
const integerIdentifier = /^(?:0|[1-9]\d*)$/;

function compareFabric(a, b) {
  for (let i = 0; i < Math.max(a.components.length, b.components.length); i++) {
    const difference = component(a, i) - component(b, i);
    if (difference) return difference;
  }
  if (a.prerelease === b.prerelease) return 0;
  if (a.prerelease === undefined) return 1;
  if (b.prerelease === undefined) return -1;
  const left = a.prerelease ? a.prerelease.split('.') : [];
  const right = b.prerelease ? b.prerelease.split('.') : [];
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const x = left[i], y = right[i];
    if (x === y) continue;
    const nx = integerIdentifier.test(x), ny = integerIdentifier.test(y);
    if (nx !== ny) return nx ? -1 : 1;
    if (nx && x.length !== y.length) return x.length - y.length;
    return x < y ? -1 : 1;
  }
  return left.length - right.length;
}

function fabricTerm(version, semantic, term) {
  const [, operator = '=', reference] = /^(>=|<=|>|<|=|\^|~)?(.+)$/.exec(term);
  if (term === '*') return true;
  const wildcard = /^(\d+(?:\.\d+)*)(?:\.[xX*])+(?:\+\S*)?$/.exec(reference);
  if (wildcard) {
    const base = fabricVersion(wildcard[1]);
    return operator === '=' && semantic && base
      ? base.components.every((value, index) => value === component(semantic, index)) : null;
  }
  const base = fabricVersion(reference);
  if (!base || !semantic) {
    if (operator === '=' && /^[A-Za-z\d][A-Za-z\d._+-]*$/.test(reference)) return version === reference;
    return null;
  }
  const order = compareFabric(semantic, base);
  switch (operator) {
    case '=': return order === 0;
    case '>': return order > 0;
    case '<': return order < 0;
    case '>=': return order >= 0;
    case '<=': return order <= 0;
    case '^': return order >= 0 && component(semantic, 0) === component(base, 0);
    case '~': return order >= 0 && component(semantic, 0) === component(base, 0) && component(semantic, 1) === component(base, 1);
  }
}

export function fabricRange(version, range) {
  if (typeof version !== 'string' || !version || version.length > 256) return null;
  const alternatives = Array.isArray(range) ? range : [range];
  const semantic = fabricVersion(version);
  let unknown = false;
  for (const alternative of alternatives) {
    if (typeof alternative !== 'string' || alternative.length > 512 || /\|\|/.test(alternative)) {
      unknown = true;
      continue;
    }
    const results = alternative.trim().split(/ +/).filter(Boolean).map(term => fabricTerm(version, semantic, term));
    if (results.includes(null)) unknown = true;
    else if (results.every(Boolean)) return true;
  }
  return unknown ? null : false;
}
