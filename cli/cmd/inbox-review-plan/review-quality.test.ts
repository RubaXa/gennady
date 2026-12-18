// @file: Review-quality gate tests — deterministic score/missing checks over a report dir.
// @consumers: inbox-review-plan (--quality)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assessReviewQuality } from './inbox-review-plan.cmd.ts';

function fixture(status = 'filled') {
  const dir = mkdtempSync(join(tmpdir(), 'quality-'));
  mkdirSync(join(dir, 'tasks'));
  writeFileSync(join(dir, 'PLAN.md'), '---\nheadSha: abc\n---\n');
  writeFileSync(
    join(dir, 'tasks', 'architecture.task.md'),
    `---\nstatus: ${status}\n---\n\n## Контекст\nx\n\n## Находки\nx\n\n## Доказательства\nx\n\n## Кандидаты\nx\n\n## Вердикт\nx\n\n## Дубли\nn/a\n\n## Обоснование объёма\nn/a\n`
  );
  writeFileSync(
    join(dir, 'README.md'),
    '## Карта изменения\nx\n\n## Архитектура\n```mermaid\nflowchart LR\nA-->B\n```\n\n## Поведение\nx\n\n## Сценарии\nx\n\n## Кандидаты\n| ID | Файл | Строка | Проблема | Ось | Вид | Важность | Разбор | Локус | Доказательство |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n\n## Вердикт\nok\n\n**Проверки:** 🚦 🔀 🔁 🧪\n**DONE:** ✅ ГОТОВО · треды 1/1\n'
  );
  return dir;
}

test('quality — filled complete report scores high', () => {
  const r = assessReviewQuality(fixture('filled'));
  assert.ok(r.score >= 80, JSON.stringify(r));
  assert.ok(!r.missing.some((m) => m.startsWith('tasks-filled')));
});

test('quality — ambiguous or misplaced DONE state is flagged', () => {
  for (const done of [
    '**DONE:** почти — открытых находок нет',
    '**DONE:** треды 1/1 — ✅ ГОТОВО',
  ]) {
    const dir = fixture('filled');
    const readme = readFileSync(join(dir, 'README.md'), 'utf8').replace(
      '**DONE:** ✅ ГОТОВО · треды 1/1',
      done
    );
    writeFileSync(join(dir, 'README.md'), readme);
    const r = assessReviewQuality(dir);
    assert.ok(
      r.missing.some((m) => m.startsWith('done-line')),
      `${done} → ${JSON.stringify(r.missing)}`
    );
  }
});

test('quality — scaffolded tasks are flagged', () => {
  const r = assessReviewQuality(fixture('scaffolded'));
  assert.ok(
    r.missing.some((m) => m.startsWith('tasks-filled')),
    JSON.stringify(r)
  );
});

test('quality — unanswered DYN obligation is flagged', () => {
  const dir = fixture('filled');
  writeFileSync(
    join(dir, 'tasks', 'interface.task.md'),
    '---\nstatus: filled\n---\n\n## Контекст\nx\n\n## Находки\nx\n\n## Доказательства\nx\n\n## Кандидаты\nx\n\n## Вердикт\nx\n\n## Динамические требования\n- [DYN-TOKEN-TIME] `a.css:1` — token? → 🔲\n'
  );
  const r = assessReviewQuality(dir);
  assert.ok(
    r.missing.some((m) => m.startsWith('dyn-answered')),
    JSON.stringify(r)
  );
});

test('quality — blocker without proven is a hard fail', () => {
  const dir = fixture('filled');
  const readme = readFileSync(join(dir, 'README.md'), 'utf8').replace(
    '## Кандидаты\n',
    '## Кандидаты\n| C1 | a.ts | 1 | x | NAT | new-line-comment | blocker | point-fix | — | plausible |\n'
  );
  writeFileSync(join(dir, 'README.md'), readme);
  const r = assessReviewQuality(dir);
  assert.equal(r.hardFail, true, JSON.stringify(r));
  assert.equal(r.score, 0);
});

test('quality — spec/test claims require verdicts', () => {
  const dir = fixture('filled');
  writeFileSync(
    join(dir, 'context.json'),
    JSON.stringify({ changeset: { files: [{ path: 'specs/x.md' }, { path: 'a.test.ts' }] } })
  );
  const r = assessReviewQuality(dir);
  assert.ok(
    r.missing.some((m) => m.startsWith('spec-verdict')),
    JSON.stringify(r)
  );
  assert.ok(
    r.missing.some((m) => m.startsWith('test-red-proof')),
    JSON.stringify(r)
  );
});

test('quality — bloat (scope/code/test) + reachability', () => {
  const dir = fixture('filled');
  writeFileSync(
    join(dir, 'context.json'),
    JSON.stringify({
      changeset: {
        files: Array.from({ length: 60 }, (_, i) => ({ path: `f${i}.ts` })),
        byCategory: { code: { plus: 1500 }, tests: { plus: 4000 } },
      },
    })
  );
  writeFileSync(
    join(dir, 'tasks', 'verification.task.md'),
    '---\nstatus: filled\n---\n\n## Контекст\nx\n\n## Находки\nx\n\n## Доказательства\nx\n\n## Кандидаты\nx\n\n## Вердикт\nx\n\n## Достижимость тестов\n| c1 | synthetic |\n'
  );
  const r = assessReviewQuality(dir);
  for (const id of ['code-bloat', 'test-bloat', 'scope-bloat', 'reachability']) {
    assert.ok(
      r.missing.some((m) => m.startsWith(id)),
      `${id} missing in ${JSON.stringify(r.missing)}`
    );
  }
});

test('quality — MR with a Jira key requires the task to be consulted', () => {
  const dir = fixture('filled');
  writeFileSync(
    join(dir, 'context.json'),
    JSON.stringify({ title: 'Chat fix', description: 'Closes MAILCORE-2290' })
  );
  const before = assessReviewQuality(dir);
  assert.ok(
    before.missing.some((m) => m.startsWith('jira-scope')),
    JSON.stringify(before)
  );
  writeFileSync(
    join(dir, 'tasks', 'architecture.task.md'),
    `${readFileSync(join(dir, 'tasks', 'architecture.task.md'), 'utf8')}\n## Jira\n\nMAILCORE-2290: решение закрывает задачу, радиус не раздут: затронуты только chat-pane и его тесты. Требования не упущены: пустой абзац и trim покрыты.\n`
  );
  assert.ok(!assessReviewQuality(dir).missing.some((m) => m.startsWith('jira-scope')));
});

test('quality — unresolved YAGNI verdict and abstract without finding are flagged', () => {
  const dir = fixture('filled');
  const yagni = (verdictA: string, verdictB: string) =>
    `\n## YAGNI (новые сущности)\n\n| Сущность | Файл:строка | Потребителей (не тесты) | Обоснование | Вердикт |\n| --- | --- | --- | --- | --- |\n| \`A\` | \`a.ts:1\` | 1 |  | ${verdictA} |\n| \`B\` | \`a.ts:2\` | 1 |  | ${verdictB} |\n`;
  const taskPath = join(dir, 'tasks', 'architecture.task.md');
  const base = readFileSync(taskPath, 'utf8');

  writeFileSync(taskPath, base + yagni('?', '?'));
  assert.ok(assessReviewQuality(dir).missing.some((m) => m.startsWith('yagni')));

  writeFileSync(taskPath, base + yagni('justified', 'abstract'));
  const abstract = assessReviewQuality(dir);
  assert.ok(
    abstract.missing.some((m) => m.startsWith('yagni') && m.includes('abstract')),
    JSON.stringify(abstract.missing)
  );

  writeFileSync(
    join(dir, 'README.md'),
    readFileSync(join(dir, 'README.md'), 'utf8').replace(
      '## Кандидаты\n',
      '## Кандидаты\n| C1 | a.ts | 2 | `B` — обёртка без второго потребителя | ARCH | new-line-comment | minor | point-fix | — | proven |\n'
    )
  );
  assert.ok(!assessReviewQuality(dir).missing.some((m) => m.startsWith('yagni')));
});
