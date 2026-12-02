import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  guidanceDocFor,
  matchHeuristics,
  matchStandingHeuristics,
  renderDynamicRequirements,
  suggestTracks,
} from '../heuristics.ts';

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

test('i18n unsupported — suggests state/UI mapping, not blind i18n demand', () => {
  const [r] = matchHeuristics('ui', [file('C.svelte', "const label = 'Отправить сообщение';")], {
    i18n: false,
  });
  assert.equal(r.id, 'DYN-I18N-TEXT');
  assert.match(r.requirement, /не обнаружен/i);
  assert.match(r.guidance, /состояни|enum|i18n/i);
});

test('guidance is carried into the obligation', () => {
  const [r] = matchHeuristics('ui', [file('a.css', '.x { color: #ff0000; }')], {
    i18n: true,
    localFirst: true,
  });
  assert.ok(r.guidance.length > 0);
});

test('UI value (color/timing) in TS fires DYN-TOKEN-IN-CODE', () => {
  assert.ok(ids('ui', file('a.ts', "const c = '#ff0000';")).includes('DYN-TOKEN-IN-CODE'));
});

test('standing — logic gets LOCAL-FIRST + INDUSTRY-PRACTICE + YAGNI + JIRA-SCOPE', () => {
  const got = matchStandingHeuristics('logic', { i18n: true, localFirst: true }).map((r) => r.id);
  assert.ok(got.includes('DYN-LOCAL-FIRST'));
  assert.ok(got.includes('DYN-INDUSTRY-PRACTICE'));
  assert.ok(got.includes('DYN-YAGNI'));
  assert.ok(got.includes('DYN-JIRA-SCOPE'));
});

test('standing — YAGNI applies to every code track, JIRA-SCOPE only to logic/ui/review', () => {
  for (const track of ['logic', 'ui', 'contract', 'config', 'tests'] as const) {
    assert.ok(
      matchStandingHeuristics(track, { i18n: true, localFirst: true }).some(
        (r) => r.id === 'DYN-YAGNI'
      ),
      `YAGNI missing on ${track}`
    );
  }
  assert.ok(
    !matchStandingHeuristics('config', { i18n: true, localFirst: true }).some(
      (r) => r.id === 'DYN-JIRA-SCOPE'
    )
  );
});

test('standing — docs gets none; localFirst=false wording is "по умолчанию"', () => {
  assert.deepEqual(matchStandingHeuristics('docs', { i18n: true, localFirst: true }), []);
  const [r] = matchStandingHeuristics('logic', { i18n: true, localFirst: false });
  assert.equal(r.id, 'DYN-LOCAL-FIRST');
  assert.match(r.requirement, /по умолчанию/i);
});

test('guidanceDocFor maps ids to on-demand doc anchors', () => {
  assert.equal(guidanceDocFor('DYN-TOKEN-TIME'), 'review-guidance.md#design-tokens');
  assert.equal(guidanceDocFor('DYN-I18N-TEXT'), 'review-guidance.md#i18n');
  assert.equal(guidanceDocFor('DYN-LOCAL-FIRST'), 'review-guidance.md#local-first');
  assert.equal(guidanceDocFor('DYN-YAGNI'), 'review-guidance.md#yagni');
  assert.equal(guidanceDocFor('DYN-JIRA-SCOPE'), 'review-guidance.md#jira-scope');
});

test('render — standing requirement has no file:line and carries doc', () => {
  const md = renderDynamicRequirements(
    matchStandingHeuristics('logic', { i18n: true, localFirst: true })
  );
  assert.match(md, /\[DYN-LOCAL-FIRST\] —/);
  assert.match(md, /review-guidance\.md#local-first/);
});

test('suggestTracks — reuses existing track names, capped at 3', () => {
  const files = [
    file('a.ts', "const apiKey = '__SECRET_9__';"),
    file('b.test.ts', 'await sleep(10);'),
    file('c.svelte', "const label = 'Отправить сообщение';"),
  ];
  const t = suggestTracks(files);
  assert.ok(t.includes('security'));
  assert.ok(t.includes('tests'));
  assert.ok(t.includes('ui'));
  assert.ok(t.length <= 3);
  for (const name of t)
    assert.ok(['security', 'tests', 'ui', 'config', 'contract', 'logic'].includes(name));
});

test('suggestTracks — empty when nothing fires', () => {
  assert.deepEqual(suggestTracks([]), []);
});

test('new domains — migration/concurrency/perf/api-compat/pii fire on their smells', () => {
  assert.ok(
    ids('logic', file('db/migrations/001.sql', 'ALTER TABLE t ADD COLUMN x TEXT;')).includes(
      'DYN-DATA-MIGRATION'
    )
  );
  assert.ok(
    ids('logic', file('a.ts', 'const c = new AbortController();')).includes('DYN-CONCURRENCY')
  );
  assert.ok(
    ids('logic', file('a.ts', 'for (const x of xs) { await fetch(x); }')).includes('DYN-PERF-N1')
  );
  assert.ok(
    ids('contract', file('a.ts', 'export interface Foo { a: string }')).includes('DYN-API-COMPAT')
  );
  assert.ok(
    ids('security', file('a.ts', "logger.info({ email: 'a@b.com' });")).includes('DYN-PII')
  );
});

test('guidanceDocFor — new domains map to docs', () => {
  assert.equal(guidanceDocFor('DYN-DATA-MIGRATION'), 'review-guidance.md#data-migration');
  assert.equal(guidanceDocFor('DYN-PERF-N1'), 'review-guidance.md#performance');
  assert.equal(guidanceDocFor('DYN-PII'), 'review-guidance.md#privacy');
});

test('research rules — spec drift / test tautology / late response / env', () => {
  assert.ok(
    ids('contract', file('specs/x.spec.md', 'status: implemented')).includes('DYN-SPEC-DRIFT')
  );
  assert.ok(
    ids('tests', file('a.test.ts', 'expect(el).toBeInTheDocument()')).includes('DYN-TEST-TAUTOLOGY')
  );
  assert.ok(ids('logic', file('a.ts', 'await load(currentEpoch);')).includes('DYN-LATE-RESPONSE'));
  assert.ok(ids('config', file('a.ts', 'process.env.FLAG')).includes('DYN-ENV-WIRED'));
});

test('missing classes — runtime/derived-ui/design-delta', () => {
  assert.ok(ids('ui', file('a.svelte', 'preserveWhitespace')).includes('DYN-RUNTIME-PERCEPTUAL'));
  assert.ok(
    ids('ui', file('a.ts', 'const caption = labelFromEntry(route);')).includes(
      'DYN-DERIVED-UI-CONTEXT'
    )
  );
  assert.ok(
    ids('docs', file('specs/x.spec.md', 'Нужна дельта UIKit и visual baseline')).includes(
      'DYN-DESIGN-DELTA'
    )
  );
});

test('wiring — new export in handler/component fires DYN-WIRING', () => {
  assert.ok(
    ids('logic', file('a.handler.ts', 'export function handle() {}')).includes('DYN-WIRING')
  );
});
