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
    `---\nstatus: ${status}\n---\n\n## Контекст\nx\n\n## Точки обсуждения\nn/a — точек обсуждения нет.\n\n## Находки\nx\n\n## Доказательства\nx\n\n## Кандидаты\nx\n\n## Вердикт\nx\n\n## Дубли\nn/a\n\n## Обоснование объёма\nn/a\n`
  );
  writeFileSync(
    join(dir, 'README.md'),
    '## Фактура MR\nфакты\n\n## Обзор\nx\n\n## Архитектура\n```mermaid\nflowchart LR\nA-->B\n```\n\n## Поведение\nx\n\n## Сценарии\nx\n\n## Точки обсуждения\nn/a — точек обсуждения нет.\n\n## Решения обсуждения\nОператор подтвердил: к действиям.\n\n## Исследование\nn/a — ресерч не проводился.\n\n## Кандидаты\n| ID | Файл | Строка | Проблема | Ось | Вид | Важность | Разбор | Локус | Доказательство |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n\n## Вердикт\nok\n\n**Проверки:** 🚦 🔀 🔁 🧪\n**DONE:** ✅ ГОТОВО · треды 1/1\n'
  );
  writeFileSync(
    join(dir, 'research.md'),
    '## Фактура MR\nЗадача: небольшой MR без архитектурных изменений; факты foo.ts:10, узел PAT-0001.\n\n## База знаний\nn/a — база знаний не использовалась.\n\n## Темы ресерча\nn/a — тем для ресерча нет.\n\n## Решение оператора\nn/a — ресерч не требовался.\n\n## Результаты\nn/a — ресерч не проводился.\n'
  );
  return dir;
}

test('quality — filled complete report scores high', () => {
  const r = assessReviewQuality(fixture('filled'));
  assert.ok(r.score >= 80, JSON.stringify(r));
  assert.ok(!r.missing.some((m) => m.startsWith('tasks-filled')));
  assert.ok(!r.missing.some((m) => m.startsWith('ladder')));
  assert.ok(!r.missing.some((m) => m.startsWith('discussion-gate')));
  assert.ok(!r.missing.some((m) => m.startsWith('research-gate')));
});

test('quality — missing discussion points and research artifact are flagged', () => {
  const dir = fixture('filled');
  writeFileSync(
    join(dir, 'tasks', 'architecture.task.md'),
    '---\nstatus: filled\n---\n\n## Контекст\nx\n'
  );
  writeFileSync(join(dir, 'README.md'), '## Обзор\nx\n');
  writeFileSync(join(dir, 'research.md'), '## Фактура MR\nx\n');
  const r = assessReviewQuality(dir);
  assert.ok(
    r.missing.some((m) => m.startsWith('discussion-gate')),
    JSON.stringify(r.missing)
  );
  assert.ok(
    r.missing.some((m) => m.startsWith('research-gate')),
    JSON.stringify(r.missing)
  );
});

test('quality — plausible/arch-suspect README candidate requires resolved/converted H/Q reference', () => {
  const dir = fixture('filled');
  const readme = readFileSync(join(dir, 'README.md'), 'utf8').replace(
    '## Кандидаты\n',
    '## Кандидаты\n| ID | Файл | Строка | Проблема | Ось | Вид | Важность | Разбор | Локус | Доказательство |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n| C1 | a.ts | 1 | x | NAT | new-line-comment | major | arch-suspect | src/a.ts | proven |\n'
  );
  writeFileSync(join(dir, 'README.md'), readme);
  const r = assessReviewQuality(dir);
  assert.ok(
    r.missing.some((m) => m.startsWith('candidates-proof')),
    JSON.stringify(r.missing)
  );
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

test('quality — delta mode tolerates legacy research/tasks and legacy plausible candidates', () => {
  const dir = fixture('filled');
  writeFileSync(
    join(dir, 'tasks', 'delta-2026-12-21.task.md'),
    '## Контекст\nдельта\n\n## Точки обсуждения\nn/a — точек сверх дельты нет.\n'
  );
  writeFileSync(
    join(dir, 'research.md'),
    '# Research\n\n## T-01 — старый формат\n\n' +
      'Подробный факт из старого research с достаточным объёмом текста, ссылками и выводами для проверки legacy-формата. '.repeat(
        4
      )
  );
  const readme = readFileSync(join(dir, 'README.md'), 'utf8')
    .replace('## Фактура MR\nфакты\n\n', '')
    .replace(
      '## Кандидаты\n',
      '## Кандидаты\n| ID | Файл | Строка | Проблема | Ось | Вид | Важность | Разбор | Локус | Доказательство |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n| C1 | a.ts | 1 | old | NAT | new-line-comment | major | arch-suspect | src/a.ts | plausible |\n'
    );
  writeFileSync(join(dir, 'README.md'), readme);
  writeFileSync(
    join(dir, 'context.json'),
    JSON.stringify({
      myLogin: 'me',
      author: 'author',
      lastReviewedHeadSha: 'base',
      headChanged: { kind: 'fast_forward', newCommitCount: 1 },
    })
  );
  const r = assessReviewQuality(dir);
  for (const id of ['tasks-filled', 'discussion-gate', 'research-gate', 'candidates-proof']) {
    assert.ok(!r.missing.some((m) => m.startsWith(id)), `${id} in ${JSON.stringify(r.missing)}`);
  }
});

test('quality — peer/service threads are skipped, author-started unresolved thread fails', () => {
  const dir = fixture('filled');
  writeFileSync(join(dir, 'context.json'), JSON.stringify({ myLogin: 'me', author: 'mr-author' }));
  const discussions = [
    {
      resolved: false,
      notes: [
        { author: 'peer', username: 'peer', body: 'peer finding' },
        { author: 'mr-author', username: 'mr-author', body: 'peer replied' },
      ],
    },
    {
      resolved: false,
      notes: [{ author: 'mr-author', username: 'mr-author', body: '/sg-start-ai-scan' }],
    },
  ];
  writeFileSync(join(dir, 'discussions.json'), JSON.stringify(discussions));
  assert.ok(!assessReviewQuality(dir).missing.some((m) => m.startsWith('threads-answered')));

  discussions.push({
    resolved: false,
    notes: [{ author: 'mr-author', username: 'mr-author', body: 'please check this' }],
  });
  writeFileSync(join(dir, 'discussions.json'), JSON.stringify(discussions));
  assert.ok(assessReviewQuality(dir).missing.some((m) => m.startsWith('threads-answered')));

  discussions[discussions.length - 1] = {
    resolved: false,
    notes: [{ author: 'mr-author', username: 'mr-author', body: '/please check this thread' }],
  };
  writeFileSync(join(dir, 'discussions.json'), JSON.stringify(discussions));
  assert.ok(
    assessReviewQuality(dir).missing.some((m) => m.startsWith('threads-answered')),
    'slash-prefixed prose must still require an answer'
  );
});

test('quality — synthetic reachability row passes only with a TEST finding', () => {
  const dir = fixture('filled');
  const verification = (withFinding: boolean) =>
    `---\nstatus: filled\n---\n\n## Контекст\nx\n\n## Кандидаты\n${withFinding ? '| V1 | a.ts | 1 | x | TEST | new-line-comment | minor | point-fix | — | proven |\n' : ''}\n\n## Достижимость тестов\n\n| Тест | Узел графа | Класс входа | Сценарий и подготовка | Наблюдаемый результат | Вердикт |\n| --- | --- | --- | --- | --- | --- |\n| t1 | — | synthetic | synthetic setup | synthetic result | synthetic |\n`;
  writeFileSync(join(dir, 'tasks', 'verification.task.md'), verification(true));
  assert.ok(!assessReviewQuality(dir).missing.some((m) => m.startsWith('reachability')));
  writeFileSync(join(dir, 'tasks', 'verification.task.md'), verification(false));
  assert.ok(assessReviewQuality(dir).missing.some((m) => m.startsWith('reachability')));
});

test('quality — spec-verdict accepts new spec-audit vocabulary', () => {
  const dir = fixture('filled');
  writeFileSync(
    join(dir, 'context.json'),
    JSON.stringify({ changeset: { files: [{ path: 'specs/x.md' }] } })
  );
  const readme =
    readFileSync(join(dir, 'README.md'), 'utf8') + '\n## Аудит спецификаций\nconsistent\n';
  writeFileSync(join(dir, 'README.md'), readme);
  assert.ok(!assessReviewQuality(dir).missing.some((m) => m.startsWith('spec-verdict')));
});

test('quality — README delta heading activates delta mode with verified context', () => {
  const dir = fixture('filled');
  writeFileSync(
    join(dir, 'context.json'),
    JSON.stringify({
      myLogin: 'me',
      author: 'author',
      lastReviewedHeadSha: 'base',
      headChanged: { kind: 'fast_forward', newCommitCount: 1 },
    })
  );
  const readme = readFileSync(join(dir, 'README.md'), 'utf8') + '\n## Дельта-обновление\nдельта\n';
  writeFileSync(join(dir, 'README.md'), readme);
  writeFileSync(
    join(dir, 'research.md'),
    '# Research\n\n## T-01 — старый формат\n\n' +
      'Подробный факт из старого research с достаточным объёмом текста, ссылками и выводами для проверки legacy-формата. '.repeat(
        4
      )
  );
  const r = assessReviewQuality(dir);
  assert.ok(!r.missing.some((m) => m.startsWith('research-gate')), JSON.stringify(r.missing));
});

test('quality — inline review.task.md with sections is checked as logic/test task', () => {
  const dir = fixture('filled');
  writeFileSync(
    join(dir, 'tasks', 'review.task.md'),
    '---\nstatus: filled\n---\n\n## Дубли\nn/a\n\n## Обоснование объёма\nn/a\n\n## Достижимость тестов\n\n| Тест | Узел графа | Класс входа | Сценарий и подготовка | Наблюдаемый результат | Вердикт |\n| --- | --- | --- | --- | --- | --- |\n| t1 | — | app | real | ok | reachable |\n'
  );
  const r = assessReviewQuality(dir);
  assert.ok(!r.missing.some((m) => m.startsWith('tests-reachability')), JSON.stringify(r.missing));
  writeFileSync(
    join(dir, 'tasks', 'review.task.md'),
    '---\nstatus: filled\n---\n\n## Дубли\n\n## Обоснование объёма\n\n## Достижимость тестов\n'
  );
  const r2 = assessReviewQuality(dir);
  assert.ok(
    r2.missing.some((m) => m.startsWith('dup-sloc')),
    JSON.stringify(r2.missing)
  );
  assert.ok(
    r2.missing.some((m) => m.startsWith('tests-reachability')),
    JSON.stringify(r2.missing)
  );
});
