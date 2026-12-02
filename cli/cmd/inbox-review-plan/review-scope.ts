// @file: Scope signals for review — Jira task refs, new module-level entities, YAGNI consumer counts.
// @consumers: inbox-review-plan (--scaffold, --quality, --yagni)

import { execFileSync } from 'node:child_process';

/**
 * @purpose Scope signals extracted from an MR: Jira references and new code entities.
 * @invariant Deterministic and bounded — regex over title/description + one `git diff`, one `git grep` per entity.
 */

/** @purpose Jira references found in an MR title/description. */
export type JiraRefs = {
  /** @purpose Confident task keys (long project prefix or a Jira browse URL). */
  keys: string[];
  /** @purpose Short-prefix keys that may be spec IDs (FR-042, UC-2) — verify before use. */
  ambiguous: string[];
  /** @purpose Jira browse URLs found verbatim. */
  urls: string[];
};

/** @purpose One newly added module-level entity with its non-test consumer count. */
export type NewEntityUsage = {
  /** @purpose Declared name. */
  symbol: string;
  /** @purpose Repo-relative file. */
  file: string;
  /** @purpose 1-based line in the new file. */
  line: number;
  /** @purpose Distinct non-test files (excluding the definition file) mentioning the symbol. */
  consumers: number;
};

const JIRA_URL = /https?:\/\/[^\s)>\]]*\/browse\/([A-Z][A-Z0-9]+-\d+)/g;
const JIRA_KEY = /\b([A-Z][A-Z0-9]{1,})-\d+\b/g;
const TEST_PATH =
  /(^|\/)(?:__tests__|tests?|_test-support|e2e|__fixtures__|fixtures)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/;

/**
 * @purpose Find Jira task references in MR text so the pipeline can pull the task before reviewing.
 * @param text MR title + description (may be empty).
 * @returns Confident keys, ambiguous short keys and browse URLs; empty when there is no reference.
 */
export function detectJiraRefs(text: string): JiraRefs {
  const urls = new Set<string>();
  const keys = new Set<string>();
  const ambiguous = new Set<string>();
  if (!text) return { keys: [], ambiguous: [], urls: [] };
  for (const m of text.matchAll(JIRA_URL)) {
    urls.add(m[0]);
    keys.add(m[1]);
  }
  for (const m of text.matchAll(JIRA_KEY)) {
    const key = m[0];
    if (keys.has(key)) continue;
    if (m[1].length >= 4) keys.add(key);
    else ambiguous.add(key);
  }
  for (const k of [...ambiguous]) if (keys.has(k)) ambiguous.delete(k);
  return {
    keys: [...keys].sort(),
    ambiguous: [...ambiguous].sort(),
    urls: [...urls].sort(),
  };
}

/**
 * @purpose Check whether a changed file is a test/fixture (consumers there do not justify an entity).
 * @param path Repo-relative path.
 * @returns True for test-like paths.
 */
export function isTestPath(path: string): boolean {
  return TEST_PATH.test(path);
}

const ENTITY_DECL =
  /^(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function|class|const|let|var|interface|type|enum)\s+([A-Za-z_$][\w$]*)/;

/**
 * @purpose List module-level entities added by the MR diff (top-level, not function locals).
 * @param diffText Unified diff `base..HEAD` (`-U0` or default).
 * @returns Deduplicated declarations with file and new line number.
 */
export function parseNewEntities(
  diffText: string
): Array<{ symbol: string; file: string; line: number }> {
  const out: Array<{ symbol: string; file: string; line: number }> = [];
  const seen = new Set<string>();
  let cur = '';
  let newLine = 0;
  for (const line of diffText.split('\n')) {
    const file = /^\+\+\+ b\/(.+)$/.exec(line);
    if (file) {
      cur = file[1];
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      newLine = Number(hunk[1]);
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('+') && !line.startsWith('+++')) {
      if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(cur)) {
        newLine++;
        continue;
      }
      const text = line.slice(1);
      const topLevel = !/^[ \t]/.test(text);
      const m = topLevel ? ENTITY_DECL.exec(text.trim()) : null;
      if (m && m[1].length >= 3 && !seen.has(m[1])) {
        seen.add(m[1]);
        out.push({ symbol: m[1], file: cur, line: newLine });
      }
      newLine++;
    } else if (!line.startsWith('-') && !line.startsWith('\\')) {
      newLine++;
    }
  }
  return out;
}

/**
 * @purpose Count non-test consumers of a symbol: other files + additional same-file call sites.
 * @invariant Test files do not justify an entity; the declaration line is not a consumer,
 *   but further uses in the same file are.
 * @param worktreePath Repository worktree root.
 * @param symbol Declared name.
 * @param defFile File where the symbol is defined (repo-relative).
 * @param [defLine] Declaration line in the new file (used to skip the declaration itself).
 * @returns Distinct consumer files plus same-file call sites; 0 when `git grep` finds nothing.
 */
export function countNonTestConsumers(
  worktreePath: string,
  symbol: string,
  defFile: string,
  defLine?: number
): number {
  try {
    const out = execFileSync('git', ['-C', worktreePath, 'grep', '-n', '-F', '--', symbol], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    const files = new Set<string>();
    let sameFileUses = 0;
    for (const raw of out.split('\n')) {
      const m = /^(.*?):(\d+):/.exec(raw.trim());
      if (!m) continue;
      const file = m[1];
      const line = Number(m[2]);
      if (isTestPath(file)) continue;
      if (file === defFile) {
        if (defLine === undefined || line !== defLine) sameFileUses++;
        continue;
      }
      files.add(file);
    }
    return files.size + sameFileUses;
  } catch {
    return 0;
  }
}

/**
 * @purpose Rank new entities by YAGNI risk so workers look at single-consumer abstractions first.
 * @param entities Entities with consumer counts.
 * @returns Entities sorted ascending by consumers (0 first), capped at 20.
 */
export function rankByYagniRisk(entities: NewEntityUsage[]): NewEntityUsage[] {
  return [...entities].sort((a, b) => a.consumers - b.consumers).slice(0, 20);
}

/**
 * @purpose Render the `## YAGNI` scaffold section for a track: one row per new entity.
 * @invariant Pre-fills `used` for ≥2 consumers; single/zero-consumer rows stay `?` for the worker to justify.
 * @param entities New entities in this track's files, already sorted.
 * @returns Markdown section; empty string when there are no entities.
 */
export function renderYagniSection(entities: NewEntityUsage[]): string {
  if (entities.length === 0) return '';
  const rows = entities.map((e) => {
    const verdict = e.consumers >= 2 ? 'used' : '?';
    return `| \`${e.symbol}\` | \`${e.file}:${e.line}\` | ${e.consumers} |  | ${verdict} |`;
  });
  return `
## YAGNI (новые сущности)

<!-- FILL: agent — каждая новая сущность: >1 потребителя (тесты НЕ считаются) ИЛИ обоснование
     (сокращает код / держит функцию <200 строк / убирает реальное дублирование).
     Вердикт ∈ used | justified | abstract. abstract (1 потребитель без причины) → добавь находку в «Кандидаты». -->

| Сущность | Файл:строка | Потребителей (не тесты) | Обоснование | Вердикт |
| --- | --- | --- | --- | --- |
${rows.join('\n')}
`;
}

/**
 * @purpose Parse YAGNI verdict rows from a task file to enforce the closed loop.
 * @param body Task file text.
 * @returns Per-symbol verdict and whether it is resolved (used/justified, or abstract with a finding).
 */
export function parseYagniVerdicts(body: string): Array<{ symbol: string; verdict: string }> {
  const lines = body.split('\n');
  const start = lines.findIndex((l) => /^##\s*YAGNI/i.test(l.trim()));
  if (start < 0) return [];
  const out: Array<{ symbol: string; verdict: string }> = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (/^##\s/.test(line)) break;
    if (!line.startsWith('|')) continue;
    if (/^\|\s*-/.test(line) || /Сущность\s*\|/.test(line)) continue;
    const cells = line.split('|').map((c) => c.trim());
    const symbol = (cells[1] ?? '').replace(/`/g, '');
    const verdict = (cells[cells.length - 2] ?? '').toLowerCase();
    if (symbol) out.push({ symbol, verdict });
  }
  return out;
}
