import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchHeuristics, renderDynamicRequirements } from '../heuristics.ts';

const file = (path: string, ...lines: string[]) => ({
  path,
  addedEntries: lines.map((text, i) => ({ lineNo: i + 1, text })),
});

const ids = (track: string, f: ReturnType<typeof file>) =>
  matchHeuristics(track, [f]).map((r) => r.id);

test('design tokens — animation duration literal fires, token does not', () => {
  assert.deepEqual(ids('ui', file('a.css', '.x { transition: width 300ms ease; }')), [
    'DYN-TOKEN-TIME',
  ]);
  assert.deepEqual(ids('ui', file('a.css', '.x { transition: width var(--dur-fast); }')), []);
});

test('design tokens — color hex fires', () => {
  assert.ok(ids('ui', file('a.css', '.x { color: #ff0000; }')).includes('DYN-TOKEN-COLOR'));
  assert.deepEqual(ids('ui', file('a.css', '.x { color: var(--fg); }')), []);
});

test('i18n — user-facing literal fires, t() does not', () => {
  assert.ok(
    ids('ui', file('C.svelte', "const label = 'Отправить сообщение';")).includes('DYN-I18N-TEXT')
  );
  assert.deepEqual(ids('ui', file('C.svelte', "const label = t('send.message');")), []);
});

test('i18n — aria-label literal fires', () => {
  assert.ok(ids('ui', file('C.svelte', 'aria-label="Закрыть"')).includes('DYN-I18N-ARIA'));
});

test('magic number — literal fires, named const does not', () => {
  assert.ok(ids('logic', file('a.ts', 'setTimeout(run, 5000);')).includes('DYN-MAGIC-NUM'));
  assert.deepEqual(ids('logic', file('a.ts', 'setTimeout(run, RETRY_MS);')), []);
});

test('secret — literal fires as blocker', () => {
  const [r] = matchHeuristics('security', [file('a.ts', "const apiKey = 'sk-live-1234567890';")]);
  assert.equal(r.id, 'DYN-SECRET');
  assert.equal(r.severity, 'blocker');
});

test('console.log fires DYN-LOG', () => {
  assert.ok(ids('logic', file('a.ts', "console.log('x');")).includes('DYN-LOG'));
});

test('test sleep fires only for test track', () => {
  assert.ok(ids('tests', file('a.test.ts', 'await sleep(100);')).includes('DYN-TEST-SLEEP'));
  assert.ok(!ids('logic', file('a.test.ts', 'await sleep(100);')).includes('DYN-TEST-SLEEP'));
});

test('track scoping — ui rules do not fire for logic, review matches all', () => {
  const f = file('a.css', '.x { transition: 300ms; }');
  assert.deepEqual(ids('logic', f), []);
  assert.ok(ids('review', f).includes('DYN-TOKEN-TIME'));
});

test('renderDynamicRequirements — one line per rule with verdict placeholder', () => {
  const md = renderDynamicRequirements([
    {
      id: 'DYN-TOKEN-TIME',
      track: 'ui',
      file: 'a.css',
      line: 3,
      snippet: '.x { transition: 300ms; }',
      requirement: 'token?',
      counterCheck: 'one-off?',
      severity: 'minor',
    },
  ]);
  assert.match(md, /\[DYN-TOKEN-TIME\] `a\.css:3`/);
  assert.match(md, /→ 🔲/);
});
