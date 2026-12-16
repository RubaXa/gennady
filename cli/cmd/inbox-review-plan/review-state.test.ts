// @file: Review-state tests — structured state.json built from context/discussions/tasks.
// @consumers: inbox-review-plan (--state)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildReviewState, runBenchmark } from './inbox-review-plan.cmd.ts';

test('state — builds ref/head/threads/findings/dyn from report files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'state-'));
  mkdirSync(join(dir, 'tasks'));
  writeFileSync(
    join(dir, 'context.json'),
    JSON.stringify({
      ref: 'mail/messenger!1',
      myRole: 'reviewer',
      headChanged: { kind: 'fast_forward', newCommitCount: 2 },
      worktree: { diffRefs: { head_sha: 'abcdef1234567890' } },
    })
  );
  writeFileSync(
    join(dir, 'discussions.json'),
    JSON.stringify([
      { id: 'd1234567', resolved: false, notes: [{ username: 'y.golubev', body: 'q' }] },
    ])
  );
  writeFileSync(
    join(dir, 'tasks', 'architecture.task.md'),
    '---\nstatus: filled\n---\n\n## Кандидаты\n| ID | Файл | Строка | Проблема | Ось | Вид | Важность | Разбор | Локус | Доказательство |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n| C1 | a.ts | 1 | x | NAT | new-line-comment | major | point-fix | — | proven |\n\n## Динамические требования\n- [DYN-TOKEN-TIME] `a.css:1` — x → ✅\n- [DYN-I18N-TEXT] `b.svelte:2` — y → 🔲\n'
  );
  const st = buildReviewState(dir);
  assert.equal(st.ref, 'mail/messenger!1');
  assert.equal(st.reviewedHeadSha, 'abcdef1234567890');
  assert.equal(st.threads.length, 1);
  assert.equal(st.threads[0].author, 'y.golubev');
  assert.equal(st.findings.length, 1);
  assert.equal(st.findings[0].id, 'C1');
  assert.equal(st.findings[0].proof, 'proven');
  assert.equal(st.dyn.total, 2);
  assert.equal(st.dyn.answered, 1);
});

test('benchmark — recall/precision vs golden findings', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bench-'));
  mkdirSync(join(dir, 'tasks'));
  writeFileSync(
    join(dir, 'tasks', 'architecture.task.md'),
    '---\nstatus: filled\n---\n\n## Кандидаты\n| ID | Файл | Строка | Проблема | Ось | Вид | Важность | Разбор | Локус | Доказательство |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n| C1 | a.ts | 5 | x | NAT | new-line-comment | major | point-fix | — | proven |\n'
  );
  const golden = join(dir, 'golden.json');
  writeFileSync(golden, JSON.stringify([{ file: 'a.ts', line: 5 }]));
  const r = runBenchmark(dir, golden);
  assert.equal(r.recall, 1);
  assert.equal(r.precision, 1);
  assert.equal(r.matched, 1);
});
