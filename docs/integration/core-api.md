# Core integration contract (draft, v2)

This document describes only implemented interfaces. Existing v1 APIs are unchanged. The policy below is not yet wired to desktop, CLI, or remote entrypoints; those interfaces retain their v1 behavior. Do not expose them as role-protected until authentication, trusted grant storage, and authorization at every operation boundary are integrated.

## Authorization policy

Module: `src/authorization.js`.

`authorize(principal, permission, serverId) -> boolean` and `requirePermission(principal, permission, serverId) -> void`. The latter throws an error with code `FORBIDDEN` on denial. Inputs are untrusted except that the caller must obtain the principal and grants from a trusted authenticated source; never accept them from a request body. A principal has `{ id: string, grants: [{ role, serverId }] }`. Roles are `viewer`, `operator`, or `administrator`; a grant is scoped to an exact server ID or `*` for all servers. Unknown permissions, roles, malformed principals, and empty server IDs are denied. Permissions and role mappings are defined by the module. Grant issuance and revocation require `access.manage` at the trusted integration boundary.

These synchronous policy checks emit no progress events, perform no transaction, and cannot be cancelled. They have no side effects and need no rollback. The caller must authorize each operation before side effects, including retries and background tasks, and must protect credentials and grants. The policy does not authenticate users, persist grants, audit decisions, or provide resource isolation.

## Integration and feature status

No v2 feature group is claimed complete by this contract. Lifecycle, scheduling, backup, repair, sandbox, deployment, container, remote, security scanning, performance, and plugin APIs need their own validated request/response schemas, permission checks, progress/cancellation rules, error codes, and recovery guarantees before UI integration. Untrusted code must not run on the host. No EULA acceptance or telemetry is implied.

## Existing backup scheduler concurrency

`createBackupSchedule(settingsDir, clock?)` in `src/scheduler.js` retains its v1 methods: async `select(folder)`, `configure({ destination, minutes, managedOnly: true })`, `disable()`, and `run()`; synchronous `status()` and `due()`. Mutating operations on the same instance now execute in call order, including after a prior rejection. `status()` and `configure()` return copies, so changing them does not change a schedule. `run()` rejects when no active schedule is selected. An in-flight operation is not cancellable; a queued disable or server selection takes effect after it finishes. No data rollback is needed for a successful backup: it remains a separate verified snapshot; failed copies use the existing backup cleanup behavior. The existing per-instance ordering does not provide a cross-process lock, an event-driven automation engine, retention, or RBAC enforcement. Callers must serialize access across instances and authorize schedule changes at the trusted entrypoint. No shared entrypoint was modified.

## Verified backup retention preview

`planBackupRetention({ principal, serverId, root, policy }, { signal }?)` from `src/retention.js` returns a promise of `{ keep, candidates, unverified }`, each an array of the existing `listBackups` records. `root` is an absolute backup directory; the trusted integration must resolve it from the authorized server rather than accepting an arbitrary client-supplied path. `principal` and `serverId` follow the authorization policy above and require `backup.read`. `policy` is exactly `{ keepLast, daily, weekly, monthly }`, with integer values from 0 to 3650 and `keepLast` at least 1. It keeps the newest `keepLast` verified snapshots and the newest snapshot in each of the most recent requested distinct UTC days, Monday-based weeks, and calendar months. Ties use the snapshot name. The preview never modifies or deletes data; candidates are not authorization to delete and must be revalidated at any future destructive operation. Legacy snapshots are listed as unverified and never candidates; corrupt or incomplete entries are omitted by the existing listing and must also never be deleted by this preview.

Denials use `FORBIDDEN`; malformed requests use `INVALID_ARGUMENT`; cancellation before or after inventory uses `CANCELLED`; filesystem failures retain their underlying errors. No progress events are emitted. Cancellation cannot interrupt a verification already underway. The operation has no transaction or rollback because it is read-only. Verification hashes backup contents and may be slow. It does not provide retention deletion, an atomic snapshot of a concurrently changing directory, or restore orchestration; those remain integration work.
