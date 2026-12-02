// @file: Scope-signal tests — Jira refs, new-entity detection, YAGNI section/verdict parsing.
// @consumers: inbox-review-plan (--scaffold, --quality, --yagni)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectJiraRefs,
  parseNewEntities,
  parseYagniVerdicts,
  rankByYagniRisk,
  renderYagniSection,
} from './review-scope.ts';

test('jira — strong key, ambiguous short key and browse URL are separated', () => {
  const r = detectJiraRefs(
    'Implement MAILCORE-2290 (see FR-042) https://jira.example.com/browse/IMSERVER-26735'
  );
  assert.deepEqual(r.keys, ['IMSERVER-26735', 'MAILCORE-2290']);
  assert.ok(r.ambiguous.includes('FR-042'));
  assert.ok(r.urls.some((u) => u.includes('IMSERVER-26735')));
});

test('jira — no references yields empty sets', () => {
  const r = detectJiraRefs('Just a fix for the chat pane');
  assert.deepEqual(r, { keys: [], ambiguous: [], urls: [] });
});

test('entities — only top-level declarations, locals are ignored', () => {
  const diff = [
    '+++ b/src/a.ts',
    '@@ -1,0 +1,4 @@',
    '+export function createThing() {',
    '+  const localValue = 1;',
    '+  return localValue;',
    '+}',
    '+++ b/src/b.ts',
    '@@ -10,0 +11,1 @@',
    '+type Helper = string;',
  ].join('\n');
  const got = parseNewEntities(diff);
  assert.deepEqual(
    got.map((e) => `${e.symbol}@${e.file}:${e.line}`),
    ['createThing@src/a.ts:1', 'Helper@src/b.ts:11']
  );
});

test('yagni — section pre-fills used for multi-consumer, ? otherwise', () => {
  const md = renderYagniSection([
    { symbol: 'Used', file: 'a.ts', line: 1, consumers: 3 },
    { symbol: 'OnlyOnce', file: 'a.ts', line: 2, consumers: 1 },
    { symbol: 'Dead', file: 'a.ts', line: 3, consumers: 0 },
  ]);
  assert.match(md, /\| `Used` \| `a\.ts:1` \| 3 \| {2}\| used \|/);
  assert.equal(parseYagniVerdicts(md).find((r) => r.symbol === 'OnlyOnce')?.verdict, '?');
  assert.equal(parseYagniVerdicts(md).find((r) => r.symbol === 'Dead')?.verdict, '?');
});

test('yagni — verdicts parse from a filled section and stop at the next heading', () => {
  const body = [
    '## YAGNI (новые сущности)',
    '',
    '| Сущность | Файл:строка | Потребителей (не тесты) | Обоснование | Вердикт |',
    '| --- | --- | --- | --- | --- |',
    '| `A` | `a.ts:1` | 2 |  | used |',
    '| `B` | `a.ts:2` | 1 | сокращает 3 копии | justified |',
    '| `C` | `a.ts:3` | 1 |  | abstract |',
    '',
    '## Находки',
    '| X |',
  ].join('\n');
  assert.deepEqual(parseYagniVerdicts(body), [
    { symbol: 'A', verdict: 'used' },
    { symbol: 'B', verdict: 'justified' },
    { symbol: 'C', verdict: 'abstract' },
  ]);
});

test('yagni — ranked by risk ascending (0 consumers first), capped', () => {
  const entities = Array.from({ length: 25 }, (_, i) => ({
    symbol: `S${i}`,
    file: 'a.ts',
    line: i + 1,
    consumers: i % 4,
  }));
  const ranked = rankByYagniRisk(entities);
  assert.equal(ranked.length, 20);
  assert.ok(ranked[0].consumers <= ranked[ranked.length - 1].consumers);
});

test('entities — declarations inside *.test.ts / *.spec.ts are ignored', () => {
  const diff = [
    '+++ b/src/a.test.ts',
    '@@ -1,0 +1,1 @@',
    '+export const FIXTURE = 1;',
    '+++ b/src/b.ts',
    '@@ -1,0 +1,1 @@',
    '+export const REAL = 1;',
  ].join('\n');
  assert.deepEqual(
    parseNewEntities(diff).map((e) => e.symbol),
    ['REAL']
  );
});
