// "Publish" on an app installed from a file: the extension opens the web
// dashboard with the app's file in the URL fragment, and the dashboard's
// publish form starts with it. A fragment, not a query: browsers never send it
// to a server, so the file doesn't land in any request log.

import { stringify } from 'yaml';

import type { PluginManifest } from './manifest.ts';

/** `…/dashboard/apps#publish=<this>` */
export const PUBLISH_DRAFT_PARAM = 'publish';

/** The app's file as YAML, what the publish form shows and checks. */
export function manifestToYaml(manifest: PluginManifest): string {
  return stringify(manifest, { lineWidth: 0 });
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/** The fragment (without `#`) that carries `text` to the publish form. */
export function encodePublishDraft(text: string): string {
  return `${PUBLISH_DRAFT_PARAM}=${toBase64Url(new TextEncoder().encode(text))}`;
}

/** Bigger than any file the directory would take; a longer fragment isn't ours. */
const MAX_DRAFT_CHARS = 512 * 1024;

/**
 * The file a fragment carries, or null when it carries none (or something that
 * doesn't decode). The text is only ever shown in the form and checked there
 * like a pasted file, never run, so a crafted link can't do more than a paste.
 */
export function decodePublishDraft(hash: string): string | null {
  const h = hash.startsWith('#') ? hash.slice(1) : hash;
  const prefix = `${PUBLISH_DRAFT_PARAM}=`;
  if (!h.startsWith(prefix) || h.length > MAX_DRAFT_CHARS) return null;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(fromBase64Url(h.slice(prefix.length)));
    return text.trim() ? text : null;
  } catch {
    return null;
  }
}
