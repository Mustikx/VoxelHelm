# Plugin host and stream transport

The plugin host routes declared commands and events to a trusted transport. It does not discover, download, load, launch, or sandbox plugins. The application is responsible for authenticating callers and for providing a trusted, externally managed transport and peer. An `AbortSignal` and the wire protocol do not enforce isolation or stop a peer that ignores cancellation.

## Host

`createPluginHost({ resolvePrincipal, timeoutMs })` returns `register`, `unregister`, and `dispatch`. `resolvePrincipal({ principal, serverId })` must synchronously authenticate the supplied identity and return its **current** principal and grants. It must not trust an ID supplied by an unauthenticated caller. The returned ID must match `principal.id`. The host calls the resolver for every operation; resolver exceptions become `AUTHORIZATION_UNAVAILABLE`.

Registration and removal require `plugin.manage` for the concrete server. Each declared command or event names an existing permission from `src/authorization.js`; dispatch requires that permission for the same server. Registration does not grant the plugin additional host capabilities. Only a caller with `plugin.manage` should choose manifests and transports. Plugin IDs are unique across the host, including across servers.

For example, this runs a local, explicitly trusted adapter without loading external code:

```js
import { createPluginHost } from './src/plugin-sdk.js';

// Demonstration only: production must authenticate the caller independently.
const session = Object.freeze({ id: 'operator' });
const currentPrincipal = {
  id: 'operator',
  grants: [{ role: 'administrator', serverId: 'server-one' }],
};
const host = createPluginHost({
  resolvePrincipal: ({ principal }) => principal === session ? currentPrincipal : null,
});
host.register({
  principal: session,
  serverId: 'server-one',
  manifest: {
    id: 'example',
    commands: [{ name: 'inspect', permission: 'server.read' }],
    events: [{ name: 'status', permission: 'server.read' }],
  },
  transport: {
    async invoke({ kind, operation, payload, signal, progress }) {
      if (signal.aborted) throw new Error('cancelled');
      progress({ step: 'received' });
      return { kind, operation, payload };
    },
  },
});
const result = await host.dispatch({
  principal: session, serverId: 'server-one', pluginId: 'example',
  kind: 'command', operation: 'inspect', payload: { detail: true },
  onProgress: value => console.log(value),
});
host.unregister({ principal: session, serverId: 'server-one', pluginId: 'example' });
```

`dispatch` accepts an optional `signal` and `onProgress`; its promise resolves to the JSON result. Observer exceptions and rejected observer promises are ignored. Transport exceptions are reported as `PLUGIN_FAILED` without their original message. The host defaults to a 5-second timeout (configurable from 1 to 60,000 ms); cancellation or timeout signals the adapter, but cannot force it to stop. A non-settling adapter continues to occupy an in-flight slot after timeout. Unregistering does not cancel an already running invocation.

Identifiers use lowercase letters, digits, `.` and `-`, start with a letter, and are at most 64 characters. Server IDs must be nonempty, concrete, at most 128 characters, and contain no control characters. The host limits plugins to 32, commands and events to 32 each per plugin, concurrent invocations to 32, and serialized JSON payloads, progress values, and results to 65,536 bytes each. Invalid progress values are ignored.

## JSON-lines transport

`createPluginTransport(stream, options)` from `src/plugin-transport.js` creates an adapter usable as the `transport` in `register`. Supply a caller-owned, already established Node duplex stream to an authenticated, trusted peer; the transport neither creates nor secures that connection. Options are `maxFrameBytes` (default 65,536; range 256–1,048,576), `maxInFlight` (default 16; range 1–32), and `timeoutMs` (default 5,000; range 1–60,000). The frame byte limit excludes the terminating newline. Writes are also bounded by the configured frame and in-flight limits.

Each UTF-8 JSON object is terminated by `\n`. IDs are positive safe integers assigned by the adapter and correlate messages:

```json
{"type":"invoke","id":1,"kind":"command","operation":"inspect","payload":{"detail":true}}
{"type":"progress","id":1,"value":{"step":"received"}}
{"type":"result","id":1,"value":{"ok":true}}
{"type":"error","id":1,"message":"peer detail is not exposed"}
{"type":"cancel","id":1}
```

The host sends `invoke` and `cancel`; the peer sends zero or more `progress` messages followed by a `result` or `error`. `progress` and `result` require `value`, which may be any JSON value. Error details are discarded. Responses for IDs no longer pending are ignored. Invalid JSON, invalid response structure, invalid UTF-8, or an oversized frame fails the transport and its pending requests. Stream errors, closure, or excessive buffered writes also fail pending requests with sanitized errors.

Cancellation and timeout settle the local request and send a best-effort `cancel`. Calling `transport.close()` sends best-effort cancellations for pending requests and rejects them; it does not close or destroy the caller-owned stream. The caller must manage that stream's lifecycle. When used through the host, host and transport timeouts apply independently; transport errors are surfaced by the host as `PLUGIN_FAILED` unless the host's own cancellation or timeout wins the race.

## Desktop connection

The desktop API can connect to an explicitly approved TLS peer on `127.0.0.1` using a pinned SHA-256 leaf-certificate fingerprint. See `docs/integration/core-api.md` for enrollment, job APIs, authorization and limits. The app validates the exact peer certificate before sending requests; it does not authenticate itself to the peer or sandbox that peer. Configure the peer to protect its listener and independently authenticate clients as appropriate. Never use the test fixture certificate or key for a real peer.
