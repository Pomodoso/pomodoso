import { decodePublishDraft } from '@pomodoso/types/plugins';

// The file an extension's "Publish this app" sends in the URL fragment
// (`/dashboard/apps#publish=…`). Taken out of the URL as the page boots, before
// analytics or error reporting can record the address, and kept for this tab
// only: if the dashboard first sends the user to sign in, the form still gets
// it afterwards.

const KEY = 'pomodoso.publish_draft';

/** Moves a draft from the URL fragment to session storage. Call once, first thing on the client. */
export function capturePublishDraft(): void {
  const text = decodePublishDraft(window.location.hash);
  if (text === null) return;
  try {
    sessionStorage.setItem(KEY, text);
  } catch {
    // Storage full or blocked: the user can still paste the file.
  }
  history.replaceState(history.state, '', window.location.pathname + window.location.search);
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
