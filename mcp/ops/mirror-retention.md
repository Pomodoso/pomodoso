# Limited-sync retention audit (read only)

`audit-mirror-retention.sql` classifies limited-sync account rows by the first condition that prevents considering a purge. Run it with `psql -X --file mcp/ops/audit-mirror-retention.sql` using a read-only database role. It emits aggregate counts, no IDs, device identifiers or user data, and runs inside `BEGIN READ ONLY` with a statement deadline. It does **not** bump an epoch, change access, or delete anything. Every bucket is a hold, including `ownership_unproven`.

## Why the existing drain isn't proof of ownership

A device-bound acknowledgement tells us a device accepted a final download. It does not say where the cloud rows came from, and expiry without an acknowledgement does not tell us that a local copy exists. A currently Free user may have had a paid entitlement earlier. The first-party habit write routes can also persist data independently of sync. `synced_at`, a server timestamp, workspace ownership, a current subscription, or an active agent-sync slot cannot distinguish those rows from a mirror. Do not delete by user ID based on any of those signals.

## Gate for implementation

- Capture provenance in the write transaction, not by inspecting existing records afterwards. Cover first-party REST writes, regular push, limited push and agent writes. Treat existing and unclassified rows as protected. A later write through the regular/cloud path must invalidate exclusive mirror provenance. Inventory workspace/member links, the user-scoped mirror tables, and app records separately from directory publications, subscriptions, grants and account records. Review FK cascades before deleting anything.
- Recheck under the account lock used by both sync variants and agent mutations; serialize with subscription changes, re-pairing and account deletion. Workspaces with shared membership or uncertain origin stay protected.
- Establish **both** durable final-pull acknowledgement for the same drain and exclusive ownership for the exact rows being removed. Expiry merely closes access; it does not supply missing proof. Define recovery for no acknowledgement before enabling the destructive job.
- Change `sync_epoch` atomically with the purge; a failed/empty purge must not bump it. Afterward, both clients must clear stale sync metadata and push local rows without offering destructive cloud replacement or clobbering records. Before enabling automatic cleanup, test the failure points in the native extension and mobile apps, including interrupted pull, slot handoff, reconnection during cleanup and re-upload after an epoch change.

## Local fixture

Use an empty, already migrated disposable database named `pomodoso_mcp_e2e_*`. In it, `psql -XqAt -f mcp/ops/test-mirror-retention.sql` exercises the audit query, then rolls back the fixtures. Expected output:

```text
active_grant|1
full_sync_or_dashboard|3
no_confirmed_download|1
no_drain|1
ownership_unproven|1
retention_open|1
shared_workspace|1
subscription_unknown|1
```
