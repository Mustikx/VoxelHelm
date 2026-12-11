import test from 'node:test';
import assert from 'node:assert/strict';
import { Duplex, PassThrough } from 'node:stream';
import { createPluginTransport } from '../src/plugin-transport.js';
import { createPluginHost } from '../src/plugin-sdk.js';

function pair(options) {
  const inbound = new PassThrough(), outbound = new PassThrough();
  const stream = Duplex.from({ readable: inbound, writable: outbound });
  const transport = createPluginTransport(stream, options);
  const requests = [];
  let buffer = '';
  outbound.on('data', chunk => {
    buffer += chunk.toString();
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      requests.push(JSON.parse(buffer.slice(0, newline)));
      buffer = buffer.slice(newline + 1);
    }
  });
  return { transport, inbound, outbound, stream, requests, send: frame => inbound.write(`${JSON.stringify(frame)}\n`) };
}

test('correlates concurrent results and progress over a real duplex stream', async () => {
  const p = pair();
  const progress = [];
  const first = p.transport.invoke({ kind: 'command', operation: 'start', payload: { a: 1 }, progress: value => progress.push(value) });
  const second = p.transport.invoke({ kind: 'event', operation: 'status', payload: null });
  assert.deepEqual(p.requests.map(r => r.id), [1, 2]);
  p.send({ type: 'progress', id: 1, value: { step: 1 } });
  p.send({ type: 'result', id: 2, value: 'second' });
  p.send({ type: 'result', id: 1, value: 'first' });
  assert.deepEqual(await Promise.all([first, second]), ['first', 'second']);
  assert.deepEqual(progress, [{ step: 1 }]);
  p.transport.close();
});

test('cancellation, timeout and in-flight limits release requests and notify peer', async () => {
  const p = pair({ timeoutMs: 20, maxInFlight: 1 });
  const controller = new AbortController();
  const first = p.transport.invoke({ kind: 'command', operation: 'start', signal: controller.signal });
  await assert.rejects(p.transport.invoke({ kind: 'command', operation: 'start' }), { code: 'LIMIT' });
  controller.abort();
  await assert.rejects(first, { code: 'CANCELLED' });
  assert.deepEqual(p.requests[1], { type: 'cancel', id: 1 });
  const second = p.transport.invoke({ kind: 'event', operation: 'status' });
  await assert.rejects(second, { code: 'TIMEOUT' });
  assert.deepEqual(p.requests[3], { type: 'cancel', id: 2 });
  p.transport.close();
});

test('close sends cancellations for pending requests without destroying the caller-owned stream', async () => {
  const p = pair();
  const first = p.transport.invoke({ kind: 'command', operation: 'start' });
  const second = p.transport.invoke({ kind: 'event', operation: 'status' });
  p.transport.close();
  await assert.rejects(first, { code: 'TRANSPORT_CLOSED' });
  await assert.rejects(second, { code: 'TRANSPORT_CLOSED' });
  assert.deepEqual(p.requests.slice(2), [{ type: 'cancel', id: 1 }, { type: 'cancel', id: 2 }]);
  assert.equal(p.stream.destroyed, false);
  p.stream.destroy();
});

test('malformed and oversized frames and stream failures reject pending work without leaking errors', async () => {
  for (const mode of ['bad-json', 'oversize', 'bad-response', 'error', 'end']) {
    const p = pair({ maxFrameBytes: 256 });
    const pending = p.transport.invoke({ kind: 'command', operation: 'start' });
    if (mode === 'bad-json') p.inbound.write('{bad}\n');
    if (mode === 'oversize') p.inbound.write('x'.repeat(257));
    if (mode === 'bad-response') p.send({ type: 'result', id: 1 });
    if (mode === 'error') p.stream.emit('error', new Error('secret'));
    if (mode === 'end') p.inbound.end();
    await assert.rejects(pending, { code: ['error', 'end'].includes(mode) ? 'TRANSPORT_CLOSED' : 'PROTOCOL_ERROR', message: 'Plugin transport unavailable' });
    p.transport.close();
  }
});

test('validates outbound data, scrubs plugin errors, and interoperates with the SDK', async () => {
  const p = pair({ maxFrameBytes: 256 });
  await assert.rejects(p.transport.invoke({ kind: 'command', operation: '../bad' }), { code: 'INVALID_INPUT' });
  await assert.rejects(p.transport.invoke({ kind: 'command', operation: 'start', payload: 'x'.repeat(300) }), { code: 'INVALID_INPUT' });
  const failure = p.transport.invoke({ kind: 'command', operation: 'start' });
  p.send({ type: 'error', id: 2, message: 'secret' });
  await assert.rejects(failure, { code: 'PLUGIN_FAILED', message: 'Plugin operation failed' });
  const admin = { id: 'a', grants: [{ role: 'administrator', serverId: 'one' }] };
  const host = createPluginHost({ resolvePrincipal: ({ principal }) => principal });
  host.register({ principal: admin, serverId: 'one', manifest: { id: 'p', commands: [{ name: 'start', permission: 'server.start' }] }, transport: p.transport });
  const result = host.dispatch({ principal: admin, serverId: 'one', pluginId: 'p', kind: 'command', operation: 'start' });
  p.send({ type: 'result', id: 3, value: { ok: true } });
  assert.deepEqual(await result, { ok: true });
  p.transport.close();
});
