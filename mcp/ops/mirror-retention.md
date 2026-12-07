# Limited-sync retention: audit and retirement

`audit-mirror-retention.sql` classifies limited-sync account rows by the first condition that prevents considering a purge. Run it with `psql -X --file mcp/ops/audit-mirror-retention.sql` using a read-only database role with `EXECUTE` on `agent_mirror_retention_hold` and `agent_mirror_has_foreign_ref` and `SELECT` on what they read: `agent_sync`, `subscription`, `agent`, `workspace`, `workspace_member`, `task`, `project`, `task_order`, `habit`, `habit_log`, `achievement`, `pomodoro_session`, `meeting`, and the views `agent_mirror_rows` and `agent_mirror_foreign_ref_accounts`. It emits aggregate counts, no IDs, device identifiers or user data, and runs inside `BEGIN READ ONLY` with a statement deadline. It does **not** bump an epoch, change access, or delete anything. Every bucket is a hold, including `provenance_confirmed`: it describes observed writes, not authorization for a destructive action.

## Policy (approved)

- Free accounts keep the server copy while any agent is connected. Pro and Founder Lifetime keep synced data for the life of the account; this policy doesn't apply to them.
- After the last agent is revoked, the device has 30 days to download the final copy.
- The server copy becomes eligible for erasure **7 days after the device confirms that final download** (epoch-aware ACK). Without a valid confirmation it is kept indefinitely: nobody loses data for not opening the app. Any other hold (shared workspace, cross-account reference, a row not proven to come from the mirror) also keeps the whole account; nothing is ever partially erased.
- Erasure is a real `DELETE` of the account's mirror rows plus a `sync_epoch` bump in the same transaction (AGENTS.md rule 4 exception). Devices keep their local data and re-upload it if they reconnect. Account and grant records, billing, usage, pairing and directory publications are never part of the mirror.
- Operator-run only until explicitly scheduled.

## Retiring one account (operator)

`pomodoso-backend retire-agent-mirror <user-uuid>` is a dry run: it prints `Eligible { rows }` or the hold, and changes nothing. Add `--execute` to erase. One account, one transaction (`src/agent_retention.rs`):

1. `FOR UPDATE NOWAIT` on the user row: conflicts with every account-locked request (sync, agent tools, pairing/OAuth, drain ACK) and with any new row referencing the user. Busy accounts are skipped, never waited on.
2. `FOR SHARE` on the subscription and `FOR UPDATE` on `agent_sync`; `FOR UPDATE` on the account's workspaces, tasks, projects and habits so no new FK reference appears.
3. `agent_mirror_retention_hold()` (migration 038, the same function the audit uses) must return `provenance_confirmed`.
4. Delete children before parents, only rows still marked `agent_mirror`; if the deleted count differs from the pre-count or anything remains, roll back (`changed_during_erasure`).
5. Bump `sync_epoch` in the same transaction. Devices that reconnect get `409 sync_epoch_mismatch`, clear their sync metadata and re-upload local data; a device without agents just keeps its local copy.

Before the first real `--execute`: older builds without sync-epoch recovery treat the new epoch as a permanent sync error (local data stays intact, but sync stops). Only run it once the store releases with epoch recovery (extension 1.4.5 and the first iOS release after 1.0.1) have been out long enough that the account's devices run them.

The erasure locks the user row with `NOWAIT`, every later lock wait is capped at 2 s and each statement at 30 s; a lock wait or deadlock returns `Busy` and a statement timeout `TimedOut`. Locks cover FK references only: a reference without a FK (another account's order list, `pomodoro_session.task_id`, `meeting.project_id`) written after the check isn't blocked, but it only ends up naming an id that no longer exists; nothing of that account is changed.

Exit code 0 for eligible/erased, 2 for a hold, `Busy` (account in use, lock wait or deadlock: retry later) or `TimedOut` (a check ran past 30 s: investigate, don't just retry). A dry run repeats the client-version warning on stderr. The output carries no content. Running it twice is safe: after an erasure the old download proof no longer matches the epoch.

## Why the existing drain isn't proof of ownership

A device-bound acknowledgement tells us a device accepted a final download. It does not say where the cloud rows came from, and expiry without an acknowledgement does not tell us that a local copy exists. A currently Free user may have had a paid entitlement earlier. The first-party habit write routes can also persist data independently of sync. `synced_at`, a server timestamp, workspace ownership, a current subscription, or an active agent-sync slot cannot distinguish those rows from a mirror. Do not delete by user ID based on any of those signals.

## How the holds work

- Migration 035 captures provenance in the write transaction. Existing rows start unproven. Limited push and agent writes use a transaction-local, account-bound marker after admission; a cloud or first-party write clears provenance and later limited writes cannot take it back. The inventory excludes directory publications, subscriptions and grants. The erasure (`src/agent_retention.rs`) rechecks the inventory, ownership and **inbound references** in both directions, including legacy references created before write validation, under its own locks.
- Recheck under the account lock used by both sync variants and agent mutations; serialize with subscription changes, re-pairing and account deletion. Workspaces with shared membership or uncertain origin stay protected.
- **No confirmed download, no automatic purge.** Keep those accounts on hold indefinitely. The download window still closes 30 days after revocation, but the retention wait is a separate 7 days (168 hours) from the valid confirmation (policy above). Only an epoch-aware acknowledgement from the matching device and receipt can clear the recovery hold. An old ACK cannot be retroactively upgraded by a retry. Migration 037 adds the epoch proof column and a view of both sides of legacy cross-account references. The audit applies the holds, but it is only a candidate screen, not an erasure. Both accounts are held when a JSON priority, Today or backlog list references a task in the other. The erasure (see “Retiring one account” above) rechecks every hold for its one account under its own locks; an audit result is never proof of safety. (The comment in migration 037 that the audit computes references once still holds for the reference set: `mirror-retention-query.sql` builds it in one pass and passes it to the per-account function.)
- Change `sync_epoch` atomically with the purge; a failed/empty purge must not bump it. Afterward, both clients must clear stale sync metadata and push local rows without offering destructive cloud replacement or clobbering records. Before enabling automatic cleanup, test the failure points in the native extension and mobile apps, including interrupted pull, slot handoff, reconnection during cleanup and re-upload after an epoch change.

## Disposable concurrency experiment (rejected table-barrier design)

`DATABASE_URL=… node mcp/ops/test-mirror-retention-barrier.mjs` requires `psql` in `PATH` and an empty, already migrated **loopback** `pomodoso_mcp_e2e_*` database. It proves that a fixed PostgreSQL `NOWAIT` table-lock barrier declines to run when a session already holds a conflicting write lock, blocks inventory writes (including JSON order writes) while held, and releases the locks on rollback. It also proves the gap: an account-locked request that has checked the epoch but not written yet can coexist with the barrier, as can plain reads. It writes no rows. Do not equate this barrier with an erasure guard or run it against production: it affects unrelated accounts without fencing those in-flight requests. That is why the erasure locks the account row instead (see “Retiring one account”). The experiment itself writes nothing and changes no epoch.

## Local fixture

Use an empty, already migrated disposable database named `pomodoso_mcp_e2e_*`. In it, `psql -XqAt -f mcp/ops/test-mirror-retention.sql` exercises the audit query, then rolls back the fixtures. Expected output:

```text
active_grant|1
awaiting_download|1
empty|1
epoch_recovery_unproven|1
foreign_reference|23
full_sync_or_dashboard|3
no_confirmed_download|2
no_drain|1
ownership_unproven|1
provenance_confirmed|2
retention_open|2
shared_workspace|1
subscription_unknown|1
```
