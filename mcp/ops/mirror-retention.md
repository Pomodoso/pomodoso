# Limited-sync retention audit (read only)

`audit-mirror-retention.sql` classifies limited-sync account rows by the first condition that prevents considering a purge. Run it with `psql -X --file mcp/ops/audit-mirror-retention.sql` using a read-only database role with SELECT on `agent_mirror_foreign_ref_accounts` and the relevant source tables. It emits aggregate counts, no IDs, device identifiers or user data, and runs inside `BEGIN READ ONLY` with a statement deadline. It does **not** bump an epoch, change access, or delete anything. Every bucket is a hold, including `provenance_confirmed`: it describes observed writes, not authorization for a destructive action.

## Policy (approved)

- Free accounts keep the server copy while any agent is connected. Pro and Founder Lifetime keep synced data for the life of the account; this policy doesn't apply to them.
- After the last agent is revoked, the device has 30 days to download the final copy.
- The server copy becomes eligible for erasure **7 days after the device confirms that final download** (epoch-aware ACK). Without a valid confirmation it is kept indefinitely: nobody loses data for not opening the app. Any other hold (shared workspace, cross-account reference, a row not proven to come from the mirror) also keeps the whole account; nothing is ever partially erased.
- Erasure is a real `DELETE` of the account's mirror rows plus a `sync_epoch` bump in the same transaction (AGENTS.md rule 4 exception). Devices keep their local data and re-upload it if they reconnect. Account and grant records, billing, usage, pairing and directory publications are never part of the mirror.
- Operator-run only until explicitly scheduled.

## Why the existing drain isn't proof of ownership

A device-bound acknowledgement tells us a device accepted a final download. It does not say where the cloud rows came from, and expiry without an acknowledgement does not tell us that a local copy exists. A currently Free user may have had a paid entitlement earlier. The first-party habit write routes can also persist data independently of sync. `synced_at`, a server timestamp, workspace ownership, a current subscription, or an active agent-sync slot cannot distinguish those rows from a mirror. Do not delete by user ID based on any of those signals.

## Gate for implementation

- Migration 035 captures provenance in the write transaction. Existing rows start unproven. Limited push and agent writes use a transaction-local, account-bound marker after admission; a cloud or first-party write clears provenance and later limited writes cannot take it back. The inventory excludes directory publications, subscriptions and grants. An eventual erasure transaction still has to recheck the inventory, ownership and **inbound foreign-key references**, including legacy references created before write validation.
- Recheck under the account lock used by both sync variants and agent mutations; serialize with subscription changes, re-pairing and account deletion. Workspaces with shared membership or uncertain origin stay protected.
- **No confirmed download, no automatic purge.** Keep those accounts on hold indefinitely. The download window still closes 30 days after revocation, but the retention wait is a separate 7 days (168 hours) from the valid confirmation (policy above). Only an epoch-aware acknowledgement from the matching device and receipt can clear the recovery hold. An old ACK cannot be retroactively upgraded by a retry. Migration 037 adds the epoch proof column and a view of both sides of legacy cross-account references. The audit applies the holds, but it is only a candidate screen, not an erasure transaction. The audit also holds both accounts when a JSON priority, Today or backlog list references a task in another account. A future erasure transaction must recheck these edges under its own concurrency controls; an audit result is not proof of safety.
- Change `sync_epoch` atomically with the purge; a failed/empty purge must not bump it. Afterward, both clients must clear stale sync metadata and push local rows without offering destructive cloud replacement or clobbering records. Before enabling automatic cleanup, test the failure points in the native extension and mobile apps, including interrupted pull, slot handoff, reconnection during cleanup and re-upload after an epoch change.

## Disposable concurrency experiment (not a retirement implementation)

`DATABASE_URL=… node mcp/ops/test-mirror-retention-barrier.mjs` requires `psql` in `PATH` and an empty, already migrated **loopback** `pomodoso_mcp_e2e_*` database. It proves that a fixed PostgreSQL `NOWAIT` table-lock barrier declines to run when a session already holds a conflicting write lock, blocks inventory writes (including JSON order writes) while held, and releases the locks on rollback. It also proves the gap: an account-locked request that has checked the epoch but not written yet can coexist with the barrier, as can plain reads. It writes no rows. Do not equate this barrier with an erasure guard or run it against production: it affects unrelated accounts without fencing those in-flight requests. A subsequent design must prevent an in-flight sync request from using an old epoch across the barrier and prove incremental cursor correctness and client reupload. No destructive job or epoch change is enabled.

## Local fixture

Use an empty, already migrated disposable database named `pomodoso_mcp_e2e_*`. In it, `psql -XqAt -f mcp/ops/test-mirror-retention.sql` exercises the audit query, then rolls back the fixtures. Expected output:

```text
active_grant|1
awaiting_download|1
empty|1
epoch_recovery_unproven|1
foreign_reference|8
full_sync_or_dashboard|3
no_confirmed_download|2
no_drain|1
ownership_unproven|1
provenance_confirmed|2
retention_open|2
shared_workspace|1
subscription_unknown|1
```
