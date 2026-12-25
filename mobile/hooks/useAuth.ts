import { deleteAccount as apiDeleteAccount, getMe, resetPasswordForEmail, sendMagicLink, signInWithEmail, signOut as supabaseSignOut, signUpWithEmail, TokenApiClient, updatePassword as supabaseUpdatePassword } from '@pomodoso/api';
import { syncModeFor, type Entitlements } from '@pomodoso/types';
import type { Session } from '@supabase/supabase-js';
import * as AppleAuthentication from 'expo-apple-authentication';
import * as Crypto from 'expo-crypto';
import * as Linking from 'expo-linking';
import { router } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import { stopAppClockOnSignOut } from '@/hooks/useAppTimer';
import { API_URL, getMobileSupabase, isAuthConfigured } from '@/lib/supabase';
import { syncNow } from '@/utils/sync';
import { recordSyncEntitlement, resolveSyncChoice } from '@/utils/syncChoice';

// Matches @pomodoso/types' FREE_ENTITLEMENTS exactly (kept as a literal here
// rather than importing the value — same Metro-can't-resolve-a-value-import-
// from-@pomodoso/types constraint documented in useSettings.ts; Entitlements
// above is fine as import type for the same reason).
const FREE_ENTITLEMENTS: Entitlements = {
  plan: 'free',
  features: {
    sync: false,
    dashboard: false,
    multi_workspace: false,
    calendar: false,
    ai_summary: false,
    history_unlimited: false,
    api_integrations: false,
    agents: false,
    agent_sync: false,
    agent_uses_per_day: 10,
    private_plugins: false,
    max_devices: 1,
    max_workspaces: 1,
    history_days: 30,
  },
};

// Where Supabase redirects after a magic link / signup confirmation / password
// reset email is followed. app.json's "scheme": "pomodoso" already makes this
// deep link openable; no extra native config needed.
const REDIRECT_URL = Linking.createURL('auth-callback');

// Where auth *emails* send the user (sign-up confirmation, magic link,
// password reset): a page on pomodoso.com that forwards to REDIRECT_URL.
// Mail apps open links in in-app browsers that block a redirect straight to a
// custom scheme, which left people on a blank page; that page offers a button
// instead. Google sign-in keeps REDIRECT_URL, since the auth session it runs
// in intercepts the scheme itself.
const EMAIL_REDIRECT_URL = 'https://pomodoso.com/app-callback';

export interface AuthState {
  session: Session | null;
  entitlements: Entitlements;
  loading: boolean;
  isConfigured: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string) => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  /** Native Sign in with Apple (iOS). Resolves without a session if the user
   *  cancels the Apple sheet. Required by App Store guideline 4.8 because the
   *  app also offers Google. */
  signInWithApple: () => Promise<void>;
  sendMagicLinkEmail: (email: string) => Promise<void>;
  resetPassword: (email: string) => Promise<void>;
  updatePassword: (newPassword: string) => Promise<void>;
  signOut: () => Promise<void>;
  /** Deletes the account on the server (data and login), then signs out.
   *  What lives on this device stays: it never needed an account. */
  deleteAccount: () => Promise<void>;
  /** Re-reads entitlements from the backend. Called after a purchase: the app
   *  sends Apple's signed transaction to /iap/verify, which writes the
   *  subscription row, and only then does /me report Pro — so the app has to
   *  ask again rather than trusting what the purchase sheet returned. */
  refreshEntitlements: () => Promise<void>;
}

// Extracts access_token/refresh_token from a Supabase auth redirect URL and
// establishes the session. Supabase puts them in the URL fragment
// (#access_token=...&refresh_token=...), which Linking.parse doesn't split
// out on its own, so this parses the fragment manually — same shape as
// extension's oauthFlow (useAuth.ts) handles for its OAuth callback, just
// arriving via a universal/deep link here instead of chrome.identity.
async function applySessionFromUrl(url: string): Promise<void> {
  const hashIndex = url.indexOf('#');
  if (hashIndex === -1) return;
  const params = new URLSearchParams(url.slice(hashIndex + 1));
  const accessToken = params.get('access_token');
  const refreshToken = params.get('refresh_token');
  if (!accessToken || !refreshToken) return;
  // A password-reset link lands here too (same "pomodoso://auth-callback"
  // redirect as magic link/signup) — Supabase tells them apart via
  // type=recovery in the fragment. Navigate BEFORE setSession below, not
  // after: if the login screen happens to still be mounted, it closes
  // itself on ANY session appearing (its own useAuth instance's session
  // effect), and that would race a post-setSession router.push and pop the
  // reset screen right back off before the user sees it. replace (not
  // push) unmounts login synchronously here, so its effect never gets the
  // chance to fire (mirrors web's ResetPassword.tsx, reached the same way
  // there).
  if (params.get('type') === 'recovery') {
    router.replace('/reset-password');
  }
  const supabase = getMobileSupabase();
  const { error } = await supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
  if (error) {
    console.warn('Failed to apply session from auth redirect', error);
    return;
  }
  // Magic link / signup confirmation: don't rely solely on login.tsx's own
  // `if (auth.session) router.back()` effect to leave the screen — that
  // depends on ITS OWN useAuth() instance's onAuthStateChange listener
  // firing and re-rendering before the user notices, which is a real gap
  // when the deep link reopens the app from the background (observed on
  // device: session was set correctly, but the login screen didn't leave
  // until manually navigated back). Navigate explicitly here instead, same
  // as the recovery branch above already does for its own screen.
  if (params.get('type') !== 'recovery') {
    router.replace('/');
  }
}

// Entitlements live outside any one component. Every screen calls useAuth()
// and used to hold its own copy, so a purchase made in the Paywall refreshed
// the Paywall's copy only: Account & Sync went on showing "Free" until it was
// remounted. One shared value means a refresh anywhere reaches every screen.
//
// Every mounted screen still fetches /me, and the responses can land out of
// order. A response is applied unless a newer one has already been applied
// or the account has changed since it was sent (sign-out, switch, deletion).
// So a slow response can neither undo a post-purchase refresh nor bring back
// the previous account's plan, while a newer request that *fails* does not
// throw away an older one that succeeded.
let sharedEntitlements: Entitlements = FREE_ENTITLEMENTS;
const entitlementListeners = new Set<() => void>();
let accountEpoch = 0;
let requestSeq = 0;
let appliedSeq = 0;

interface EntitlementTicket { epoch: number; seq: number }

function setEntitlements(next: Entitlements): void {
  sharedEntitlements = next;
  entitlementListeners.forEach(listener => listener());
}

function beginEntitlementRequest(): EntitlementTicket {
  return { epoch: accountEpoch, seq: ++requestSeq };
}

/** Writes the response if nothing newer or a reset got there first. */
function applyEntitlements(ticket: EntitlementTicket, next: Entitlements): boolean {
  if (ticket.epoch !== accountEpoch || ticket.seq < appliedSeq) return false;
  appliedSeq = ticket.seq;
  setEntitlements(next);
  return true;
}

function resetEntitlements(): void {
  accountEpoch++;
  appliedSeq = requestSeq;
  setEntitlements(FREE_ENTITLEMENTS);
}

function subscribeEntitlements(listener: () => void): () => void {
  entitlementListeners.add(listener);
  return () => entitlementListeners.delete(listener);
}

function getEntitlements(): Entitlements {
  return sharedEntitlements;
}

// Static web rendering has no store to read; nobody is signed in there.
function getServerEntitlements(): Entitlements {
  return FREE_ENTITLEMENTS;
}

export function useAuth(): AuthState {
  const [session, setSession] = useState<Session | null>(null);
  const entitlements = useSyncExternalStore(subscribeEntitlements, getEntitlements, getServerEntitlements);
  const [loading, setLoading] = useState(true);

  const fetchEntitlements = useCallback(async (accessToken: string) => {
    if (!API_URL) return;
    const ticket = beginEntitlementRequest();
    try {
      const client = new TokenApiClient(API_URL, accessToken);
      const me = await getMe(client);
      // Superseded by a newer applied response or a reset while this was out.
      if (!applyEntitlements(ticket, me.entitlements)) return;

      // syncNow() runs from triggers with no access to React state, so the
      // answer is cached where they can read it. Syncing right here when the
      // account turns out to be entitled matters: useSyncLifecycle fires on
      // the session appearing, which usually beats this request, and that
      // attempt is now skipped. Without this a Pro user would wait for the
      // 60s poll after every sign-in.
      const mode = syncModeFor(me.entitlements.features);
      recordSyncEntitlement(mode);
      if (mode !== 'off') {
        void syncNow().catch(err => console.warn('[sync] post-entitlement sync failed', err));
      }
    } catch (err) {
      // Network/backend hiccup — stay on whatever entitlements were last
      // known (or FREE_ENTITLEMENTS on first load) rather than throwing;
      // the user is still signed in either way.
      console.warn('Failed to fetch entitlements', err);
    }
  }, []);

  useEffect(() => {
    if (!isAuthConfigured()) {
      setLoading(false);
      return;
    }
    const supabase = getMobileSupabase();
    let mounted = true;

    void supabase.auth.getSession().then(async ({ data }) => {
      if (!mounted) return;
      setSession(data.session);
      // Wait for entitlements too (fetchEntitlements never throws — it
      // warns and keeps the current value on failure) before flipping
      // loading off. Otherwise a signed-in Pro user briefly reads as
      // "Free" the moment Settings mounts: loading would go false right
      // after getSession resolves, while entitlements are still sitting
      // on the FREE_ENTITLEMENTS default until the separate /me call
      // finishes.
      if (data.session) await fetchEntitlements(data.session.access_token);
      if (mounted) setLoading(false);
    });

    const { data: sub } = supabase.auth.onAuthStateChange((event, newSession) => {
      setSession(newSession);
      // Sign-out, or a session that expired for good.
      if (event === 'SIGNED_OUT') stopAppClockOnSignOut();
      if (newSession) {
        void fetchEntitlements(newSession.access_token);
      } else {
        resetEntitlements();
        recordSyncEntitlement('off');
        resolveSyncChoice();
      }
    });

    // Handles both: the app already running when the redirect link is
    // tapped (event listener), and a cold start from tapping the link
    // (getInitialURL) — a magic link email is very often opened after the
    // app was fully closed.
    const linkingSub = Linking.addEventListener('url', ({ url }) => {
      void applySessionFromUrl(url);
    });
    void Linking.getInitialURL().then(url => {
      if (url) void applySessionFromUrl(url);
    });

    return () => {
      mounted = false;
      sub.subscription.unsubscribe();
      linkingSub.remove();
    };
  }, [fetchEntitlements]);

  const signIn = useCallback(async (email: string, password: string) => {
    await signInWithEmail(getMobileSupabase(), email, password);
  }, []);

  const signUp = useCallback(async (email: string, password: string) => {
    await signUpWithEmail(getMobileSupabase(), email, password, EMAIL_REDIRECT_URL);
  }, []);

  // Mirrors extension's oauthFlow (popup/useAuth.ts) — a popup/RN app can't
  // receive a normal browser redirect the way web's signInWithProvider does,
  // so skipBrowserRedirect gets back the Google authorize URL instead of
  // navigating, and an in-app browser session (not the OS browser — this one
  // reliably returns control to the app on redirect) drives it. The
  // resulting pomodoso://auth-callback#access_token=... is the exact same
  // shape magic link/signup already produce, so applySessionFromUrl handles
  // it unchanged — no new callback plumbing needed, just a new trigger.
  const signInWithGoogle = useCallback(async () => {
    const supabase = getMobileSupabase();
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: REDIRECT_URL, skipBrowserRedirect: true },
    });
    if (error) throw error;
    if (!data.url) throw new Error('No Google auth URL returned');
    const result = await WebBrowser.openAuthSessionAsync(data.url, REDIRECT_URL);
    if (result.type === 'success' && result.url) {
      await applySessionFromUrl(result.url);
    }
  }, []);

  // Native sheet → identity token → Supabase, no browser involved. The nonce
  // Apple signs is the SHA-256 of the one Supabase checks, which is what ties
  // the token to this request.
  const signInWithApple = useCallback(async () => {
    const rawNonce = Crypto.randomUUID();
    const hashedNonce = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, rawNonce);
    let credential: AppleAuthentication.AppleAuthenticationCredential;
    try {
      credential = await AppleAuthentication.signInAsync({
        requestedScopes: [
          AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
          AppleAuthentication.AppleAuthenticationScope.EMAIL,
        ],
        nonce: hashedNonce,
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'ERR_REQUEST_CANCELED') return;
      throw err;
    }
    if (!credential.identityToken) throw new Error('Apple did not return an identity token');

    const supabase = getMobileSupabase();
    const { error } = await supabase.auth.signInWithIdToken({
      provider: 'apple',
      token: credential.identityToken,
      nonce: rawNonce,
    });
    if (error) throw error;

    // Apple sends the name only the first time someone signs in, and never
    // inside the token, so it is saved now or not at all.
    const name = [credential.fullName?.givenName, credential.fullName?.familyName].filter(Boolean).join(' ');
    if (name) {
      // updateUser reports API failures in `error`, not by throwing. One retry,
      // then it is logged: signing in already worked, and a missing display
      // name falls back to the email everywhere.
      for (let attempt = 0; attempt < 2; attempt++) {
        const { error: nameError } = await supabase.auth.updateUser({ data: { full_name: name } });
        if (!nameError) break;
        console.warn('[auth] saving the Apple name failed', nameError);
      }
    }
  }, []);

  const sendMagicLinkEmail = useCallback(async (email: string) => {
    await sendMagicLink(getMobileSupabase(), email, EMAIL_REDIRECT_URL);
  }, []);

  const resetPassword = useCallback(async (email: string) => {
    await resetPasswordForEmail(getMobileSupabase(), email, EMAIL_REDIRECT_URL);
  }, []);

  const updatePassword = useCallback(async (newPassword: string) => {
    await supabaseUpdatePassword(getMobileSupabase(), newPassword);
  }, []);

  // No purchase identity to detach: nothing caches who bought what on this
  // device. Each purchase carries the buyer's user id inside the transaction
  // Apple signs, so a second account signing in here simply owns none of them.
  const signOut = useCallback(async () => {
    await supabaseSignOut(getMobileSupabase());
    setSession(null);
    resetEntitlements();
    // Cleared here too, not just in React state: the cache outlives this
    // component, and leaving it set would let the next account on this device
    // sync on the strength of the previous one's plan.
    recordSyncEntitlement('off');
  }, []);

  const deleteAccount = useCallback(async () => {
    const token = session?.access_token;
    if (!token || !API_URL) throw new Error('Not signed in');
    // Sign in with Apple: Apple requires revoking the user's token when the
    // account is deleted. A fresh authorization code is the only thing the
    // app can hand the server for that, so the user confirms with Apple once
    // more. Cancelling that sheet cancels the deletion.
    let appleAuthorizationCode: string | undefined;
    const providers = (session?.user.app_metadata?.providers as string[] | undefined) ?? [];
    // The server refuses to delete an Apple account without this code, so a
    // device without Sign in with Apple gets a clear error from it instead of
    // a silent deletion that leaves the Apple authorization behind.
    if (providers.includes('apple') && (await AppleAuthentication.isAvailableAsync())) {
      const credential = await AppleAuthentication.signInAsync({ requestedScopes: [] });
      appleAuthorizationCode = credential.authorizationCode ?? undefined;
      if (!appleAuthorizationCode) throw new Error('Apple did not return an authorization code');
    }
    await apiDeleteAccount(new TokenApiClient(API_URL, token), { appleAuthorizationCode });
    // The login no longer exists, so there is no server session to revoke:
    // only the stored one on this device is cleared.
    await getMobileSupabase().auth.signOut({ scope: 'local' }).catch(err => console.warn('sign out after delete', err));
    setSession(null);
    resetEntitlements();
    recordSyncEntitlement('off');
  }, [session?.access_token, session?.user.app_metadata?.providers]);

  const refreshEntitlements = useCallback(async () => {
    const token = session?.access_token;
    if (token) await fetchEntitlements(token);
  }, [session?.access_token, fetchEntitlements]);

  return {
    session,
    entitlements,
    loading,
    refreshEntitlements,
    isConfigured: isAuthConfigured(),
    signIn,
    signUp,
    signInWithGoogle,
    signInWithApple,
    sendMagicLinkEmail,
    resetPassword,
    updatePassword,
    signOut,
    deleteAccount,
  };
}
