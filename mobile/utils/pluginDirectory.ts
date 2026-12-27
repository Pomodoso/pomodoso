import { ApiError, getDirectoryPage, getMyPlugin, PublicApiClient, TokenApiClient, type DirectoryPage } from '@pomodoso/api';
import { validatePluginData, type PluginManifest } from '@pomodoso/types/plugins';

import { API_URL, getMobileSupabase, isAuthConfigured } from '@/lib/supabase';

// What the directory has for an installed app (mobile's side of the
// extension's useDirectoryUpdates.ts and directory.ts). Public, or the
// user's own for a private app.

export interface LatestListing {
  /** Null when there's no answer, or it isn't a file this build opens. */
  manifest: PluginManifest | null;
  /** The directory answered that it doesn't have it (taken down, or private to someone else). */
  gone: boolean;
}

const TTL_MS = 60 * 60 * 1000;
const cache = new Map<string, LatestListing & { at: number }>();

async function session() {
  return isAuthConfigured() ? (await getMobileSupabase().auth.getSession()).data.session : null;
}

/** Signed out, a listing that isn't public may still be the user's: that's not gone. */
async function openListing(slug: string, token: string | undefined): Promise<DirectoryPage | 'sign-in'> {
  try {
    return await getDirectoryPage(new PublicApiClient(API_URL!), slug);
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) throw e;
    return token ? getMyPlugin(new TokenApiClient(API_URL!, token), slug) : 'sign-in';
  }
}

/**
 * The latest version this build can open, asked at most once an hour per app
 * (`fresh` asks again). Null when the directory couldn't be reached: that's
 * not remembered, so it's asked again next time.
 */
export async function latestListing(slug: string, fresh = false): Promise<LatestListing | null> {
  if (!API_URL) return null;
  const current = await session().catch(() => null);
  const key = `${current?.user.id ?? ''}:${slug}`;
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.at < TTL_MS) return hit;
  let found: LatestListing;
  try {
    const page = await openListing(slug, current?.access_token);
    const r = page === 'sign-in' ? null : validatePluginData(page.manifest);
    found = { manifest: r?.ok ? r.manifest : null, gone: false };
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) return null;
    found = { manifest: null, gone: true };
  }
  cache.set(key, { ...found, at: Date.now() });
  return found;
}
