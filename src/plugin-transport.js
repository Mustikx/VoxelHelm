const IDENTIFIER = /^[a-z][a-z0-9.-]{0,63}$/;
const fail = (code, message) => Object.assign(new Error(message), { code });

/** JSON-lines protocol over a caller-owned duplex stream; this does not isolate or launch plugins. */
export function createPluginTransport(stream, { maxFrameBytes = 65536, maxInFlight = 16, timeoutMs = 5000 } = {}) {
  if (!stream || typeof stream.write !== 'function' || typeof stream.on !== 'function' ||
      !Number.isSafeInteger(maxFrameBytes) || maxFrameBytes < 256 || maxFrameBytes > 1048576 ||
      !Number.isSafeInteger(maxInFlight) || maxInFlight < 1 || maxInFlight > 32 ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) throw fail('INVALID_INPUT', 'Invalid transport configuration');
  const pending = new Map();
  let nextId = 0, buffer = Buffer.alloc(0), closed = false;

  function settle(entry, error, value) {
    if (!pending.delete(entry.id)) return;
    clearTimeout(entry.timer);
    entry.signal?.removeEventListener('abort', entry.abort);
    if (error) entry.reject(error); else entry.resolve(value);
  }

  function shutdown(code = 'TRANSPORT_CLOSED') {
    if (closed) return;
    closed = true;
    stream.removeListener('data', onData);
    stream.removeListener('end', onEnd);
    stream.removeListener('close', onEnd);
    for (const entry of pending.values()) settle(entry, fail(code, 'Plugin transport unavailable'));
    buffer = Buffer.alloc(0);
  }

  function send(frame) {
    let encoded;
    try { encoded = Buffer.from(`${JSON.stringify(frame)}\n`); } catch { throw fail('INVALID_INPUT', 'Invalid request data'); }
    if (encoded.length - 1 > maxFrameBytes) throw fail('INVALID_INPUT', 'Request frame exceeds limit');
    if (closed || stream.destroyed || !stream.writable || (stream.writableLength ?? 0) + encoded.length > maxFrameBytes * maxInFlight) {
      shutdown();
      throw fail('TRANSPORT_CLOSED', 'Plugin transport unavailable');
    }
    try { stream.write(encoded); } catch { shutdown(); throw fail('TRANSPORT_CLOSED', 'Plugin transport unavailable'); }
  }

  function onFrame(bytes) {
    let frame;
    try { frame = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { return shutdown('PROTOCOL_ERROR'); }
    if (!frame || typeof frame !== 'object' || Array.isArray(frame) ||
        !Number.isSafeInteger(frame.id) || frame.id < 1 ||
        !['progress', 'result', 'error'].includes(frame.type) ||
        ((frame.type === 'progress' || frame.type === 'result') && !Object.hasOwn(frame, 'value'))) return shutdown('PROTOCOL_ERROR');
    const entry = pending.get(frame.id);
    if (!entry) return;
    if (frame.type === 'error') return settle(entry, fail('PLUGIN_FAILED', 'Plugin operation failed'));
    if (frame.type === 'result') return settle(entry, null, frame.value);
    try { Promise.resolve(entry.progress?.(frame.value)).catch(() => {}); } catch { /* observers cannot affect the transport */ }
  }

  function onData(chunk) {
    if (!Buffer.isBuffer(chunk)) return shutdown('PROTOCOL_ERROR');
    let start = 0;
    while (start < chunk.length && !closed) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline;
      if (buffer.length + end - start > maxFrameBytes) return shutdown('PROTOCOL_ERROR');
      buffer = Buffer.concat([buffer, chunk.subarray(start, end)]);
      if (newline < 0) break;
      onFrame(buffer);
      buffer = Buffer.alloc(0);
      start = newline + 1;
    }
  }
  function onEnd() { shutdown(); }
  function onError() { shutdown(); }
  stream.on('data', onData);
  stream.on('end', onEnd);
  stream.on('close', onEnd);
  stream.on('error', onError);

  function invoke({ kind, operation, payload = null, signal, progress } = {}) {
    if (closed) return Promise.reject(fail('TRANSPORT_CLOSED', 'Plugin transport unavailable'));
    if (!['command', 'event'].includes(kind) || typeof operation !== 'string' || !IDENTIFIER.test(operation) ||
        (signal !== undefined && !(signal instanceof AbortSignal)) || (progress !== undefined && typeof progress !== 'function')) {
      return Promise.reject(fail('INVALID_INPUT', 'Invalid request'));
    }
    if (signal?.aborted) return Promise.reject(fail('CANCELLED', 'Plugin operation cancelled'));
    if (pending.size >= maxInFlight || nextId >= Number.MAX_SAFE_INTEGER) return Promise.reject(fail('LIMIT', 'Plugin transport limit reached'));
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const entry = { id, resolve, reject, signal, progress };
      const cancel = code => {
        settle(entry, fail(code, code === 'TIMEOUT' ? 'Plugin operation timed out' : 'Plugin operation cancelled'));
        try { send({ type: 'cancel', id }); } catch { /* stream is already unavailable */ }
      };
      entry.abort = () => cancel('CANCELLED');
      pending.set(id, entry);
      signal?.addEventListener('abort', entry.abort, { once: true });
      entry.timer = setTimeout(() => cancel('TIMEOUT'), timeoutMs);
      try { send({ type: 'invoke', id, kind, operation, payload }); } catch (error) { settle(entry, error); }
    });
  }

  function close() {
    for (const id of [...pending.keys()]) {
      if (closed) break;
      try { send({ type: 'cancel', id }); } catch { break; }
    }
    shutdown();
  }

  return Object.freeze({ invoke, close });
}
