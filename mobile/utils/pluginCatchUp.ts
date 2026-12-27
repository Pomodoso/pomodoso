import { ApiError, getMe, TokenApiClient } from '@pomodoso/api';
import { syncModeFor } from '@pomodoso/types';

import { API_URL, getMobileSupabase, isAuthConfigured } from '@/lib/supabase';
import { syncNow } from '@/utils/sync';
import { getSyncMode, recordSyncEntitlement } from '@/utils/syncChoice';

/** Another device holds the account's agent mirror, so this one doesn't sync. */
const notThisDevice = (e: unknown) => e instanceof ApiError && e.status === 403 && (e.message === 'device_limit' || e.message === 'agent_sync_draining');

/**
 * Whether what other devices wrote is here, or this device doesn't sync at
 * all. False when a sync failed or waits for the user's answer, so nothing
 * should be written over rows that may be behind.
 */
export async function catchUp(): Promise<boolean> {
  if (!API_URL || !isAuthConfigured()) return false;
  const supabase = getMobileSupabase();
  try {
    const session = (await supabase.auth.getSession()).data.session;
    if (!session) return false;
    const sameUser = async () => (await supabase.auth.getSession()).data.session?.user.id === session.user.id;
    // "off" is also what's stored before the plan is known (just signed in),
    // so it's asked rather than believed.
    if (getSyncMode() === 'off') {
      const mode = syncModeFor((await getMe(new TokenApiClient(API_URL, session.access_token))).entitlements.features);
      // The answer is the previous account's if it changed while asking.
      if (!(await sameUser())) return false;
      if (mode === 'off') return true;
      recordSyncEntitlement(mode);
    }
    const outcome = await syncNow();
    return outcome !== 'waiting' && (await sameUser());
  } catch (e) {
    return notThisDevice(e);
  }
}
