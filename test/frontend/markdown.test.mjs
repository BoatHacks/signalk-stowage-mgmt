import { test } from 'node:test';
import assert from 'node:assert';
import { renderMarkdown } from '../../public/js/markdown.js';

test('quotes in a link address stay inside the href attribute', () => {
  const out = renderMarkdown('[x](" data-x="1)');
  assert.ok(out.includes('href="&quot; data-x=&quot;1"'), out);
});

test('only web, mail, phone and relative addresses become links', () => {
  for (const url of ['https://example.org/a', 'mailto:a@example.org', 'tel:+4912', '#/items/1', 'docs/manual.pdf', 'page?x=a:b']) {
    assert.ok(renderMarkdown(`[x](${url})`).includes(`href="${url}"`), url);
  }
  for (const url of ['javascript:alert`1`', ' JavaScript:alert`1`', 'data:text/html,hi', 'java\tscript:alert`1`']) {
    assert.ok(!renderMarkdown(`[x](${url})`).includes('<a '), url);
  }
});
