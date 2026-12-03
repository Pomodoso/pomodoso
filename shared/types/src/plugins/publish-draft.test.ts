import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { parsePluginFile } from './parse.ts';
import { decodePublishDraft, encodePublishDraft, manifestToYaml } from './publish-draft.ts';

test('a publish link carries the file whole, non-ASCII included', () => {
  const text = 'name: Café ☕\nid: cafe\n';
  assert.equal(decodePublishDraft(`#${encodePublishDraft(text)}`), text);
  assert.equal(decodePublishDraft(encodePublishDraft(text)), text);
});

test('anything else in the fragment is not a draft', () => {
  assert.equal(decodePublishDraft(''), null);
  assert.equal(decodePublishDraft('#access_token=abc'), null);
  assert.equal(decodePublishDraft('#publish='), null);
  assert.equal(decodePublishDraft('#publish=%%%'), null);
  // Bytes that aren't UTF-8.
  assert.equal(decodePublishDraft('#publish=_w'), null);
});

test('the YAML of an installed manifest reads back as the same app', () => {
  const r = parsePluginFile(readFileSync(new URL('./examples/kanban.yaml', import.meta.url), 'utf8'));
  if (!r.ok) assert.fail(JSON.stringify(r.issues));
  const again = parsePluginFile(manifestToYaml(r.manifest));
  if (!again.ok) assert.fail(JSON.stringify(again.issues));
  assert.deepEqual(again.manifest, r.manifest);
});
