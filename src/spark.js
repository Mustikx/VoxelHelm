const tpsHeader = /^TPS from last 5s, 10s, 1m, 5m, 15m:$/;
const msptHeader = /^Tick durations \(min\/med\/95%ile\/max ms\) from last 10s, 1m:$/;

function values(text, divider, length) {
  const parts = text.split(divider).map(part => part.trim());
  if (parts.length !== length || parts.some(part => !/^\*?\d+(?:[.,]\d+)?$/.test(part))) return null;
  const numbers = parts.map(part => Number(part.replace(/\*/g, '').replace(/,/g, '.')));
  return numbers.every(Number.isFinite) ? numbers : null;
}

export function createSparkSampler(clock = Date.now) {
  let state = { status: 'idle' };
  let until = 0;
  let row = null;
  let tps = null;

  function read() {
    if (until && clock() >= until) {
      until = 0;
      state = tps ? { ...state, status: 'ready' } : { status: 'unavailable' };
    }
    return state;
  }

  return {
    read,
    request() {
      read();
      if (until) throw Error('A spark measurement is already in progress');
      until = clock() + 5000;
      row = tps = null;
      state = { status: 'sampling' };
    },
    reset() {
      until = 0;
      row = tps = null;
      state = { status: 'idle' };
    },
    consume(line) {
      read();
      if (!until) return;
      const clean = line.split('\r').at(-1).replace(/\x1b\[[0-?]*[ -/]*[@-~]|§[0-9A-FK-ORX]/gi, '').trim();
      const message = /^(?:\[[^\]]+\]\s*)+:\s*(.*)$/.exec(clean);
      if (!message) return;
      const text = message[1].trim().replace(/^\[(?:spark|⚡|\?)\]\s*/i, '');
      if (tpsHeader.test(text)) {
        row = 'tps';
        return;
      }
      if (tps && msptHeader.test(text)) {
        row = 'mspt';
        return;
      }
      if (!text) return;
      if (row === 'tps') {
        tps = values(text, /,\s+/, 5);
        if (tps) state = { status: 'sampling', tps1m: tps[2], measuredAt: clock() };
      } else if (row === 'mspt') {
        const groups = text.split(';');
        const mspt = groups.length === 2 ? values(groups[1], '/', 4) : null;
        if (mspt && mspt.every((number, index) => index === 0 || number >= mspt[index - 1])) {
          state = { ...state, status: 'ready', medianMspt1m: mspt[1], p95Mspt1m: mspt[2] };
          until = 0;
        }
      } else if (tps && /^CPU usage from last /.test(text)) {
        state = { ...state, status: 'ready' };
        until = 0;
      }
      row = null;
    }
  };
}
