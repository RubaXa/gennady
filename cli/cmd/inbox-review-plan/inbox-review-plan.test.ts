// @file: Tests for inbox-review-plan command — deterministic track classification, plus the
//   document-pipeline scaffold/validate modes and the inbox --reset reports cleanup.
// @consumers: node:test runner
// @tasks: TSK-102, TSK-103, TSK-134

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  writeFileSync,
  mkdirSync,
  rmSync,
  mkdtempSync,
  existsSync,
  readFileSync,
  utimesSync,
} from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { gcStaleReports } from '../inbox/_core/logic/state-paths.logic.ts';

function runPlan(args: string[]) {
  return spawnSync(
    'node',
    ['--import', 'tsx', 'cli/cmd/inbox-review-plan/inbox-review-plan.cmd.ts', ...args],
    {
      encoding: 'utf8',
      cwd: process.cwd(),
    }
  );
}

function runValidate(dir: string, stage?: string) {
  const args = ['--validate', dir];
  if (stage) args.push('--stage', stage);
  return runPlan(args);
}

// #region START_SCAFFOLD_TEST_HELPERS — tiny git-repo fixture builders for --scaffold tests

function makeGitRepo(prefix: string): string {
  const dir = join(process.cwd(), `.tmp-review-plan-${prefix}-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['-C', dir, 'init'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@test.com'], {
    stdio: 'ignore',
  });
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Test'], { stdio: 'ignore' });
  return dir;
}

function commitAll(dir: string, message: string): void {
  execFileSync('git', ['-C', dir, 'add', '.'], { stdio: 'ignore' });
  execFileSync('git', ['-C', dir, 'commit', '-m', message], { stdio: 'ignore' });
}

// #endregion END_SCAFFOLD_TEST_HELPERS

// #region START_VALIDATE_TEST_HELPERS — hand-built report-dir fixtures for --validate schema gate

const CANDIDATES_HEADER =
  '| ID | Файл | Строка | Проблема | Ось | Вид | Важность | Разбор | Локус | Доказательство | Пример | Схема |';
const CANDIDATES_SEPARATOR =
  '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |';

function taskContent(
  opts: {
    headSha?: string;
    status?: string;
    context?: string;
    findings?: string;
    proofs?: string;
    verdict?: string;
    candidatesRow?: string;
    mermaidBlock?: string;
    examples?: string;
    discussionPoints?: string;
  } = {}
): string {
  const {
    headSha: sha = 'abc1234',
    status = 'filled',
    context = 'Контекст задачи.',
    findings = 'Найдено N проблем.',
    proofs = '[C1] — proven: Путь foo.ts:10 → симптом; Условия: пустой вход; Контрпроверка: guard не найден.',
    verdict = 'Одобрено.',
    candidatesRow = '| C1 | foo.ts | 10 | пример проблемы | NAT | suggestion | minor | point-fix | — | proven | foo.ts:10 | defect-path |',
    mermaidBlock = '\n```mermaid\nflowchart LR\n  A --> B\n```',
    examples = 'n/a — поведенческих изменений нет.',
    discussionPoints = 'n/a — точек обсуждения нет.',
  } = opts;

  return `---
ref: group/project!1
headSha: ${sha}
track: architecture
files:
  - foo.ts
status: ${status}
---

## Область

- \`foo.ts\`

## Контекст

${context}

## Дубли

Дублей не найдено.

## Обоснование объёма

n/a — прироста SLOC нет.

## Соответствие архитектуре

n/a — тривиальное изменение без архитектурных решений.

## Архитектурные тезисы

n/a — архитектурных проблем нет.

## Примеры

${examples}

## Точки обсуждения

${discussionPoints}

## Находки

${findings}
${mermaidBlock}

## Доказательства

${proofs}

## Кандидаты

${CANDIDATES_HEADER}
${CANDIDATES_SEPARATOR}
${candidatesRow}

## Вердикт

${verdict}
`;
}

function planContent(planHeadSha = 'abc1234'): string {
  return `---
ref: group/project!1
headSha: ${planHeadSha}
base: HEAD~1
mode: fan_out
createdAt: 2026-01-01T00:00:00.000Z
---

# План ревью — group/project!1

| Дорожка | Файлов | Строк | Фокус | Статус |
| --- | --- | --- | --- | --- |
| logic | 1 | 2 | focus | filled |
`;
}

// Default synthesis README: non-empty Архитектура with a closed mermaid diagram (passes the
// filled-stage README gate). Tests that probe the gate override this via `readme`.
const VALID_README = `# Review Report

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

const TOPICS_HEADER =
  '| Тема | Из каких фактов / узлов следует | Что ищем | Зачем | Решение оператора |';
const TOPICS_SEP = '| --- | --- | --- | --- | --- |';

function selectedResearch(
  overrides: {
    fact?: string;
    base?: string;
    topics?: string;
    decision?: string;
    results?: string;
  } = {}
): string {
  const fact = overrides.fact ?? 'Задача: проверить кэш сессий; факты foo.ts:10, узел PAT-0001.';
  const base =
    overrides.base ?? 'Использован PAT-0001; детали: gennady research show PAT-0001 --json.';
  const topics =
    overrides.topics ??
    `| T-01 — выбор подхода | foo.ts:10 и узел PAT-0001 | практики кэширования | зависит итоговое решение | selected |`;
  const decision = overrides.decision ?? 'Оператор выбрал T-01: проверить практики кэширования.';
  const results =
    overrides.results ??
    `### T-01 — выбор подхода

- Зачем (что в MR зависит): от выбора зависит безопасность хранения сессий.
- Что нашли: практика X подтверждена исследованием — https://example.com/report (2026).
- Применимость к MR: применить подход X в сервисе сессий без изменения контракта.
- Альтернативы и риски: альтернатива Y проще, но теряет атомарность обновления.
- Открытые вопросы: нужен ли отдельный лимит на размер значения.`;
  return `# Исследование — group/project!1

## Фактура MR

${fact}

## База знаний

${base}

## Темы ресерча

${TOPICS_HEADER}
${TOPICS_SEP}
${topics}

## Решение оператора

${decision}

## Результаты

${results}
`;
}

function setupReportDir(
  taskOverrides: Parameters<typeof taskContent>[0] = {},
  planHeadSha = 'abc1234',
  readme: string | null = VALID_README
): { dir: string; taskPath: string; readmePath: string } {
  const dir = mkdtempSync(join(tmpdir(), 'inbox-validate-'));
  mkdirSync(join(dir, 'tasks'), { recursive: true });
  writeFileSync(join(dir, 'PLAN.md'), planContent(planHeadSha));
  const taskPath = join(dir, 'tasks', 'architecture.task.md');
  writeFileSync(taskPath, taskContent(taskOverrides));
  const readmePath = join(dir, 'README.md');
  if (readme !== null) writeFileSync(readmePath, readme);
  writeFileSync(join(dir, 'research.md'), VALID_RESEARCH);
  return { dir, taskPath, readmePath };
}

// #endregion END_VALIDATE_TEST_HELPERS

describe('inbox-review-plan', () => {
  it('small diff (HEAD~1) → valid plan', () => {
    const r = runPlan(['--path', '.', '--base', 'HEAD~1']);
    assert.strictEqual(r.status, 0);
    const plan = JSON.parse(r.stdout.trim());
    assert.ok(plan.mode === 'inline' || plan.mode === 'fan_out');
    assert.ok(Array.isArray(plan.tracks));
    assert.ok(typeof plan.summary.totalFiles === 'number');
    assert.ok(typeof plan.summary.totalLines === 'number');
  });

  it('--help prints usage', () => {
    const r = runPlan(['--help']);
    assert.strictEqual(r.status, 0);
    assert.ok(r.stdout.includes('inbox-review-plan'));
    assert.ok(r.stdout.includes('--path'));
    assert.ok(r.stdout.includes('--base'));
  });

  it('--schema prints machine-readable gate contract', () => {
    const r = runPlan(['--schema']);
    assert.strictEqual(r.status, 0, r.stderr);
    const schema = JSON.parse(r.stdout.trim());
    assert.ok(schema.statuses.enriched);
    assert.ok(schema.stages.filled.commonRequiredSections.includes('Находки'));
    assert.ok(schema.stages.filled.sectionsByTrack.spec.includes('Аудит спецификаций'));
    assert.ok(schema.allowed.axes.includes('SPEC'));
    assert.ok(Array.isArray(schema.stopWords) && schema.stopWords.length > 0);
  });

  it('missing --path → INVALID_ARGS error', () => {
    const r = runPlan(['--base', 'HEAD~1']);
    assert.notStrictEqual(r.status, 0);
    const err = JSON.parse(r.stderr.trim());
    assert.strictEqual(err.error, 'INVALID_ARGS');
  });

  it('missing --base → INVALID_ARGS error', () => {
    const r = runPlan(['--path', '.']);
    assert.notStrictEqual(r.status, 0);
    const err = JSON.parse(r.stderr.trim());
    assert.strictEqual(err.error, 'INVALID_ARGS');
  });

  it('nonexistent worktree → WORKTREE error', () => {
    const r = runPlan(['--path', '/nonexistent/path/12345', '--base', 'HEAD~1']);
    assert.notStrictEqual(r.status, 0);
    const err = JSON.parse(r.stderr.trim());
    assert.strictEqual(err.error, 'WORKTREE');
  });

  it('tracks have required fields', () => {
    const r = runPlan(['--path', '.', '--base', 'HEAD~5']);
    assert.strictEqual(r.status, 0);
    const plan = JSON.parse(r.stdout.trim());
    for (const track of plan.tracks) {
      assert.ok(typeof track.name === 'string');
      assert.ok(Array.isArray(track.files));
      assert.ok(typeof track.lineCount === 'number');
      assert.ok(typeof track.focus === 'string');
      assert.ok(typeof track.directive === 'string');
    }
  });

  it('summary fields present', () => {
    const r = runPlan(['--path', '.', '--base', 'HEAD~5']);
    assert.strictEqual(r.status, 0);
    const plan = JSON.parse(r.stdout.trim());
    assert.ok(typeof plan.summary.totalFiles === 'number');
    assert.ok(typeof plan.summary.totalLines === 'number');
    assert.ok(typeof plan.summary.meaningfulTracks === 'number');
  });

  it('security file path detected in classification', () => {
    // Create a temp git repo with a security-named file and verify classification
    const tmpDir = join(process.cwd(), '.tmp-review-plan-test-' + Date.now());
    try {
      mkdirSync(tmpDir, { recursive: true });
      execFileSync('git', ['-C', tmpDir, 'init'], { stdio: 'ignore' });
      execFileSync('git', ['-C', tmpDir, 'config', 'user.email', 'test@test.com'], {
        stdio: 'ignore',
      });
      execFileSync('git', ['-C', tmpDir, 'config', 'user.name', 'Test'], {
        stdio: 'ignore',
      });

      writeFileSync(join(tmpDir, 'auth.ts'), 'export const token = "x";\n');
      writeFileSync(join(tmpDir, 'normal.ts'), 'export const x = 1;\n');
      execFileSync('git', ['-C', tmpDir, 'add', '.'], { stdio: 'ignore' });
      execFileSync('git', ['-C', tmpDir, 'commit', '-m', 'base'], { stdio: 'ignore' });

      writeFileSync(join(tmpDir, 'auth.ts'), 'export const token = "y";\n');
      writeFileSync(join(tmpDir, 'normal.ts'), 'export const x = 2;\n');
      execFileSync('git', ['-C', tmpDir, 'add', '.'], { stdio: 'ignore' });
      execFileSync('git', ['-C', tmpDir, 'commit', '-m', 'change'], { stdio: 'ignore' });

      const r = runPlan(['--path', tmpDir, '--base', 'HEAD~1']);
      assert.strictEqual(r.status, 0);
      const plan = JSON.parse(r.stdout.trim());

      const securityTrack = plan.tracks.find((t: { name: string }) => t.name === 'security');
      const logicTrack = plan.tracks.find((t: { name: string }) => t.name === 'architecture');

      assert.ok(securityTrack, 'security track should exist for auth.ts');
      assert.ok(securityTrack.files.includes('auth.ts'), 'auth.ts should be in security track');
      if (logicTrack) {
        assert.ok(!logicTrack.files.includes('auth.ts'), 'auth.ts should NOT be in logic track');
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('inbox-review-plan specification track', () => {
  it('docs track is always first, even in a code-only MR with no documentation change', () => {
    const repo = makeGitRepo('spec-first');
    try {
      writeFileSync(join(repo, 'foo.ts'), 'export const x = 1;\n');
      commitAll(repo, 'base');
      writeFileSync(join(repo, 'foo.ts'), 'export const x = 2;\n');
      commitAll(repo, 'change');

      const r = runPlan(['--path', repo, '--base', 'HEAD~1']);
      assert.strictEqual(r.status, 0);
      const plan = JSON.parse(r.stdout.trim());
      assert.strictEqual(plan.tracks[0].name, 'spec');
      assert.strictEqual(plan.tracks[0].directive, 'specification-interrogation');
      assert.deepStrictEqual(plan.tracks[0].files, []);
      assert.strictEqual(plan.tracks[1].name, 'architecture');
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it('docs barrier + parallel groups A/B/C (tests after logic, deps with security)', () => {
    const repo = makeGitRepo('groups');
    try {
      writeFileSync(join(repo, 'auth.ts'), 'export const a = 1;\n');
      writeFileSync(join(repo, 'foo.ts'), 'export const b = 1;\n');
      writeFileSync(join(repo, 'foo.test.ts'), "import 'node:test';\n");
      writeFileSync(join(repo, 'package.json'), '{}\n');
      writeFileSync(join(repo, 'tsconfig.json'), '{}\n');
      commitAll(repo, 'base');
      writeFileSync(join(repo, 'auth.ts'), 'export const a = 2;\n');
      writeFileSync(join(repo, 'foo.ts'), 'export const b = 2;\n');
      writeFileSync(join(repo, 'foo.test.ts'), "import 'node:test';\nexport const t = 1;\n");
      writeFileSync(join(repo, 'package.json'), '{"name":"x"}\n');
      writeFileSync(join(repo, 'tsconfig.json'), '{"compilerOptions":{}}\n');
      commitAll(repo, 'change');

      const r = runPlan(['--path', repo, '--base', 'HEAD~1']);
      assert.strictEqual(r.status, 0);
      const plan = JSON.parse(r.stdout.trim());
      assert.strictEqual(plan.barrier, 'spec', 'docs is the barrier');
      const groupOf = (track: string) =>
        plan.groups.find((g: { tracks: string[] }) => g.tracks.includes(track))?.id;
      assert.ok(!plan.groups.some((g: { tracks: string[] }) => g.tracks.includes('spec')));
      assert.strictEqual(groupOf('architecture'), 'A');
      assert.strictEqual(groupOf('verification'), 'A');
      assert.strictEqual(groupOf('security'), 'B');
      assert.strictEqual(groupOf('dependencies'), 'B');
      assert.strictEqual(groupOf('configuration'), 'C');
      const a = plan.groups.find((g: { id: string }) => g.id === 'A');
      assert.ok(
        a.tracks.indexOf('architecture') < a.tracks.indexOf('verification'),
        'tests must follow logic inside group A'
      );
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe('inbox-review-plan contract track', () => {
  it('changed JSDoc/comment → mandatory contract track over those files', () => {
    const repo = makeGitRepo('contracts');
    try {
      writeFileSync(join(repo, 'foo.ts'), 'export const x = 1;\n');
      writeFileSync(join(repo, 'bar.ts'), 'export const y = 1;\n');
      commitAll(repo, 'base');
      // foo.ts gains a JSDoc contract; bar.ts changes code only.
      writeFileSync(
        join(repo, 'foo.ts'),
        '/** @purpose The x value | @invariant >= 0 */\nexport const x = 1;\n'
      );
      writeFileSync(join(repo, 'bar.ts'), 'export const y = 2;\n');
      commitAll(repo, 'change');

      const r = runPlan(['--path', repo, '--base', 'HEAD~1']);
      assert.strictEqual(r.status, 0);
      const plan = JSON.parse(r.stdout.trim());
      const contract = plan.tracks.find((t: { name: string }) => t.name === 'contracts');
      assert.ok(contract, 'contract track should exist when a JSDoc changed');
      assert.strictEqual(contract.directive, 'contract-interrogation');
      assert.ok(contract.files.includes('foo.ts'), 'foo.ts (JSDoc changed) in contract track');
      assert.ok(!contract.files.includes('bar.ts'), 'bar.ts (code-only) NOT in contract track');
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it('code-only change → no contract track', () => {
    const repo = makeGitRepo('contract-none');
    try {
      writeFileSync(join(repo, 'foo.ts'), 'export const x = 1;\n');
      commitAll(repo, 'base');
      writeFileSync(join(repo, 'foo.ts'), 'export const x = 2;\n');
      commitAll(repo, 'change');

      const r = runPlan(['--path', repo, '--base', 'HEAD~1']);
      assert.strictEqual(r.status, 0);
      const plan = JSON.parse(r.stdout.trim());
      assert.strictEqual(
        plan.tracks.find((t: { name: string }) => t.name === 'contracts'),
        undefined
      );
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it('--scaffold: contract track gets its own contracts.task.md even in inline mode', () => {
    const repo = makeGitRepo('contract-scaffold');
    const stateDir = mkdtempSync(join(tmpdir(), 'inbox-contract-'));
    try {
      writeFileSync(join(repo, 'foo.ts'), 'export const x = 1;\n');
      commitAll(repo, 'base');
      writeFileSync(join(repo, 'foo.ts'), '// note: x is the seed\nexport const x = 1;\n');
      commitAll(repo, 'change');

      const r = runPlan([
        '--scaffold',
        '--path',
        repo,
        '--base',
        'HEAD~1',
        '--ref',
        'group/project!7',
        '--state-dir',
        stateDir,
      ]);
      assert.strictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      const names = result.tasks.map((t: string) => t.split('/').pop());
      assert.ok(
        names.includes('contracts.task.md'),
        'contracts.task.md materialized as its own track'
      );
      assert.ok(names.includes('review.task.md'), 'inline review blob still present alongside');
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(stateDir, { recursive: true, force: true });
    }
  });
});

describe('inbox-review-plan --scaffold', () => {
  it('fan_out plan (security+logic+tests) → PLAN.md + 3 track task files + README.md + HISTORY.md (flat per-MR dir)', () => {
    const repo = makeGitRepo('fanout');
    const stateDir = mkdtempSync(join(tmpdir(), 'inbox-scaffold-'));
    try {
      writeFileSync(join(repo, 'auth.ts'), 'export const a = 1;\n');
      writeFileSync(join(repo, 'foo.ts'), 'export const b = 1;\n');
      writeFileSync(join(repo, 'foo.test.ts'), "import 'node:test';\n");
      commitAll(repo, 'base');

      writeFileSync(join(repo, 'auth.ts'), 'export const a = 2;\n');
      writeFileSync(join(repo, 'foo.ts'), 'export const b = 2;\n');
      writeFileSync(join(repo, 'foo.test.ts'), "import 'node:test';\nexport const t = 1;\n");
      commitAll(repo, 'change');

      const r = runPlan([
        '--scaffold',
        '--path',
        repo,
        '--base',
        'HEAD~1',
        '--ref',
        'group/project!42',
        '--state-dir',
        stateDir,
      ]);
      assert.strictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.strictEqual(result.scaffolded, true);
      assert.ok(existsSync(result.plan));
      assert.strictEqual(result.tasks.length, 4);
      assert.strictEqual(result.tasks[0].split('/').pop(), 'spec.task.md', 'docs task first');

      const names = result.tasks.map((t: string) => t.split('/').pop());
      assert.deepStrictEqual(
        new Set(names),
        new Set([
          'spec.task.md',
          'security.task.md',
          'architecture.task.md',
          'verification.task.md',
        ])
      );

      const mrDir = dirname(result.plan);
      assert.ok(existsSync(join(mrDir, 'README.md')));
      assert.ok(existsSync(join(mrDir, 'HISTORY.md')));
      // Flat per-MR dir (no headSha subfolder): PLAN sits directly under mrs/<proj-iid>/report
      // (TSK-131: report/ is now a sibling of worktree/ under one shared per-MR parent).
      assert.ok(mrDir.endsWith(join('group__project-42', 'report')));
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  it('inline plan → single tasks/review.task.md with all files, prefilled mechanics', () => {
    const repo = makeGitRepo('inline');
    const stateDir = mkdtempSync(join(tmpdir(), 'inbox-scaffold-'));
    try {
      writeFileSync(join(repo, 'foo.ts'), 'export const b = 1;\n');
      commitAll(repo, 'base');
      writeFileSync(join(repo, 'foo.ts'), 'export const b = 2;\n');
      commitAll(repo, 'change');

      const r = runPlan([
        '--scaffold',
        '--path',
        repo,
        '--base',
        'HEAD~1',
        '--ref',
        'group/project!7',
        '--state-dir',
        stateDir,
      ]);
      assert.strictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.strictEqual(result.tasks.length, 2);
      assert.strictEqual(result.tasks[0].split('/').pop(), 'spec.task.md', 'docs task first');
      const reviewTask = result.tasks.find((t: string) => t.endsWith('review.task.md'));
      assert.ok(reviewTask, 'inline review blob present alongside docs');

      const content = readFileSync(reviewTask!, 'utf8');
      assert.match(content, /status: enriched/);
      assert.match(content, /## Область[\s\S]*foo\.ts[\s\S]*\(\+1\/-1\)/);
      assert.match(content, /\*\*Метаданные ревью:\*\*/);
      assert.match(content, /\*\*Worktree:\*\*/);
      // --scaffold always passes worktreePath (TSK-134): ## Контекст is filled with real
      // buildTrackContext markdown (commits + hunks), the old FILL-placeholder is gone.
      assert.match(content, /## Контекст[\s\S]*?\*\*Коммитов \(1\):\*\*/);
      assert.match(content, /### `foo\.ts`/);
      assert.ok(!/## Контекст[\s\S]*<!-- FILL: orchestrator/.test(content));
      assert.match(content, /## Находки\s*\n\s*<!-- FILL: agent/);
      assert.match(content, /## Вердикт\s*\n\s*<!-- FILL: agent/);
      const enriched = runPlan(['--validate', dirname(result.plan), '--stage', 'enriched']);
      assert.strictEqual(enriched.status, 0, enriched.stdout + enriched.stderr);
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  it('scaffoldReviewReports injects real Context section from real git diff', () => {
    // integration: real fixture repo (≥2 real commits), real git diff/log, real fs read —
    // no mock of git/diff anywhere in this scenario (TSK-134 §5 Task-specific Completion).
    const repo = makeGitRepo('inject');
    const stateDir = mkdtempSync(join(tmpdir(), 'inbox-scaffold-'));
    try {
      writeFileSync(join(repo, 'auth.ts'), 'export const a = 1;\n');
      writeFileSync(join(repo, 'foo.ts'), 'export const b = 1;\n');
      commitAll(repo, 'base');

      writeFileSync(join(repo, 'auth.ts'), 'export const a = 2;\n');
      writeFileSync(join(repo, 'foo.ts'), 'export const b = 2;\n');
      commitAll(repo, 'change 1');
      writeFileSync(join(repo, 'foo.ts'), 'export const b = 3;\n');
      commitAll(repo, 'change 2');

      const r = runPlan([
        '--scaffold',
        '--path',
        repo,
        '--base',
        'HEAD~2',
        '--ref',
        'group/project!77',
        '--state-dir',
        stateDir,
      ]);
      assert.strictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.strictEqual(result.tasks.length, 3); // docs + security (auth.ts) + logic (foo.ts)

      for (const taskPath of result.tasks) {
        const content = readFileSync(taskPath, 'utf8');
        assert.match(content, /## Контекст[\s\S]*?\*\*Коммитов \(2\):\*\*/);
        assert.match(content, /```diff/);
      }

      // security track gets the FULL MR diff (NFC-SV-09), not just auth.ts's own hunk.
      const securityTask = result.tasks.find((t: string) => t.endsWith('security.task.md'))!;
      const securityContent = readFileSync(securityTask, 'utf8');
      assert.match(securityContent, /### `auth\.ts`/);
      assert.match(securityContent, /### `foo\.ts`/);

      const logicTask = result.tasks.find((t: string) => t.endsWith('architecture.task.md'))!;
      const logicContent = readFileSync(logicTask, 'utf8');
      assert.match(logicContent, /### `foo\.ts`/);
      assert.ok(!/### `auth\.ts`/.test(logicContent), 'logic track must not see auth.ts hunks');
      assert.match(
        logicContent,
        /Обязательный ряд «Масштабируемость»/,
        'architecture scaffold must instruct the mandatory second-instance scalability row'
      );
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  it('re-scaffold with task already filled → task file untouched, warning on stderr', () => {
    const repo = makeGitRepo('idempotent');
    const stateDir = mkdtempSync(join(tmpdir(), 'inbox-scaffold-'));
    try {
      writeFileSync(join(repo, 'foo.ts'), 'export const b = 1;\n');
      commitAll(repo, 'base');
      writeFileSync(join(repo, 'foo.ts'), 'export const b = 2;\n');
      commitAll(repo, 'change');

      const args = [
        '--scaffold',
        '--path',
        repo,
        '--base',
        'HEAD~1',
        '--ref',
        'group/project!9',
        '--state-dir',
        stateDir,
      ];
      const first = runPlan(args);
      const firstResult = JSON.parse(first.stdout.trim());
      const taskPath = firstResult.tasks[0];

      const filledContent = readFileSync(taskPath, 'utf8').replace(
        'status: enriched',
        'status: filled'
      );
      writeFileSync(taskPath, filledContent);

      const second = runPlan(args);
      assert.strictEqual(second.status, 0);
      assert.match(second.stderr, /status=filled/);
      assert.ok(second.stderr.includes(taskPath));

      const unchangedContent = readFileSync(taskPath, 'utf8');
      assert.strictEqual(unchangedContent, filledContent);
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  it('scaffold writes research.md and task ## Точки обсуждения template', () => {
    const repo = makeGitRepo('research-template');
    const stateDir = mkdtempSync(join(tmpdir(), 'inbox-scaffold-'));
    try {
      writeFileSync(join(repo, 'foo.ts'), 'export const b = 1;\n');
      commitAll(repo, 'base');
      writeFileSync(join(repo, 'foo.ts'), 'export const b = 2;\n');
      commitAll(repo, 'change');

      const r = runPlan([
        '--scaffold',
        '--path',
        repo,
        '--base',
        'HEAD~1',
        '--ref',
        'group/project!13',
        '--state-dir',
        stateDir,
      ]);
      assert.strictEqual(r.status, 0, r.stderr);
      const result = JSON.parse(r.stdout.trim());
      const mrDir = dirname(result.plan);
      const research = readFileSync(join(mrDir, 'research.md'), 'utf8');
      assert.match(research, /## Фактура MR/);
      assert.match(research, /## Темы ресерча/);
      assert.match(research, /## Решение оператора/);
      const task = readFileSync(result.tasks[0], 'utf8');
      assert.match(task, /## Точки обсуждения/);
      assert.match(
        task,
        /\| ID \| Тип \| Подозрение \/ вопрос \| Факты \(путь \+ символ\) \| Что проверить \| Статус \|/
      );
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  it('re-scaffold on a NEW head → filled task refreshed (flat dir reused, fresh visit)', () => {
    const repo = makeGitRepo('newhead');
    const stateDir = mkdtempSync(join(tmpdir(), 'inbox-scaffold-'));
    try {
      writeFileSync(join(repo, 'foo.ts'), 'export const b = 1;\n');
      commitAll(repo, 'base');
      writeFileSync(join(repo, 'foo.ts'), 'export const b = 2;\n');
      commitAll(repo, 'change');

      const args = [
        '--scaffold',
        '--path',
        repo,
        '--base',
        'HEAD~1',
        '--ref',
        'group/project!12',
        '--state-dir',
        stateDir,
      ];
      const first = runPlan(args);
      const taskPath = JSON.parse(first.stdout.trim()).tasks[0];
      writeFileSync(
        taskPath,
        readFileSync(taskPath, 'utf8').replace('status: enriched', 'status: filled')
      );

      // Author pushes a new commit → new head → same flat dir, but a fresh visit.
      writeFileSync(join(repo, 'foo.ts'), 'export const b = 3;\n');
      commitAll(repo, 'new head');

      const second = runPlan(args);
      assert.strictEqual(second.status, 0);
      const refreshed = readFileSync(taskPath, 'utf8');
      assert.match(refreshed, /status: enriched/, 'new head must refresh the filled task');
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  it('gcStaleReports removes report dirs older than TTL, keeps fresh ones', () => {
    const root = mkdtempSync(join(tmpdir(), 'inbox-reports-gc-'));
    try {
      // TSK-131: gcStaleReports targets the `report/` child of each `<root>/<key>/`, not the
      // `<key>/` dir itself — `report/` is a sibling of `worktree/` under one shared MR parent.
      const staleReport = join(root, 'group__proj-1', 'report');
      const freshReport = join(root, 'group__proj-2', 'report');
      mkdirSync(staleReport, { recursive: true });
      mkdirSync(freshReport, { recursive: true });
      const now = Date.parse('2026-01-10T00:00:00Z');
      const old = new Date('2026-01-01T00:00:00Z'); // 9 days → stale (TTL 7d)
      utimesSync(staleReport, old, old);

      const removed = gcStaleReports(root, 7 * 24 * 60 * 60 * 1000, now);
      assert.ok(removed.includes(staleReport));
      assert.ok(!existsSync(staleReport));
      assert.ok(existsSync(freshReport));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('HISTORY.md already exists → not overwritten on re-scaffold', () => {
    const repo = makeGitRepo('history');
    const stateDir = mkdtempSync(join(tmpdir(), 'inbox-scaffold-'));
    try {
      writeFileSync(join(repo, 'foo.ts'), 'export const b = 1;\n');
      commitAll(repo, 'base');
      writeFileSync(join(repo, 'foo.ts'), 'export const b = 2;\n');
      commitAll(repo, 'change');

      const args = [
        '--scaffold',
        '--path',
        repo,
        '--base',
        'HEAD~1',
        '--ref',
        'group/project!11',
        '--state-dir',
        stateDir,
      ];
      const first = runPlan(args);
      const firstResult = JSON.parse(first.stdout.trim());
      const historyPath = join(dirname(firstResult.plan), 'HISTORY.md');
      assert.ok(existsSync(historyPath));

      writeFileSync(historyPath, '# custom history entry\n');
      const second = runPlan(args);
      assert.strictEqual(second.status, 0);
      assert.strictEqual(readFileSync(historyPath, 'utf8'), '# custom history entry\n');
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(stateDir, { recursive: true, force: true });
    }
  });
});

describe('inbox-review-plan --validate', () => {
  it('all task files filled with valid tokens → {ok:true}, exit 0', () => {
    const { dir } = setupReportDir();
    try {
      const r = runValidate(dir);
      assert.strictEqual(r.status, 0);
      assert.deepStrictEqual(JSON.parse(r.stdout.trim()), { ok: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('SPEC axis (spec drift) is a valid candidate axis', () => {
    const { dir } = setupReportDir({
      candidatesRow:
        '| C1 | foo.ts | 10 | код новее документа | SPEC | new-line-comment | minor | point-fix | — | proven | foo.ts:10 | defect-path |',
    });
    try {
      const r = runValidate(dir);
      assert.strictEqual(r.status, 0);
      assert.deepStrictEqual(JSON.parse(r.stdout.trim()), { ok: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('LOG axis (choice observability) is a valid candidate axis', () => {
    const { dir } = setupReportDir({
      candidatesRow:
        '| C1 | foo.ts | 10 | ветка выбора без диагностического следа | LOG | new-line-comment | major | point-fix | — | proven | foo.ts:10 | call-trace |',
    });
    try {
      const r = runValidate(dir);
      assert.strictEqual(r.status, 0);
      assert.deepStrictEqual(JSON.parse(r.stdout.trim()), { ok: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('--require-spec with a missing spec.task.md → {ok:false}, exit != 0', () => {
    const dir = mkdtempSync(join(tmpdir(), 'inbox-spec-gate-'));
    mkdirSync(join(dir, 'tasks'), { recursive: true });
    try {
      writeFileSync(
        join(dir, 'PLAN.md'),
        '---\nref: group/project!1\nheadSha: abc1234\nbase: HEAD~1\nmode: fan_out\nspecificationTrack: required\n---\n'
      );
      writeFileSync(join(dir, 'tasks', 'architecture.task.md'), taskContent());
      const r = runPlan(['--validate', dir, '--stage', 'enriched', '--require-spec']);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.strictEqual(result.ok, false);
      assert.ok(
        result.errors.some((e: { error: string }) => /spec\.task\.md missing/.test(e.error))
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('--stage enriched, task with status scaffolded → {ok:false, errors}, exit != 0', () => {
    const { dir } = setupReportDir({ status: 'scaffolded' });
    try {
      const r = runValidate(dir, 'enriched');
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.strictEqual(result.ok, false);
      assert.ok(result.errors.length > 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('## Контекст empty without n/a → error names the file and section', () => {
    const { dir, taskPath } = setupReportDir({ context: '' });
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.strictEqual(result.ok, false);
      const err = result.errors.find((e: { file: string }) => e.file === taskPath);
      assert.ok(err);
      assert.match(err.error, /Контекст is empty/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Candidates row with unknown Kind token → invalid Kind token error', () => {
    const { dir } = setupReportDir({
      candidatesRow:
        '| C1 | foo.ts | 10 | issue | NAT | typo-fix | minor | point-fix | — | proven | foo.ts:10 | defect-path |',
    });
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.strictEqual(result.ok, false);
      assert.ok(result.errors.some((e: { error: string }) => /invalid Kind token/.test(e.error)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('dash-only placeholder candidate row → no invalid-token error (means "no candidates")', () => {
    const { dir } = setupReportDir({
      candidatesRow: '| — | — | — | — | — | — | — | — | — | — | foo.ts:10 | defect-path |',
    });
    try {
      const r = runValidate(dir);
      const result = JSON.parse(r.stdout.trim());
      assert.ok(
        !(result.errors ?? []).some((e: { error: string }) =>
          /invalid (Kind|Ось) token/.test(e.error)
        ),
        'dash placeholder must not raise token errors'
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Candidates row with unknown Ось token → invalid Ось token error', () => {
    const { dir } = setupReportDir({
      candidatesRow:
        '| C1 | foo.ts | 10 | issue | ZZZ | suggestion | minor | point-fix | — | proven | foo.ts:10 | defect-path |',
    });
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.strictEqual(result.ok, false);
      assert.ok(result.errors.some((e: { error: string }) => /invalid Ось token/.test(e.error)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Candidates row with unknown Разбор token → invalid Разбор token error', () => {
    const { dir } = setupReportDir({
      candidatesRow:
        '| C1 | foo.ts | 10 | issue | NAT | suggestion | minor | maybe | — | proven | foo.ts:10 | defect-path |',
    });
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.strictEqual(result.ok, false);
      assert.ok(result.errors.some((e: { error: string }) => /invalid Разбор token/.test(e.error)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Candidates row with empty Разбор → required error', () => {
    const { dir } = setupReportDir({
      candidatesRow:
        '| C1 | foo.ts | 10 | issue | NAT | suggestion | minor | — | — | proven | foo.ts:10 | defect-path |',
    });
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.strictEqual(result.ok, false);
      assert.ok(result.errors.some((e: { error: string }) => /Разбор is required/.test(e.error)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('arch-suspect without Локус → requires non-empty Локус error', () => {
    const { dir } = setupReportDir({
      candidatesRow:
        '| C1 | foo.ts | 10 | issue | LAYER | suggestion | major | arch-suspect | — | proven | foo.ts:10 | defect-path |',
    });
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.strictEqual(result.ok, false);
      assert.ok(
        result.errors.some((e: { error: string }) =>
          /arch-suspect requires a non-empty Локус/.test(e.error)
        )
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('arch-suspect with Локус → valid', () => {
    const { dir } = setupReportDir({
      candidatesRow:
        '| C1 | foo.ts | 10 | issue | LAYER | suggestion | major | arch-suspect | src/boundary.ts | proven | foo.ts:10 | defect-path |',
    });
    try {
      const r = runValidate(dir);
      const result = JSON.parse(r.stdout.trim());
      assert.ok(
        !(result.errors ?? []).some((e: { error: string }) => /Разбор|Локус/.test(e.error))
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuted candidate → forbidden, move to refuted section', () => {
    const { dir } = setupReportDir({
      candidatesRow:
        '| C1 | foo.ts | 10 | issue | NAT | suggestion | minor | point-fix | — | refuted | foo.ts:10 | defect-path |',
    });
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.ok(
        result.errors.some((e: { error: string }) =>
          /refuted finding must not be a candidate/.test(e.error)
        )
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('blocker with plausible proof → blocker requires proven', () => {
    const { dir } = setupReportDir({
      candidatesRow:
        '| C1 | foo.ts | 10 | issue | NAT | suggestion | blocker | point-fix | — | plausible | foo.ts:10 | defect-path |',
    });
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.ok(
        result.errors.some((e: { error: string }) =>
          /blocker requires Доказательство=proven/.test(e.error)
        )
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('missing proof token → Доказательство required', () => {
    const { dir } = setupReportDir({
      candidatesRow:
        '| C1 | foo.ts | 10 | issue | NAT | suggestion | minor | point-fix | — | — | foo.ts:10 | defect-path |',
    });
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.ok(
        result.errors.some((e: { error: string }) => /Доказательство is required/.test(e.error))
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('unknown proof token → invalid Доказательство token', () => {
    const { dir } = setupReportDir({
      candidatesRow:
        '| C1 | foo.ts | 10 | issue | NAT | suggestion | minor | point-fix | — | maybe | foo.ts:10 | defect-path |',
    });
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.ok(
        result.errors.some((e: { error: string }) => /invalid Доказательство token/.test(e.error))
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('unknown severity token → invalid Важность token', () => {
    const { dir } = setupReportDir({
      candidatesRow:
        '| C1 | foo.ts | 10 | issue | NAT | suggestion | critical | point-fix | — | proven | foo.ts:10 | defect-path |',
    });
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.ok(
        result.errors.some((e: { error: string }) => /invalid Важность token/.test(e.error))
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('candidate without its own proof block → missing block error', () => {
    const { dir } = setupReportDir({
      proofs: '[OTHER] — proven: чужой блок; кандидат C1 не покрыт.',
    });
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.ok(
        result.errors.some((e: { error: string }) =>
          /Доказательства missing a block for C1/.test(e.error)
        )
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('empty Доказательства section → section is empty', () => {
    const { dir } = setupReportDir({ proofs: '<!-- FILL: agent -->' });
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.ok(
        result.errors.some((e: { error: string }) => /## Доказательства is empty/.test(e.error))
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('task headSha differs from PLAN.md headSha → stale report error', () => {
    const { dir } = setupReportDir({ headSha: 'deadbeef' }, 'abc1234');
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.strictEqual(result.ok, false);
      assert.ok(result.errors.some((e: { error: string }) => /stale report/.test(e.error)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('unclosed ```mermaid block → unclosed mermaid block error', () => {
    const { dir } = setupReportDir({ mermaidBlock: '```mermaid\ngraph TD;\nA-->B;' });
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.strictEqual(result.ok, false);
      assert.ok(
        result.errors.some((e: { error: string }) => /unclosed mermaid block/.test(e.error))
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("## Находки with 'n/a — <reason>' → valid, no error", () => {
    const { dir } = setupReportDir({ findings: 'n/a — нет модификаций' });
    try {
      const r = runValidate(dir);
      assert.strictEqual(r.status, 0);
      assert.deepStrictEqual(JSON.parse(r.stdout.trim()), { ok: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('README.md missing at filled stage → synthesis-not-written error', () => {
    const { dir } = setupReportDir({}, 'abc1234', null);
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.strictEqual(result.ok, false);
      assert.ok(result.errors.some((e: { error: string }) => /README\.md missing/.test(e.error)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('README without any mermaid diagram → no diagram error (agent forgot to draw)', () => {
    const readmeNoDiagram = `# Review Report

## Обзор

Текст.

## Архитектура

Просто описание словами, без диаграммы.

## Вердикты

ок
`;
    const { dir } = setupReportDir({}, 'abc1234', readmeNoDiagram);
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.strictEqual(result.ok, false);
      assert.ok(result.errors.some((e: { error: string }) => /no diagram/.test(e.error)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('README ## Архитектура still a FILL marker → empty-section error', () => {
    const readmeFill = `# Review Report

## Архитектура

<!-- FILL: orchestrator — C4/flowchart Mermaid, ≤7 узлов, не проза -->
`;
    const { dir } = setupReportDir({}, 'abc1234', readmeFill);
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.strictEqual(result.ok, false);
      assert.ok(result.errors.some((e: { error: string }) => /Архитектура is empty/.test(e.error)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('README with a valid mermaid diagram → {ok:true}', () => {
    const { dir } = setupReportDir();
    try {
      const r = runValidate(dir);
      assert.strictEqual(r.status, 0);
      assert.deepStrictEqual(JSON.parse(r.stdout.trim()), { ok: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('README missing ## Поведение / ## Сценарии → ladder error', () => {
    const readmeNoLadder = `# Отчёт ревью

## Архитектура

\`\`\`mermaid
flowchart TD
  A --> B
\`\`\`

## Вердикты

ок
`;
    const { dir } = setupReportDir({}, 'abc1234', readmeNoLadder);
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.strictEqual(result.ok, false);
      assert.ok(result.errors.some((e: { error: string }) => /Поведение/.test(e.error)));
      assert.ok(result.errors.some((e: { error: string }) => /Сценарии/.test(e.error)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('--stage enriched does NOT require README diagram (gate is filled-only)', () => {
    const { dir } = setupReportDir({ status: 'enriched' }, 'abc1234', null);
    try {
      const r = runValidate(dir, 'enriched');
      assert.strictEqual(r.status, 0);
      assert.deepStrictEqual(JSON.parse(r.stdout.trim()), { ok: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stop-word in a task section → validation error names it and the replacement', () => {
    const { dir } = setupReportDir({ findings: 'Тут проскочила проза вместо нормального текста.' });
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.strictEqual(result.ok, false);
      assert.ok(
        result.errors.some(
          (e: { error: string }) => /стоп-слово/.test(e.error) && /текст/.test(e.error)
        )
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('inbox --reset clears reports', () => {
  it('inbox --reset removes every <mr>/report/ dir (TSK-131 unified mrs/ layout)', () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'inbox-reset-reports-'));
    try {
      const reportDir = join(stateDir, 'agent-inbox', 'mrs', 'group__proj-1', 'report');
      mkdirSync(reportDir, { recursive: true });
      writeFileSync(join(reportDir, 'marker.txt'), 'x');

      const r = spawnSync(
        'node',
        ['--import', 'tsx', 'cli/cmd/inbox/inbox.cmd.ts', '--reset', '--state-dir', stateDir],
        { encoding: 'utf8', cwd: process.cwd() }
      );

      assert.strictEqual(r.status, 0);
      assert.ok(!existsSync(reportDir));
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });
});

// #region START_CONFORMANCE_GATE_TESTS — ArchitectureConformance checklist enforced by --validate
function conformanceTask(conformance: string): string {
  return `---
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

Контекст.

## Дубли

Дублей не найдено.

## Обоснование объёма

n/a — прироста SLOC нет.

## Соответствие архитектуре

${conformance}

## Архитектурные тезисы

n/a — архитектурных проблем нет.

## Примеры

n/a — примеров нет.

## Точки обсуждения

n/a — точек обсуждения нет.

## Находки

Найдено 0 проблем.

## Доказательства

Проверено.

## Кандидаты

${CANDIDATES_HEADER}
${CANDIDATES_SEPARATOR}

## Вердикт

Одобрено.
`;
}

function setupConformanceDir(conformance: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'inbox-conf-'));
  mkdirSync(join(dir, 'tasks'), { recursive: true });
  writeFileSync(join(dir, 'PLAN.md'), planContent());
  writeFileSync(join(dir, 'tasks', 'architecture.task.md'), conformanceTask(conformance));
  writeFileSync(join(dir, 'README.md'), VALID_README);
  writeFileSync(join(dir, 'research.md'), VALID_RESEARCH);
  return dir;
}

describe('inbox-review-plan --validate architecture conformance gate', () => {
  const HEADER = '| Пункт | Правило (источник) | Что проверил | Вердикт |';
  const SEP = '| --- | --- | --- | --- |';

  it('conformance table missing → {ok:false}', () => {
    const dir = setupConformanceDir('');
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.ok(
        result.errors.some((e: { error: string }) =>
          /Соответствие архитектуре is empty/.test(e.error)
        )
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const SCALABILITY_ROW =
    '| Масштабируемость | AX_SECOND_INSTANCE_TEST | second instance changes one seam only | ok |';

  it('violation row with a source rule → {ok:true}, unknown verdict → {ok:false}', () => {
    const good = setupConformanceDir(
      `${HEADER}\n${SEP}\n| Переиспользование | AGENTS.md#shared | не нашёл аналога, новый хелпер | violation |\n${SCALABILITY_ROW}\n`
    );
    try {
      const r = runValidate(good);
      assert.strictEqual(r.status, 0, r.stdout);
    } finally {
      rmSync(good, { recursive: true, force: true });
    }
    const bad = setupConformanceDir(
      `${HEADER}\n${SEP}\n| Переиспользование | — | смотрел | наверное |\n${SCALABILITY_ROW}\n`
    );
    try {
      const r = runValidate(bad);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.ok(result.errors.some((e: { error: string }) => /invalid Вердикт/.test(e.error)));
    } finally {
      rmSync(bad, { recursive: true, force: true });
    }
  });

  it('conformance table without the mandatory scalability row → {ok:false}', () => {
    const dir = setupConformanceDir(
      `${HEADER}\n${SEP}\n| Переиспользование | AGENTS.md#shared | не нашёл аналога | ok |\n`
    );
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.ok(
        result.errors.some((e: { error: string }) =>
          /missing mandatory row «Масштабируемость»/.test(e.error)
        )
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
// #endregion END_CONFORMANCE_GATE_TESTS

// #region START_REACHABILITY_GATE_TESTS — AX_TEST_REACHABILITY Check 5 enforced by --validate
const REACHABILITY_HEADER =
  '| Тест | Узел графа | Класс входа | Сценарий и подготовка | Наблюдаемый результат | Вердикт |';
const REACHABILITY_SEPARATOR = '| --- | --- | --- | --- | --- | --- |';

const GAP_HEADER = '| Находка | Вердикт | Почему не поймали | Что добавить |';
const GAP_SEPARATOR = '| --- | --- | --- | --- |';

function testsTaskContent(
  reachability: string,
  track = 'verification',
  gap = 'n/a — находок нет',
  removedTests = 'n/a — удалённых/изменённых тестов нет.'
): string {
  return `---
ref: group/project!1
headSha: abc1234
track: ${track}
files:
  - foo.test.ts
status: filled
---

## Область

- \`foo.test.ts\`

## Контекст

Контекст задачи.

## Достижимость тестов

${reachability}

## Почему тесты не поймали

${gap}

## Удалённые и изменённые тесты

${removedTests}

## Примеры

n/a — примеров нет.

## Точки обсуждения

n/a — точек обсуждения нет.

## Находки

Найдено 0 проблем.

## Доказательства

Проверено.

## Кандидаты

${CANDIDATES_HEADER}
${CANDIDATES_SEPARATOR}

## Вердикт

Одобрено.
`;
}

function setupTestsReportDir(
  reachability: string,
  gap = 'n/a — находок нет',
  removedTests = 'n/a — удалённых/изменённых тестов нет.'
): string {
  const dir = mkdtempSync(join(tmpdir(), 'inbox-reach-'));
  mkdirSync(join(dir, 'tasks'), { recursive: true });
  writeFileSync(join(dir, 'PLAN.md'), planContent());
  writeFileSync(
    join(dir, 'tasks', 'verification.task.md'),
    testsTaskContent(reachability, 'verification', gap, removedTests)
  );
  writeFileSync(join(dir, 'README.md'), VALID_README);
  writeFileSync(join(dir, 'research.md'), VALID_RESEARCH);
  return dir;
}

describe('inbox-review-plan --validate reachability gate', () => {
  it('tests track without the reachability table → {ok:false}', () => {
    const dir = setupTestsReportDir('');
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.strictEqual(result.ok, false);
      assert.ok(
        result.errors.some((e: { error: string }) => /Достижимость тестов is empty/.test(e.error))
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reachable test row → {ok:true}', () => {
    const dir = setupTestsReportDir(
      `${REACHABILITY_HEADER}\n${REACHABILITY_SEPARATOR}\n| правка | MENU | user | example-flow: вход через UI → действие → наблюдаемый результат | результат виден в UI | reachable |\n`
    );
    try {
      const r = runValidate(dir);
      assert.strictEqual(r.status, 0, r.stdout);
      assert.deepStrictEqual(JSON.parse(r.stdout.trim()), { ok: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reachability row without scenario/setup → {ok:false}', () => {
    const dir = setupTestsReportDir(
      `${REACHABILITY_HEADER}\n${REACHABILITY_SEPARATOR}\n| правка | MENU | user | — | код в поле | reachable |\n`
    );
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.ok(
        result.errors.some((e: { error: string }) =>
          /«Сценарий и подготовка» is required/.test(e.error)
        )
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('synthetic row marked reachable → {ok:false}', () => {
    const dir = setupTestsReportDir(
      `${REACHABILITY_HEADER}\n${REACHABILITY_SEPARATOR}\n| внутренний вызов | — | synthetic | прямой вызов внутреннего API; пользователь не может повторить | нет наблюдения | reachable |\n`
    );
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.ok(
        result.errors.some((e: { error: string }) =>
          /synthetic class cannot be reachable/.test(e.error)
        )
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('gap table missing → {ok:false}', () => {
    const dir = setupTestsReportDir(
      `${REACHABILITY_HEADER}\n${REACHABILITY_SEPARATOR}\n| правка | MENU | user | example-flow: вход через UI → действие → наблюдаемый результат | результат виден в UI | reachable |\n`,
      ''
    );
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.ok(
        result.errors.some((e: { error: string }) =>
          /Почему тесты не поймали is empty/.test(e.error)
        )
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('gap table with a valid answer → {ok:true}', () => {
    const dir = setupTestsReportDir(
      `${REACHABILITY_HEADER}\n${REACHABILITY_SEPARATOR}\n| правка | MENU | user | example-flow: вход через UI → действие → наблюдаемый результат | результат виден в UI | reachable |\n`,
      `${GAP_HEADER}\n${GAP_SEPARATOR}\n| F-01 | wrong-assertion | тест проверяет поле, а не сохранённый запрос | проверить тело editMessage |\n`
    );
    try {
      const r = runValidate(dir);
      assert.strictEqual(r.status, 0, r.stdout);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('gap table with an unknown verdict → {ok:false}', () => {
    const dir = setupTestsReportDir(
      `${REACHABILITY_HEADER}\n${REACHABILITY_SEPARATOR}\n| правка | MENU | user | example-flow: вход через UI → действие → наблюдаемый результат | результат виден в UI | reachable |\n`,
      `${GAP_HEADER}\n${GAP_SEPARATOR}\n| F-01 | не знаю | без причины | — |\n`
    );
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.ok(result.errors.some((e: { error: string }) => /invalid Вердикт/.test(e.error)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('removed/changed tests section empty → {ok:false}', () => {
    const dir = setupTestsReportDir(
      `${REACHABILITY_HEADER}\n${REACHABILITY_SEPARATOR}\n| правка | MENU | user | example-flow: вход через UI → действие → наблюдаемый результат | результат виден в UI | reachable |\n`,
      'n/a — находок нет',
      ''
    );
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.ok(
        result.errors.some((e: { error: string }) =>
          /## Удалённые и изменённые тесты is empty/.test(e.error)
        )
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('n/a without a reason → {ok:false}', () => {
    const dir = setupTestsReportDir('n/a');
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.ok(
        result.errors.some((e: { error: string }) => /n\/a' without a reason/.test(e.error))
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
// #endregion END_REACHABILITY_GATE_TESTS

describe('inbox-review-plan --validate-description and code-tied requirements', () => {
  it('valid durable description passes; live-UI state line and missing sections fail', async () => {
    const { validateDescriptionBody } = await import('./inbox-review-plan.cmd.ts');
    const valid = `## Суть

Добавлен кэш сессий.

## Поведение

Сессия переживает рестарт.

## Решения

Выбран Redis вместо памяти.

## Ограничения и риски

Нужен внешний Redis.

## Метрики и инсайды

n/a — данных вне UI нет.

## Открытые вопросы

n/a — вопросов нет.

## API/DX

n/a — публичный API не менялся.
`;
    assert.deepStrictEqual(validateDescriptionBody(valid), []);
    const bad = valid + '\n**Состояние:** открыт · проверки: успешно (pipeline 12345)\n';
    assert.ok(validateDescriptionBody(bad).some((e) => /live-UI/.test(e)));
    for (const liveLine of [
      'пайплайн #123',
      'пайплайн — успешно',
      'апрувы: 2',
      '3 файла изменено',
      '2 коммита',
      '3 теста',
    ]) {
      assert.ok(
        validateDescriptionBody(valid + '\n' + liveLine + '\n').some((e) =>
          /forbidden live-UI/.test(e)
        ),
        liveLine
      );
    }
    const missing = '## Суть\n\nКоротко.\n';
    assert.ok(validateDescriptionBody(missing).some((e) => /missing description section/.test(e)));
  });

  it('candidate without Пример/Схема fails; task without Примеры fails', () => {
    const { dir } = setupReportDir({
      candidatesRow:
        '| C1 | foo.ts | 10 | issue | NAT | suggestion | minor | point-fix | — | proven | — | — |',
    });
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.ok(result.errors.some((e: { error: string }) => /Пример/.test(e.error)));
      assert.ok(result.errors.some((e: { error: string }) => /Схема/.test(e.error)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const { dir: dir2 } = setupReportDir({ examples: '<!-- FILL: agent -->' });
    try {
      const r2 = runValidate(dir2);
      assert.notStrictEqual(r2.status, 0);
      const result2 = JSON.parse(r2.stdout.trim());
      assert.ok(result2.errors.some((e: { error: string }) => /Примеры/.test(e.error)));
    } finally {
      rmSync(dir2, { recursive: true, force: true });
    }
  });

  it('README API/DX requires real examples + diagram or explicit n/a', () => {
    const readme = VALID_README.replace(
      '## API/DX\n\nn/a — публичный API не менялся.',
      '## API/DX\n\nДобавлен `create(meta, opts)` в `src/api.ts:12`.'
    );
    const { dir } = setupReportDir({}, 'abc1234', readme);
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.ok(result.errors.some((e: { error: string }) => /API\/DX/.test(e.error)));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('inbox-review-plan --validate research and discussion gates', () => {
  const POINTS_HEADER =
    '| ID | Тип | Подозрение / вопрос | Факты (путь + символ) | Что проверить | Статус |';
  const POINTS_SEP = '| --- | --- | --- | --- | --- | --- |';
  const TOPICS_HEADER =
    '| Тема | Из каких фактов / узлов следует | Что ищем | Зачем | Решение оператора |';
  const TOPICS_SEP = '| --- | --- | --- | --- | --- |';

  it('empty task Точки обсуждения → validation error', () => {
    const { dir } = setupReportDir({ discussionPoints: '' });
    try {
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.ok(
        result.errors.some((e: { error: string }) => /## Точки обсуждения is empty/.test(e.error))
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('header-only points table → explicit no-rows error; filled row → valid', () => {
    const empty = setupReportDir({ discussionPoints: `${POINTS_HEADER}\n${POINTS_SEP}` });
    try {
      const r = runValidate(empty.dir);
      const result = JSON.parse(r.stdout.trim());
      assert.ok(
        result.errors.some((e: { error: string }) => /table has no rows/.test(e.error)),
        JSON.stringify(result)
      );
    } finally {
      rmSync(empty.dir, { recursive: true, force: true });
    }
    const good = setupReportDir({
      discussionPoints: `${POINTS_HEADER}\n${POINTS_SEP}\n| H-01 | hypothesis | причина может быть выше | foo.ts:10 foo | проверить владельца | open |`,
    });
    try {
      const r = runValidate(good.dir);
      assert.strictEqual(r.status, 0, r.stdout);
    } finally {
      rmSync(good.dir, { recursive: true, force: true });
    }
  });

  it('invalid point type/status/facts anchor → errors', () => {
    const { dir } = setupReportDir({
      discussionPoints: `${POINTS_HEADER}\n${POINTS_SEP}\n| X-1 | guess | подозрение | без якоря | проверить | maybe |`,
    });
    try {
      const r = runValidate(dir);
      const result = JSON.parse(r.stdout.trim());
      for (const re of [
        /invalid ID/,
        /invalid Тип/,
        /real file\.ext:line anchor/,
        /invalid Статус/,
      ]) {
        assert.ok(
          result.errors.some((e: { error: string }) => re.test(e.error)),
          `${re} in ${JSON.stringify(result.errors)}`
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('point ID prefix must match type; facts require a code symbol beside the anchor', () => {
    const { dir } = setupReportDir({
      discussionPoints: `${POINTS_HEADER}\n${POINTS_SEP}\n| H-01 | question | подозрение | foo.ts:10 | проверить | open |\n| Q-01 | hypothesis | вопрос | foo.ts:10 foo | проверить | open |`,
    });
    try {
      const r = runValidate(dir);
      const result = JSON.parse(r.stdout.trim());
      assert.ok(
        result.errors.some((e: { error: string }) => /H-NN requires Тип=hypothesis/.test(e.error)),
        JSON.stringify(result)
      );
      assert.ok(
        result.errors.some((e: { error: string }) =>
          /Q-NN requires Тип=question\|stop-point/.test(e.error)
        ),
        JSON.stringify(result)
      );
      assert.ok(
        result.errors.some((e: { error: string }) => /anchor and a code symbol/.test(e.error)),
        JSON.stringify(result)
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('plausible candidate requires resolved/converted discussion-point reference', () => {
    const unresolved = setupReportDir({
      discussionPoints: `${POINTS_HEADER}\n${POINTS_SEP}\n| H-01 | hypothesis | причина выше | foo.ts:10 foo | проверить | open |`,
      candidatesRow:
        '| C1 | foo.ts | 10 | проблема | NAT | suggestion | major | point-fix | — | plausible | foo.ts:10 | defect-path |',
    });
    try {
      const r = runValidate(unresolved.dir);
      const result = JSON.parse(r.stdout.trim());
      assert.ok(
        result.errors.some((e: { error: string }) =>
          /resolved or converted ID from ## Точки обсуждения/.test(e.error)
        ),
        JSON.stringify(result)
      );
    } finally {
      rmSync(unresolved.dir, { recursive: true, force: true });
    }
    const resolved = setupReportDir({
      discussionPoints: `${POINTS_HEADER}\n${POINTS_SEP}\n| H-01 | hypothesis | причина выше | foo.ts:10 foo | проверить | resolved |`,
      candidatesRow:
        '| C1 | foo.ts | 10 | [H-01] проблема | NAT | suggestion | major | point-fix | — | plausible | foo.ts:10 | defect-path |',
    });
    try {
      const r = runValidate(resolved.dir);
      assert.strictEqual(r.status, 0, r.stdout);
    } finally {
      rmSync(resolved.dir, { recursive: true, force: true });
    }
  });

  it('README + research.md hard gates: missing sections/artifact and selected topic with n/a results fail', () => {
    const { dir, readmePath } = setupReportDir();
    try {
      const readme = readFileSync(readmePath, 'utf8')
        .replace(/## Фактура MR[\s\S]*?## Обзор/, '## Обзор')
        .replace(/## Точки обсуждения[\s\S]*?## Решения обсуждения/, '## Решения обсуждения')
        .replace(/## Решения обсуждения[\s\S]*?## Исследование/, '## Исследование');
      writeFileSync(readmePath, readme);
      rmSync(join(dir, 'research.md'));
      const r = runValidate(dir);
      const result = JSON.parse(r.stdout.trim());
      for (const re of [
        /## Фактура MR is empty/,
        /## Точки обсуждения is empty/,
        /research\.md missing/,
      ]) {
        assert.ok(
          result.errors.some((e: { error: string }) => re.test(e.error)),
          `${re} in ${JSON.stringify(result.errors)}`
        );
      }

      writeFileSync(join(dir, 'README.md'), VALID_README);
      writeFileSync(
        join(dir, 'research.md'),
        `# Исследование\n\n## Фактура MR\n\nЗадача: проверить кэш сессий; факты foo.ts:10, узел PAT-0001.\n\n## База знаний\n\nИспользован PAT-0001; детали: gennady research show PAT-0001 --json.\n\n## Темы ресерча\n\n${TOPICS_HEADER}\n${TOPICS_SEP}\n| T-01 — выбор подхода | foo.ts:10 и узел PAT-0001 | практики кэширования | зависит итоговое решение | selected |\n\n## Решение оператора\n\nОператор выбрал T-01: проверить практики кэширования.\n\n## Результаты\n\nn/a — ресерч не проводился.\n`
      );
      const r2 = runValidate(dir);
      const result2 = JSON.parse(r2.stdout.trim());
      assert.ok(
        result2.errors.some((e: { error: string }) =>
          /## Результаты cannot be n\/a when at least one topic is selected/.test(e.error)
        ),
        JSON.stringify(result2)
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('README candidates row with plausible/arch-suspect requires resolved/converted H/Q reference', () => {
    const readme = VALID_README.replace(
      '## Кандидаты\n\nнет',
      `## Кандидаты\n\n| ID | Файл | Строка | Проблема | Ось | Вид | Важность | Разбор | Локус | Доказательство |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n| C1 | foo.ts | 10 | проблема | NAT | new-line-comment | major | point-fix | — | plausible |`
    );
    const { dir } = setupReportDir({}, 'abc1234', readme);
    try {
      const r = runValidate(dir);
      const result = JSON.parse(r.stdout.trim());
      assert.ok(
        result.errors.some((e: { error: string }) =>
          /README ## Кандидаты: plausible\/arch-suspect\/undecided row must reference a resolved or converted ID/.test(
            e.error
          )
        ),
        JSON.stringify(result)
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('research.md with grounded topic + selected result → passes', () => {
    const { dir } = setupReportDir();
    try {
      writeFileSync(
        join(dir, 'research.md'),
        `# Исследование\n\n## Фактура MR\n\nЗадача: проверить кэш сессий; факты foo.ts:10, узел PAT-0001.\n\n## База знаний\n\nИспользован PAT-0001; детали: gennady research show PAT-0001 --json.\n\n## Темы ресерча\n\n${TOPICS_HEADER}\n${TOPICS_SEP}\n| T-01 — выбор подхода | foo.ts:10 и узел PAT-0001 | практики кэширования | зависит итоговое решение | selected |\n\n## Решение оператора\n\nОператор выбрал T-01: проверить практики кэширования.\n\n## Результаты\n\n### T-01 — выбор подхода\n\n- Зачем (что в MR зависит): от выбора зависит безопасность хранения сессий.\n- Что нашли: практика X подтверждена исследованием — https://example.com/report (2026).\n- Применимость к MR: применить подход X в сервисе сессий без изменения контракта.\n- Альтернативы и риски: альтернатива Y проще, но теряет атомарность обновления.\n- Открытые вопросы: нужен ли отдельный лимит на размер значения.\n`
      );
      const r = runValidate(dir);
      assert.strictEqual(r.status, 0, r.stdout);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('research.md without ## База знаний → validation error', () => {
    const { dir } = setupReportDir();
    try {
      writeFileSync(
        join(dir, 'research.md'),
        `# Исследование\n\n## Фактура MR\n\nЗадача: проверить кэш сессий; факты foo.ts:10, узел PAT-0001.\n\n## Темы ресерча\n\nn/a — тем для ресерча нет.\n\n## Решение оператора\n\nn/a — ресерч не требовался.\n\n## Результаты\n\nn/a — ресерч не проводился.\n`
      );
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const result = JSON.parse(r.stdout.trim());
      assert.ok(
        result.errors.some((e: { error: string }) => /## База знаний is empty/.test(e.error)),
        JSON.stringify(result)
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('inbox-review-plan research scaffolding and anti-placeholder gate', () => {
  it('--scaffold-research creates ### T-NN sections only for selected topics idempotently', () => {
    const { dir } = setupReportDir();
    try {
      const topics = [
        '| T-01 — выбор подхода | foo.ts:10 и узел PAT-0001 | практики кэширования | зависит итоговое решение | selected |',
        '| T-02 — пропущенная тема | foo.ts:20 и узел PAT-0002 | иные практики | не влияет на решение | skipped |',
        '| T-03 — второй вопрос | foo.ts:30 и узел PAT-0003 | проверка рисков | влияет на границы MR | selected |',
      ].join('\n');
      writeFileSync(
        join(dir, 'research.md'),
        selectedResearch({
          topics,
          results: '<!-- FILL: orchestrator — заполнить результаты -->',
        })
      );
      const r = runPlan(['--scaffold-research', dir]);
      assert.strictEqual(r.status, 0, r.stdout);
      const out = JSON.parse(r.stdout.trim());
      assert.deepStrictEqual(out.selected, ['T-01', 'T-03']);
      assert.deepStrictEqual(out.added, ['T-01', 'T-03']);
      const research = readFileSync(join(dir, 'research.md'), 'utf8');
      assert.match(research, /### T-01 — выбор подхода/);
      assert.match(research, /### T-03 — второй вопрос/);
      assert.ok(!/### T-02/.test(research));
      for (const label of [
        'Зачем (что в MR зависит)',
        'Что нашли',
        'Применимость к MR',
        'Альтернативы и риски',
        'Открытые вопросы',
      ]) {
        assert.ok(research.includes(`- ${label}:`), `missing ${label}`);
      }
      const filledOne = research.replace(
        '- Зачем (что в MR зависит): <!-- FILL: research worker -->',
        '- Зачем (что в MR зависит): ручное объяснение сохраняется'
      );
      writeFileSync(join(dir, 'research.md'), filledOne);
      const r2 = runPlan(['--scaffold-research', dir]);
      assert.strictEqual(r2.status, 0, r2.stdout);
      const out2 = JSON.parse(r2.stdout.trim());
      assert.deepStrictEqual(out2.added, []);
      assert.deepStrictEqual(out2.existing, ['T-01', 'T-03']);
      assert.match(readFileSync(join(dir, 'research.md'), 'utf8'), /ручное объяснение сохраняется/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects TODO/thin result fields, missing fields, missing sources, and missing topic IDs', () => {
    const { dir } = setupReportDir();
    try {
      const topics =
        '| T-01 — выбор подхода | foo.ts:10 и узел PAT-0001 | практики кэширования | зависит итоговое решение | selected |';
      writeFileSync(
        join(dir, 'research.md'),
        selectedResearch({
          fact: 'Задача без фактов и якорей.',
          topics,
          decision: 'Оператор выбрал вариант по умолчанию.',
          results: `### T-01 — выбор подхода

- Зачем (что в MR зависит): TODO
- Что нашли: слишком коротко
- Применимость к MR: коротко
- Альтернативы и риски: —
- Открытые вопросы: ...`,
        })
      );
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const errors = JSON.parse(r.stdout.trim()).errors.map((e: { error: string }) => e.error);
      for (const re of [
        /## Фактура MR: too thin/,
        /## Фактура MR must cite at least one fact anchor/,
        /## Решение оператора must mention selected topic T-01/,
        /## Результаты T-01 «Зачем \(что в MR зависит\)»: placeholder\/todo text is not allowed/,
        /## Результаты T-01 «Что нашли»: too thin/,
        /## Результаты T-01 «Применимость к MR»: too thin/,
        /## Результаты T-01 «Альтернативы и риски»: too thin/,
        /## Результаты T-01 «Открытые вопросы»: too thin/,
      ]) {
        assert.ok(
          errors.some((e: string) => re.test(e)),
          `${re} in ${JSON.stringify(errors)}`
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects selected result without citation, missing ### section, FILL placeholders, and under-justified n/a', () => {
    const { dir } = setupReportDir();
    try {
      writeFileSync(
        join(dir, 'research.md'),
        selectedResearch({
          results: `### T-01 — выбор подхода

- Зачем (что в MR зависит): от выбора зависит безопасность хранения сессий.
- Что нашли: практика подтверждена только нашим предположением без источника.
- Применимость к MR: применить подход X в сервисе сессий без изменения контракта.
- Альтернативы и риски: альтернатива Y проще, но теряет атомарность обновления.
- Открытые вопросы: нужен ли отдельный лимит на размер значения.

### T-02 — лишняя секция

### T-03 — незакрытая

- Что нашли: <!-- FILL: research worker -->`,
        })
      );
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const errors = JSON.parse(r.stdout.trim()).errors.map((e: { error: string }) => e.error);
      assert.ok(
        errors.some((e: string) =>
          /## Результаты T-01 «Что нашли»: citation\/source anchor required/.test(e)
        ),
        JSON.stringify(errors)
      );
      assert.ok(
        errors.some((e: string) => /research\.md still contains FILL placeholders/.test(e)),
        JSON.stringify(errors)
      );
      assert.ok(
        errors.some((e: string) =>
          /## Результаты has section T-02 but that topic is not selected/.test(e)
        ),
        JSON.stringify(errors)
      );
      writeFileSync(
        join(dir, 'research.md'),
        selectedResearch({
          topics:
            '| T-01 — выбор подхода | foo.ts:10 | практики | зависит решение | selected |\n| T-02 — другой вопрос | foo.ts:20 | риски | влияет на дизайн | selected |',
          decision: 'Оператор выбрал T-01 и T-02: проверить оба вопроса.',
        })
      );
      const missing = runValidate(dir);
      assert.notStrictEqual(missing.status, 0);
      const missingErrors = JSON.parse(missing.stdout.trim()).errors.map(
        (e: { error: string }) => e.error
      );
      assert.ok(
        missingErrors.some((e: string) =>
          /## Результаты missing section for selected topic T-02/.test(e)
        ),
        JSON.stringify(missingErrors)
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects n/a operator decision when a topic is selected', () => {
    const { dir } = setupReportDir();
    try {
      writeFileSync(
        join(dir, 'research.md'),
        selectedResearch({ decision: 'n/a — оператор решение не принимал.' })
      );
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const errors = JSON.parse(r.stdout.trim()).errors.map((e: { error: string }) => e.error);
      assert.ok(
        errors.some((e: string) =>
          /## Решение оператора cannot be n\/a when at least one topic is selected/.test(e)
        ),
        JSON.stringify(errors)
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects mixed n/a+table topics, hidden-comment topic mention, and n/a in mandatory result fields', () => {
    const { dir } = setupReportDir();
    try {
      const mixed = selectedResearch({
        results:
          '### T-01 — выбор подхода\n\n' +
          '- Зачем (что в MR зависит): n/a — не влияет на MR\n' +
          '- Что нашли: практика X подтверждена исследованием — https://example.com/report (2026).\n' +
          '- Применимость к MR: n/a — не применяется\n' +
          '- Альтернативы и риски: альтернатива Y проще, но теряет атомарность обновления.\n' +
          '- Открытые вопросы: нужен ли отдельный лимит на размер значения.',
      }).replace(
        /## Темы ресерча[\s\S]*?## Решение оператора/,
        `## Темы ресерча\n\nn/a — тем для ресерча нет.\n\n${TOPICS_HEADER}\n${TOPICS_SEP}\n| T-01 — выбор подхода | foo.ts:10 | практики кэширования | зависит итоговое решение | selected |\n\n## Решение оператора`
      );
      writeFileSync(join(dir, 'research.md'), mixed);
      const r = runValidate(dir);
      assert.notStrictEqual(r.status, 0);
      const errors = JSON.parse(r.stdout.trim()).errors.map((e: { error: string }) => e.error);
      assert.ok(
        errors.some((e: string) =>
          /## Темы ресерча has 'n\/a' without a substantive reason/.test(e)
        ),
        JSON.stringify(errors)
      );

      writeFileSync(
        join(dir, 'research.md'),
        selectedResearch({
          decision: '<!-- T-01 --> Оператор выбрал проверить кэш сессий.',
          results:
            '### T-01 — выбор подхода\n\n' +
            '- Зачем (что в MR зависит): n/a — не влияет на MR\n' +
            '- Что нашли: практика X подтверждена исследованием — https://example.com/report (2026).\n' +
            '- Применимость к MR: n/a — не применяется\n' +
            '- Альтернативы и риски: альтернатива Y проще, но теряет атомарность обновления.\n' +
            '- Открытые вопросы: нужен ли отдельный лимит на размер значения.',
        })
      );
      const r2 = runValidate(dir);
      assert.notStrictEqual(r2.status, 0);
      const errors2 = JSON.parse(r2.stdout.trim()).errors.map((e: { error: string }) => e.error);
      for (const re of [
        /## Решение оператора must mention selected topic T-01/,
        /## Результаты T-01 «Зачем \(что в MR зависит\)»: cannot be n\/a/,
        /## Результаты T-01 «Применимость к MR»: cannot be n\/a/,
      ]) {
        assert.ok(
          errors2.some((e: string) => re.test(e)),
          `${re} in ${JSON.stringify(errors2)}`
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('--validate-topic rejects leftover FILL and duplicate field lines; MAP/Makefile anchors are valid', () => {
    const { dir } = setupReportDir();
    try {
      writeFileSync(
        join(dir, 'research.md'),
        selectedResearch({
          fact: 'Задача: проверить кэш сессий; факты Makefile:10, узел MAP-0001.',
          base: 'Использован MAP-0001; детали: gennady research show MAP-0001 --json.',
          results:
            '### T-01 — выбор подхода\n\n' +
            '<!-- FILL: leftover -->\n' +
            '- Зачем (что в MR зависит): от выбора зависит безопасность хранения сессий.\n' +
            '- Зачем (что в MR зависит): TODO\n' +
            '- Что нашли: практика X подтверждена исследованием — https://example.com/report (2026).\n' +
            '- Применимость к MR: применить подход X в сервисе сессий без изменения контракта.\n' +
            '- Альтернативы и риски: альтернатива Y проще, но теряет атомарность обновления.\n' +
            '- Открытые вопросы: нужен ли отдельный лимит на размер значения.',
        })
      );
      const topic = runPlan(['--validate-topic', dir, '--topic', 'T-01']);
      assert.notStrictEqual(topic.status, 0);
      const topicErrors = JSON.parse(topic.stdout.trim()).errors.map(
        (e: { error: string }) => e.error
      );
      assert.ok(
        topicErrors.some((e: string) => /contains FILL placeholder/.test(e)),
        JSON.stringify(topicErrors)
      );
      assert.ok(
        topicErrors.some((e: string) => /duplicate required field «Зачем/.test(e)),
        JSON.stringify(topicErrors)
      );

      writeFileSync(
        join(dir, 'research.md'),
        selectedResearch({
          fact: 'Задача: проверить кэш сессий; факты Makefile:10, узел MAP-0001.',
          base: 'Использован MAP-0001; детали: gennady research show MAP-0001 --json.',
        })
      );
      const valid = runValidate(dir);
      assert.strictEqual(valid.status, 0, valid.stdout);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects Cyrillic and lowercase placeholder tokens in research result fields', () => {
    const { dir } = setupReportDir();
    try {
      writeFileSync(
        join(dir, 'research.md'),
        selectedResearch({
          results:
            '### T-01 — выбор подхода\n\n' +
            '- Зачем (что в MR зависит): заполнить после уточнения от оператора\n' +
            '- Что нашли: практика X подтверждена исследованием — https://example.com/report (2026).\n' +
            '- Применимость к MR: применить подход X в сервисе сессий без изменения контракта.\n' +
            '- Альтернативы и риски: альтернатива Y проще, но теряет атомарность обновления.\n' +
            '- Открытые вопросы: fill after clarification from the operator answers.\n' +
            '- Открытые вопросы: нужен ли отдельный лимит на размер значения.',
        })
      );
      const r = runPlan(['--validate-topic', dir, '--topic', 'T-01']);
      assert.notStrictEqual(r.status, 0);
      const errors = JSON.parse(r.stdout.trim()).errors.map((e: { error: string }) => e.error);
      assert.ok(
        errors.some((e: string) => /«Зачем \(что в MR зависит\)»: placeholder\/todo text/.test(e)),
        JSON.stringify(errors)
      );
      assert.ok(
        errors.some((e: string) => /duplicate required field «Открытые вопросы»/.test(e)),
        JSON.stringify(errors)
      );
      assert.ok(
        errors.some((e: string) => /«Открытые вопросы»: placeholder\/todo text/.test(e)),
        JSON.stringify(errors)
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('--validate-topic gates one selected topic independently before next card', () => {
    const { dir } = setupReportDir();
    try {
      const topics = [
        '| T-01 — выбор подхода | foo.ts:10 и узел PAT-0001 | практики кэширования | зависит итоговое решение | selected |',
        '| T-03 — второй вопрос | foo.ts:30 и узел PAT-0003 | проверка рисков | влияет на границы MR | selected |',
      ].join('\n');
      writeFileSync(
        join(dir, 'research.md'),
        selectedResearch({
          topics,
          decision: 'Оператор выбрал T-01 и T-03: проверить оба вопроса.',
          results: `### T-01 — выбор подхода

- Зачем (что в MR зависит): от выбора зависит безопасность хранения сессий.
- Что нашли: практика X подтверждена исследованием — https://example.com/report (2026).
- Применимость к MR: применить подход X в сервисе сессий без изменения контракта.
- Альтернативы и риски: альтернатива Y проще, но теряет атомарность обновления.
- Открытые вопросы: нужен ли отдельный лимит на размер значения.

### T-03 — второй вопрос

- Зачем (что в MR зависит): <!-- FILL: research worker -->
- Что нашли: <!-- FILL: research worker -->
- Применимость к MR: <!-- FILL: research worker -->
- Альтернативы и риски: <!-- FILL: research worker -->
- Открытые вопросы: <!-- FILL: research worker -->`,
        })
      );
      const ok = runPlan(['--validate-topic', dir, '--topic', 'T-01']);
      assert.strictEqual(ok.status, 0, ok.stdout);
      const pending = runPlan(['--validate-topic', dir, '--topic', 'T-03']);
      assert.notStrictEqual(pending.status, 0);
      const pendingJson = JSON.parse(pending.stdout.trim());
      assert.ok(
        pendingJson.errors.some((e: { error: string }) => /## Результаты T-03/.test(e.error)),
        pending.stdout
      );
      const notSelected = runPlan(['--validate-topic', dir, '--topic', 'T-09']);
      assert.notStrictEqual(notSelected.status, 0);
      assert.match(notSelected.stdout, /not selected/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('description validator edge cases', () => {
  it('rejects n/a in content-bearing sections and allows it only in metrics/questions/API/DX', async () => {
    const { validateDescriptionBody } = await import('./inbox-review-plan.cmd.ts');
    const body = `## Суть

n/a — нет

## Поведение

n/a — нет

## Решения

n/a — нет

## Ограничения и риски

n/a — нет

## Метрики и инсайды

n/a — нет данных вне UI.

## Открытые вопросы

n/a — вопросов нет.

## API/DX

n/a — API не менялся.
`;
    const errors = validateDescriptionBody(body);
    assert.ok(errors.some((e) => /## Суть cannot be n\/a/.test(e)));
    assert.ok(errors.some((e) => /## Поведение cannot be n\/a/.test(e)));
    assert.ok(!errors.some((e) => /## Метрики и инсайды cannot/.test(e)));
  });

  it('parses nested fences in descriptions.md and validates diagrams in --validate-description', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'inbox-desc-'));
    try {
      const file = join(dir, 'descriptions.md');
      const body = `## Суть

Добавлен API.

## Поведение

Меняется вызов.

## Решения

Новый параметр.

## Ограничения и риски

Обратная совместимость.

## Метрики и инсайды

n/a — данных вне UI нет.

## Открытые вопросы

n/a — вопросов нет.

## API/DX

Было: \`src/api.ts:12\`

\`\`\`ts
create(meta);
\`\`\`

Стало: \`src/api.ts:14\`

\`\`\`ts
create(meta, opts);
\`\`\`

\`\`\`mermaid
flowchart LR
  A --> B
\`\`\`
`;
      writeFileSync(
        file,
        '## MR 1\n\n**Заголовок:** PROJ-1: Добавлен параметр API для вызова create\n**Jira:** PROJ-1\n\n`````markdown\n' +
          body +
          '\n`````\n'
      );
      const good = runPlan(['--validate-description', file]);
      assert.strictEqual(good.status, 0, good.stdout);
      writeFileSync(
        file,
        '## MR 1\n\n**Заголовок:** PROJ-1: Добавлен параметр API для вызова create\n**Jira:** PROJ-1\n\n`````markdown\n' +
          body.replace('A --> B', 'A -->') +
          '\n`````\n'
      );
      const bad = runPlan(['--validate-description', file]);
      assert.notStrictEqual(bad.status, 0);
      assert.ok(
        JSON.parse(bad.stdout.trim()).errors.some((e: { error: string }) =>
          /mermaid/i.test(e.error)
        )
      );
      writeFileSync(
        file,
        '## MR 1\n\n**Заголовок:** PROJ-1: Добавлен параметр API для вызова create\n**Jira:** PROJ-99\n\n`````markdown\n' +
          body +
          '\n`````\n'
      );
      const wrongJira = runPlan(['--validate-description', file]);
      assert.notStrictEqual(wrongJira.status, 0);
      assert.ok(
        JSON.parse(wrongJira.stdout.trim()).errors.some((e: { error: string }) =>
          /linked Jira key/.test(e.error)
        )
      );
      writeFileSync(file, '## MR 1\n\n`````markdown\n' + body + '\n`````\n');
      const missingTitle = runPlan(['--validate-description', file]);
      assert.notStrictEqual(missingTitle.status, 0);
      assert.ok(
        JSON.parse(missingTitle.stdout.trim()).errors.some((e: { error: string }) =>
          /MR title is missing/.test(e.error)
        )
      );
      writeFileSync(
        file,
        '## MR 1\n\n**Заголовок:** PROJ-1: Добавлен параметр API для вызова create\n**Jira:** none\n\n`````markdown\n' +
          body +
          '\n`````\n'
      );
      const malformedJira = runPlan(['--validate-description', file]);
      assert.notStrictEqual(malformedJira.status, 0);
      assert.ok(
        JSON.parse(malformedJira.stdout.trim()).errors.some((e: { error: string }) =>
          /\*\*Jira:\*\* line has no valid Jira key/.test(e.error)
        )
      );
      writeFileSync(
        file,
        `## MR 1\n\n**Заголовок:** PROJ-1: Добавлен параметр API для вызова create\n\n\`\`\`\`\`markdown\n${body}\n\`\`\`\`\`\n\n## MR 2\n\n\`\`\`\`\`markdown\n${body}\n\`\`\`\`\`\n`
      );
      const mixedMissingTitle = runPlan(['--validate-description', file]);
      assert.notStrictEqual(mixedMissingTitle.status, 0);
      assert.ok(
        JSON.parse(mixedMissingTitle.stdout.trim()).errors.some((e: { error: string }) =>
          /MR title is missing/.test(e.error)
        )
      );
      const rawBody = join(dir, 'raw-body.md');
      writeFileSync(rawBody, body);
      const rawMissingTitle = runPlan(['--validate-description', rawBody]);
      assert.notStrictEqual(rawMissingTitle.status, 0);
      assert.ok(
        JSON.parse(rawMissingTitle.stdout.trim()).errors.some((e: { error: string }) =>
          /MR title is missing/.test(e.error)
        )
      );
      writeFileSync(
        rawBody,
        '**Заголовок:** PROJ-1: Добавлен параметр API для вызова create\n**Jira:** PROJ-1\n\n' +
          body
      );
      const rawGood = runPlan(['--validate-description', rawBody]);
      assert.strictEqual(rawGood.status, 0, rawGood.stdout);
      writeFileSync(
        file,
        `## MR 1\n\n**Заголовок:** PROJ-1: Добавлен параметр API для вызова create\n\n\`\`\`\`\`markdown\n${body}\n\`\`\`\`\`\n\n## MR 2\n\nBody without a fence\n`
      );
      const unfencedSection = runPlan(['--validate-description', file]);
      assert.notStrictEqual(unfencedSection.status, 0);
      assert.ok(
        JSON.parse(unfencedSection.stdout.trim()).errors.some((e: { error: string }) =>
          /outside a fenced markdown body/.test(e.error)
        )
      );
      writeFileSync(
        file,
        `## MR 1\n\n**Заголовок:** PROJ-1: Добавлен параметр API для вызова create\n\nStray prose before fence\n\`\`\`\`\`markdown\n${body}\n\`\`\`\`\`\n`
      );
      const strayBefore = runPlan(['--validate-description', file]);
      assert.notStrictEqual(strayBefore.status, 0);
      writeFileSync(
        file,
        `## MR 1\n\n**Заголовок:** PROJ-1: Добавлен параметр API для вызова create\n\n\`\`\`\`\`markdown\n${body}\n\`\`\`\`\`\n\nStray prose after fence\n`
      );
      const strayAfter = runPlan(['--validate-description', file]);
      assert.notStrictEqual(strayAfter.status, 0);
      writeFileSync(
        file,
        '## MR 1\n\n**Заголовок:** PROJ-1: Добавлен параметр API для вызова create\n**Jira:** PROJ-1\n'
      );
      const metadataOnly = runPlan(['--validate-description', file]);
      assert.notStrictEqual(metadataOnly.status, 0);
      const missing = runPlan(['--validate-description', join(dir, 'missing.md')]);
      assert.notStrictEqual(missing.status, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('validates MR title: Jira key, actual what+why, no commit-copy/generic/live data', async () => {
    const { validateDescriptionTitle } = await import('./inbox-review-plan.cmd.ts');
    assert.deepStrictEqual(
      validateDescriptionTitle('PROJ-12: Добавлен кэш сессий для ускорения повторного входа', [
        'PROJ-12',
      ]),
      []
    );
    assert.ok(
      validateDescriptionTitle('PROJ-12: Добавлен кэш сессий для ускорения повторного входа', [
        'PROJ-99',
      ]).some((e) => /linked Jira key/.test(e))
    );
    assert.ok(
      validateDescriptionTitle('PROJ-1: feat(cache): add session cache', ['PROJ-1']).some((e) =>
        /raw commit message/.test(e)
      )
    );
    assert.ok(
      validateDescriptionTitle('WIP: add session cache', []).some((e) => /generic/.test(e))
    );
    assert.ok(
      validateDescriptionTitle('Update session cache flow', []).some((e) => /generic/.test(e))
    );
    assert.ok(
      validateDescriptionTitle('Кэш сессий (Состояние: готов)', []).some((e) => /live-UI/.test(e))
    );
    for (const liveTitle of ['PROJ-1: Кэш пайплайн #123', 'PROJ-1: Кэш пайплайн — успешно']) {
      assert.ok(
        validateDescriptionTitle(liveTitle, ['PROJ-1']).some((e) => /forbidden live-UI/.test(e)),
        liveTitle
      );
    }
    assert.ok(
      validateDescriptionTitle('Add session cache in cache.ts and session.ts', []).some((e) =>
        /lists files/.test(e)
      )
    );
    assert.deepStrictEqual(
      validateDescriptionTitle('Миграция на Node.js 22 с обновлением рантайма', []),
      []
    );
    assert.deepStrictEqual(validateDescriptionTitle('Add cache for Next.js App Router', []), []);
    assert.deepStrictEqual(
      validateDescriptionTitle('Поддержка Node.js и Next.js в сборке', []),
      []
    );
    assert.deepStrictEqual(validateDescriptionTitle('Alpine.js и Ember.js в одном билде', []), []);
    assert.deepStrictEqual(validateDescriptionTitle('Fix crash when session expires', []), []);
    assert.deepStrictEqual(validateDescriptionTitle('Перевод подписи на SHA-256 для API', []), []);
    assert.deepStrictEqual(validateDescriptionTitle('ISO-8601 timestamp parsing added', []), []);
    assert.deepStrictEqual(validateDescriptionTitle('Поддержка ARM-64 в сборке', []), []);
    assert.deepStrictEqual(validateDescriptionTitle('Поддержка TCP-443 для соединений', []), []);
    assert.deepStrictEqual(validateDescriptionTitle('Поддержка X86-64 в сборке', []), []);
    assert.deepStrictEqual(validateDescriptionTitle('CSS-3 анимации добавлены', []), []);
    assert.deepStrictEqual(validateDescriptionTitle('HTML-5 разметка добавлена', []), []);
    assert.deepStrictEqual(validateDescriptionTitle('ES-2024 поддержка', []), []);
    assert.deepStrictEqual(validateDescriptionTitle('RSA-4096 подпись', []), []);
    assert.deepStrictEqual(validateDescriptionTitle('SSH-22 доступ', []), []);
    assert.deepStrictEqual(validateDescriptionTitle('p5.js creative coding support', []), []);
    assert.deepStrictEqual(validateDescriptionTitle('CSS-3: анимации добавлены', []), []);
    assert.deepStrictEqual(validateDescriptionTitle('HTML-5: разметка добавлена', []), []);
    assert.deepStrictEqual(validateDescriptionTitle('ES-2024: поддержка', []), []);
    assert.deepStrictEqual(validateDescriptionTitle('RSA-4096: подпись', []), []);
    assert.deepStrictEqual(validateDescriptionTitle('SSH-22: доступ', []), []);
    assert.deepStrictEqual(
      validateDescriptionTitle('Переход в Node.js 22 с обновлением рантайма', []),
      []
    );
    assert.deepStrictEqual(
      validateDescriptionTitle('Build in Node.js 22 for faster startup', []),
      []
    );
    assert.deepStrictEqual(validateDescriptionTitle('Работа из Node.js 22 без полифилов', []), []);
    assert.ok(
      validateDescriptionTitle('Add cache.js support', []).some((e) => /lists files/.test(e))
    );
    assert.ok(
      validateDescriptionTitle('Add Cache.js support', []).some((e) => /lists files/.test(e))
    );
    assert.ok(
      validateDescriptionTitle('Add cache2.js support', []).some((e) => /lists files/.test(e))
    );
    assert.ok(
      validateDescriptionTitle('Add session cache in cache.js', []).some((e) =>
        /lists files/.test(e)
      )
    );
    assert.ok(
      validateDescriptionTitle('Add schema.sql for users', []).some((e) => /lists files/.test(e))
    );
    assert.ok(
      validateDescriptionTitle('Add schema.tf for infra', []).some((e) => /lists files/.test(e))
    );
    assert.ok(
      validateDescriptionTitle('Add controller.lua support', []).some((e) => /lists files/.test(e))
    );
    assert.ok(
      validateDescriptionTitle('Обновлён component.vue для формы', []).some((e) =>
        /lists files/.test(e)
      )
    );
    assert.ok(
      validateDescriptionTitle('Кэш сессий PROJ-9', []).some((e) => /contains Jira key/.test(e))
    );
    assert.ok(
      validateDescriptionTitle('PROJ-1: Кэш и PROJ-2: сессии', ['PROJ-1']).some((e) =>
        /undeclared Jira key/.test(e)
      )
    );
    assert.ok(
      validateDescriptionTitle('PROJ-9: Добавлен кэш сессий после рестарта', []).some((e) =>
        /no linked Jira task/.test(e)
      )
    );
    assert.ok(
      validateDescriptionTitle('Исправлен кэш сессий после рестарта', ['PROJ-12']).some((e) =>
        /linked Jira key/.test(e)
      )
    );
  });
});
