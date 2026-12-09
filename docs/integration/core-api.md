# Core integration contract (draft, v2)

This document describes only implemented interfaces. Existing v1 APIs are unchanged. The policy below is not yet wired to desktop, CLI, or remote entrypoints; those interfaces retain their v1 behavior. Do not expose them as role-protected until authentication, trusted grant storage, and authorization at every operation boundary are integrated.

## Authorization policy

Module: `src/authorization.js`.

`authorize(principal, permission, serverId) -> boolean` and `requirePermission(principal, permission, serverId) -> void`. The latter throws an error with code `FORBIDDEN` on denial. Inputs are untrusted except that the caller must obtain the principal and grants from a trusted authenticated source; never accept them from a request body. A principal has `{ id: string, grants: [{ role, serverId }] }`. Roles are `viewer`, `operator`, or `administrator`; a grant is scoped to an exact server ID or `*` for all servers. Unknown permissions, roles, malformed principals, and empty server IDs are denied. Permissions and role mappings are defined by the module. Grant issuance and revocation require `access.manage` at the trusted integration boundary.

These synchronous policy checks emit no progress events, perform no transaction, and cannot be cancelled. They have no side effects and need no rollback. The caller must authorize each operation before side effects, including retries and background tasks, and must protect credentials and grants. The policy does not authenticate users, persist grants, audit decisions, or provide resource isolation.

## Integration and feature status

No v2 feature group is claimed complete by this contract. Lifecycle, scheduling, backup, repair, sandbox, deployment, container, remote, security scanning, performance, and plugin APIs need their own validated request/response schemas, permission checks, progress/cancellation rules, error codes, and recovery guarantees before UI integration. Untrusted code must not run on the host. No EULA acceptance or telemetry is implied.
