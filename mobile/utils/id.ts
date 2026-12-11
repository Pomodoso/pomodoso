import * as Crypto from 'expo-crypto';

// CLAUDE.md rule 3: all IDs are client-generated UUIDs — required for
// offline creation and conflict-free sync. Every hook used to define its
// own local `uid()` returning a Date.now()+random string, not a real UUID;
// that would have made every entity silently un-syncable once Fase B's sync
// engine ships — the backend's parse_entity_id does
// uuid::Uuid::parse_str(&e.id).ok() and drops anything that doesn't parse,
// with no error surfaced to the client.
export function uid(): string {
  return Crypto.randomUUID();
}

export { habitLogId } from '@pomodoso/types';
