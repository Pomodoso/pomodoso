import { PUBLISH_DRAFT_PARAM, decodePublishDraft } from '@pomodoso/types/plugins';

// The file an extension's "Publish this app" sends in the URL fragment
// (`/dashboard/apps#publish=…`). Taken out of the URL as the page boots, before
// analytics or error reporting can record the address, and kept for this tab
// only: if the dashboard first sends the user to sign in, the form still gets
// it afterwards.

const KEY = 'pomodoso.publish_draft';

const PAGE = '/dashboard/apps';

/**
 * Moves a draft from the URL fragment to session storage. Call once, first
 * thing on the client. Returns whether it took one out of the URL. Only the
 * publish page takes one: a link to any other page can't leave a draft
 * waiting in the tab. A fragment that doesn't decode leaves the URL all the
 * same, so a broken file isn't recorded either.
 */
export function capturePublishDraft(): boolean {
  if (!window.location.hash.startsWith(`#${PUBLISH_DRAFT_PARAM}=`)) return false;
  if (window.location.pathname.replace(/\/+$/, '') === PAGE) {
    const text = decodePublishDraft(window.location.hash);
    if (text !== null) {
      try {
        sessionStorage.setItem(KEY, text);
      } catch {
        // Storage full or blocked: the user can still paste the file.
      }
    }
  }
  history.replaceState(history.state, '', window.location.pathname + window.location.search);
  return true;
}

/** The draft waiting for the publish form, once: reading it clears it. */
export function takePublishDraft(): string | null {
  try {
    const text = sessionStorage.getItem(KEY);
    if (text !== null) sessionStorage.removeItem(KEY);
    return text;
  } catch {
    return null;
  }
}
