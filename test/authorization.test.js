import test from 'node:test';
import assert from 'node:assert/strict';
import { authorize, requirePermission } from '../src/authorization.js';

test('roles are scoped and administrative operations require administrative grants', () => {
  const operator = { id: 'alice', grants: [{ role: 'operator', serverId: 'one' }] };
  assert.equal(authorize(operator, 'server.start', 'one'), true);
  assert.equal(authorize(operator, 'server.start', 'two'), false);
  assert.equal(authorize(operator, 'backup.delete', 'one'), false);
  assert.equal(authorize({ id: 'admin', grants: [{ role: 'administrator', serverId: '*' }] }, 'backup.delete', 'two'), true);
  assert.throws(() => requirePermission(operator, 'backup.delete', 'one'), { code: 'FORBIDDEN' });
});

test('invalid principals, roles and permissions fail closed', () => {
  for (const principal of [null, {}, { id: '', grants: [{ role: 'administrator', serverId: '*' }] }, { id: 'x', grants: [{ role: 'constructor', serverId: '*' }] }]) {
    assert.equal(authorize(principal, 'server.read', 'one'), false);
  }
  const admin = { id: 'a', grants: [{ role: 'administrator', serverId: '*' }] };
  assert.equal(authorize(admin, 'unknown', 'one'), false);
  assert.equal(authorize(admin, 'server.read', ''), false);
});

test('explicit permission grants are scoped and denials override all role grants', () => {
  const principal = { id: 'user', grants: [
    { role: 'administrator', serverId: '*' },
    { permission: 'backup.delete', effect: 'deny', serverId: 'one' },
    { permission: 'server.start', effect: 'allow', serverId: 'three' },
  ] };
  assert.equal(authorize(principal, 'backup.delete', 'one'), false);
  assert.equal(authorize(principal, 'backup.delete', 'two'), true);
  assert.equal(authorize(principal, 'server.start', 'three'), true);
  const limited = { id: 'user', grants: [{ permission: 'server.start', effect: 'allow', serverId: 'one' }] };
  assert.equal(authorize(limited, 'server.start', 'one'), true);
  assert.equal(authorize(limited, 'server.stop', 'one'), false);
  assert.equal(authorize(limited, 'server.start', 'two'), false);
  assert.equal(authorize({ id: 'x', grants: [{ role: 'administrator', permission: 'server.read', serverId: '*' }] }, 'backup.delete', 'one'), false);
});
