// @file: Tests for the review visual contract — diagram gates in README, expanded scheme tokens, and schema.
// @consumers: node:test runner
// @tasks: review visual-first contract

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateReviewReports } from './inbox-review-plan.cmd.ts';

const VALID_README = `# Отчёт ревью

## Фактура MR

Задача: небольшой MR без архитектурных изменений.

## Обзор

Небольшой MR.

## Архитектура

\`\`\`mermaid
flowchart TD
  A[Middleware] --> B[Store]
\`\`\`

## Поведение

n/a — тривиально

## API/DX

n/a — публичный API не менялся.

## Сценарии

n/a — тривиально

## Рост радиуса

n/a — прироста нет.

## Точки обсуждения

n/a — точек обсуждения нет.

## Решения обсуждения

Оператор подтвердил: к действиям без углубления.

## Исследование

n/a — ресерч не проводился.

## Вердикты

1 ✅

## Кандидаты

нет

## Треды

нет
`;

const VALID_TASK = `---
ref: group/project!1
headSha: abc1234
track: architecture
files:
  - foo.ts
status: filled
---

## Область

- \`foo.ts\`

## Контекст

Контекст задачи.

## Дубли

Дублей не найдено.

## Обоснование объёма

n/a — прироста SLOC нет.

## Соответствие архитектуре

n/a — тривиальное изменение без архитектурных решений.

## Архитектурные тезисы

n/a — архитектурных проблем нет.

## Примеры

n/a — поведенческих изменений нет.

## Точки обсуждения

n/a — точек обсуждения нет.

## Находки

Найдено 1 замечание.

\`\`\`mermaid
flowchart LR
  A --> B
\`\`\`

## Доказательства

[C1] — proven: Путь foo.ts:10 → симптом; Условия: пустой вход; Контрпроверка: guard не найден.

## Кандидаты

| ID | Файл | Строка | Проблема | Ось | Вид | Важность | Разбор | Локус | Доказательство | Пример | Схема |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| C1 | foo.ts | 10 | пример проблемы | NAT | suggestion | minor | point-fix | — | proven | foo.ts:10 | decision-tree |

## Вердикт

Одобрено.
`;

const VALID_RESEARCH = `# Исследование — group/project!1

## Фактура MR

Задача: небольшой MR без архитектурных изменений; факты foo.ts:10, узел PAT-0001.

## База знаний

n/a — база знаний не использовалась.

## Темы ресерча

n/a — тем для ресерча нет.

## Решение оператора

n/a — ресерч не требовался.

## Результаты

n/a — ресерч не проводился.
`;

function reportDir(readme = VALID_README): string {
  const dir = mkdtempSync(join(tmpdir(), 'inbox-visual-'));
  mkdirSync(join(dir, 'tasks'));
  writeFileSync(
    join(dir, 'PLAN.md'),
    '---\nheadSha: abc1234\n---\n\n| Дорожка | Статус |\n| --- | --- |\n'
  );
  writeFileSync(join(dir, 'tasks', 'architecture.task.md'), VALID_TASK);
  writeFileSync(join(dir, 'README.md'), readme);
  writeFileSync(join(dir, 'research.md'), VALID_RESEARCH);
  return dir;
}

describe('review visual contract', () => {
  it('valid report with diagrams/n-a passes --validate', () => {
    const dir = reportDir();
    try {
      const r = validateReviewReports(dir, 'filled');
      assert.strictEqual(r.ok, true, JSON.stringify(r));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('README architecture section with prose only fails', () => {
    const dir = reportDir(
      VALID_README.replace(
        /```mermaid\nflowchart TD\n  A\[Middleware\] --> B\[Store\]\n```/,
        'Просто описание словами, без диаграммы.'
      )
    );
    try {
      const r = validateReviewReports(dir, 'filled');
      assert.strictEqual(r.ok, false);
      if (r.ok) return;
      assert.ok(
        r.errors.some((e) => /## Архитектура must include a diagram/.test(e.error)),
        JSON.stringify(r.errors)
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('README behaviour/scenarios section with prose only fails; n/a or diagram passes', () => {
    const dir = reportDir(
      VALID_README.replace(
        '## Поведение\n\nn/a — тривиально',
        '## Поведение\n\nПростыня прозы без схемы.'
      )
    );
    try {
      const r = validateReviewReports(dir, 'filled');
      assert.strictEqual(r.ok, false);
      if (r.ok) return;
      assert.ok(
        r.errors.some((e) => /## Поведение must include a diagram/.test(e.error)),
        JSON.stringify(r.errors)
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const withDiagram = reportDir(
      VALID_README.replace(
        '## Поведение\n\nn/a — тривиально',
        '## Поведение\n\n```mermaid\nsequenceDiagram\n  A->>B: call\n```'
      )
    );
    try {
      const r = validateReviewReports(withDiagram, 'filled');
      assert.strictEqual(r.ok, true, JSON.stringify(r));
    } finally {
      rmSync(withDiagram, { recursive: true, force: true });
    }
  });

  it('--schema exposes visual contract and expanded diagram tokens', () => {
    const r = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'cli/cmd/inbox-review-plan/inbox-review-plan.cmd.ts', '--schema'],
      { encoding: 'utf8', cwd: process.cwd() }
    );
    assert.strictEqual(r.status, 0, r.stderr);
    const schema = JSON.parse(r.stdout.trim());
    assert.ok(schema.visualContract?.reportGates?.architecture);
    assert.ok(schema.visualContract?.diagramTypes?.some((t: string) => /mindmap/i.test(t)));
    const tokens: string[] = schema.allowed.schemeTokens;
    for (const token of ['decision-tree', 'mindmap', 'c4-l3', 'timeline', 'classdiagram']) {
      assert.ok(tokens.includes(token), `missing diagram token: ${token}`);
    }
  });
});
