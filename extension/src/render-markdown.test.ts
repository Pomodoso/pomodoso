import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderTaskMarkdown } from './render-markdown.ts';

test('task Markdown preserves formatting and normal links', () => {
  const html = renderTaskMarkdown('**Focus**\n[Docs](https://example.com/?q=x&other=y)');
  assert.match(html, /<strong>Focus<\/strong><br>/);
  assert.match(html, /href="https:\/\/example\.com\/\?q=x&amp;other=y"/);
});

test('task previews show raw markup as text and never load Markdown images', () => {
  const html = renderTaskMarkdown('<b>literal</b>\n\n![Diagram](https://example.com/image.png)');
  assert.match(html, /&lt;b&gt;literal&lt;\/b&gt;/);
  assert.match(html, /Diagram/);
  assert.doesNotMatch(html, /<img|image\.png/);
});

test('only web and mail links become anchors', () => {
  const html = renderTaskMarkdown('[Local](file:///test.txt) [Insecure](http://example.com) <help@example.com>');
  assert.doesNotMatch(html, /file:/);
  assert.match(html, /href="http:\/\/example\.com\/"/);
  assert.match(html, /href="mailto:help@example\.com"/);
});
