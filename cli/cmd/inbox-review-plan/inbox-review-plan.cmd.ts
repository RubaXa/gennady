// @file: review-plan command — deterministic file-to-track classification for one sequential worker
//   (fixed order, mandatory docs/specification track first), plus the document-pipeline
//   scaffold/validate modes (PLAN.md, per-track task files, gates).
// @consumers: agent-inbox skill (inbox-flow.directive.xml)
// @tasks: TSK-102, TSK-103, TSK-113, TSK-122, TSK-134

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveStateDir, mrReportsDir } from '../inbox/_core/logic/state-paths.logic.ts';
import { findStopWords, STOP_WORDS } from '../../../shared/prompt-lint/stop-words.ts';
import { checkSpecMermaid } from '../../../shared/sdd/mermaid-check.ts';
import {
  checkSpecPlantUml,
  extractPlantUmlBlocks,
  hasUnclosedPlantUmlBlock,
} from '../../../shared/sdd/plantuml-check.ts';
import {
  buildTrackContext,
  focusRankingForWorktree,
  suggestTracksForWorktree,
  type FocusItem,
  type InjectedEntity,
} from '../../../services/agent-inbox/modules/inbox-core/context-builder.ts';
import {
  renderDynamicRequirements,
  type InjectedRequirement,
} from '../../../services/agent-inbox/modules/inbox-core/heuristics.ts';
import {
  countNonTestConsumers,
  detectJiraRefs,
  parseNewEntities,
  parseYagniVerdicts,
  rankByYagniRisk,
  renderYagniSection,
  type NewEntityUsage,
} from './review-scope.ts';

// #region START_ARG_PARSING

function getFlagValue(argv: string[], flag: string): string | undefined {
  const prefix = `${flag}=`;
  const direct = argv.find((a) => a.startsWith(prefix));
  if (direct) return direct.slice(prefix.length);
  const idx = argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < argv.length) return argv[idx + 1];
  return undefined;
}

function hasFlag(argv: string[], flag: string): boolean {
  return argv.includes(flag);
}

// #endregion END_ARG_PARSING

// #region START_DIFF_PARSING

type FileChange = {
  path: string;
  plus: number;
  minus: number;
  status: string;
};

type Changeset = {
  files: FileChange[];
  totals: { files: number; plus: number; minus: number };
};

function computeChangeset(worktreePath: string, baseSha: string): Changeset {
  let numstat: string;
  let nameStatus: string;
  try {
    numstat = (
      execFileSync('git', ['-C', worktreePath, 'diff', '--numstat', `${baseSha}..HEAD`], {
        encoding: 'utf8',
        stdio: 'pipe',
      }) as string
    ).trim();
    nameStatus = (
      execFileSync('git', ['-C', worktreePath, 'diff', '--name-status', `${baseSha}..HEAD`], {
        encoding: 'utf8',
        stdio: 'pipe',
      }) as string
    ).trim();
  } catch (e: unknown) {
    const err = e as { stderr?: string; message: string };
    throw new Error(err.stderr || err.message);
  }

  const statusMap = new Map<string, string>();
  for (const line of nameStatus.split('\n')) {
    const [status, ...pathParts] = line.split('\t');
    if (status && pathParts.length > 0) {
      let filePath = pathParts.join('\t');
      if (status.startsWith('R') && pathParts.length >= 2) {
        filePath = pathParts[1]; // renamed → new path
      }
      statusMap.set(filePath, status[0]);
    }
  }

  const files: FileChange[] = [];
  let totalPlus = 0;
  let totalMinus = 0;

  for (const line of numstat.split('\n')) {
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const plus = parts[0] === '-' ? 0 : Number(parts[0]) || 0;
    const minus = parts[1] === '-' ? 0 : Number(parts[1]) || 0;
    const path = parts.slice(2).join('\t');
    totalPlus += plus;
    totalMinus += minus;
    files.push({ path, plus, minus, status: statusMap.get(path) ?? 'M' });
  }

  return { files, totals: { files: files.length, plus: totalPlus, minus: totalMinus } };
}

// #endregion END_DIFF_PARSING

// #region START_CONTRACT_CHANGE_DETECTION — content-level scan the numstat-only changeset can't do:
// which files changed a comment / JSDoc contract / #region banner, so the plan can add the mandatory
// contract track (spec-exists + no-bloat + no-changelog) as a separate vector across all of them.

const CODE_FILE_EXT =
  /\.(ts|tsx|js|jsx|mjs|cjs|svelte|vue|go|py|rb|rs|java|kt|php|c|cc|cpp|h|hpp|cs|swift|scala)$/;

/**
 * @purpose True when a diff hunk line is a comment, JSDoc line, or `#region`/`#endregion` banner.
 * @param content Added/removed line body — the raw diff line with its leading `+`/`-` stripped.
 * @returns Whether the line touches the comment/contract surface.
 */
function isContractCommentLine(content: string): boolean {
  const t = content.trim();
  if (t === '') return false;
  if (t.includes('#region') || t.includes('#endregion')) return true;
  return /^(\/\/|\/\*|\*\/|\*|\/\*\*)/.test(t);
}

/**
 * @purpose Code files whose diff added/removed a comment, JSDoc contract, or `#region` line.
 * @invariant Scans hunk body only (single `+`/`-`), code files only; degrades to `[]` on git error.
 * @param worktreePath Local git worktree.
 * @param baseSha Base SHA the diff is computed against.
 * @returns Sorted, deduped paths — empty when nothing on the contract surface changed.
 */
export function computeContractChangedFiles(worktreePath: string, baseSha: string): string[] {
  let diff: string;
  try {
    diff = execFileSync('git', ['-C', worktreePath, 'diff', '--unified=0', `${baseSha}..HEAD`], {
      encoding: 'utf8',
      stdio: 'pipe',
    }) as string;
  } catch {
    return [];
  }

  const changed = new Set<string>();
  let currentFile: string | null = null;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ b/')) {
      const path = line.slice('+++ b/'.length);
      currentFile = CODE_FILE_EXT.test(path) ? path : null;
      continue;
    }
    if (line.startsWith('+++ ') || line.startsWith('--- ') || line.startsWith('@@')) continue;
    if (!currentFile) continue;
    if ((line.startsWith('+') || line.startsWith('-')) && isContractCommentLine(line.slice(1))) {
      changed.add(currentFile);
    }
  }
  return [...changed].sort();
}

// #endregion END_CONTRACT_CHANGE_DETECTION

// #region START_REVIEW_PLAN_TYPES

type ReviewTrack = {
  name: string;
  files: string[];
  lineCount: number;
  focus: string;
  directive:
    | 'arch-interrogation + code-interrogation'
    | 'code-interrogation'
    | 'security-interrogation'
    | 'contract-interrogation'
    | 'specification-interrogation'
    | 'test-interrogation';
};

type ReviewGroup = {
  id: 'A' | 'B' | 'C';
  tracks: string[];
};

type ReviewPlan = {
  mode: 'inline' | 'fan_out';
  barrier: 'spec';
  tracks: ReviewTrack[];
  groups: ReviewGroup[];
  summary: {
    totalFiles: number;
    totalLines: number;
    meaningfulTracks: number;
  };
};

// #endregion END_REVIEW_PLAN_TYPES

// #region START_TRACK_CLASSIFICATION

const TRACK_RULES: Record<
  string,
  { patterns: RegExp[]; focus: string; directive: ReviewTrack['directive'] }
> = {
  verification: {
    patterns: [/\.(test|spec)\.(ts|tsx|js|jsx)$/, /__tests__\//],
    focus: 'Покрытие основного сценария, достижимость переходов, наблюдаемый результат',
    directive: 'test-interrogation',
  },
  spec: {
    patterns: [/\.(md|mdx|xml)$/, /^docs\//, /^specs\//, /^ai\/(directives|skills)\//],
    focus:
      'Спецификация поведения, граф сценариев и свойства системы — с аудитом согласованности и сжатости',
    directive: 'specification-interrogation',
  },
  configuration: {
    patterns: [/\.(json|yaml|yml|toml)$/, /^\./, /Dockerfile/, /Makefile/],
    focus: 'config — DEP+GLOBAL probes',
    directive: 'code-interrogation',
  },
  interface: {
    patterns: [/\.(svelte|vue|tsx|jsx|css|scss|less)$/],
    focus: 'NAT+IDIOM+LIT probes',
    directive: 'arch-interrogation + code-interrogation',
  },
  assets: {
    patterns: [
      /\.(png|jpg|jpeg|gif|svg|ico|webp|avif)$/,
      /\.(woff2?|ttf|eot|otf)$/,
      /\.(pdf|xlsx?|docx?)$/,
    ],
    focus: 'assets — skip review',
    directive: 'code-interrogation',
  },
  data: {
    patterns: [/\.sql$/, /(?:^|\/)(?:migrations?|schema)\//, /(?:schema|migration)\.(ts|js)$/],
    focus:
      'Схема/миграции: обратная совместимость, rollback, backfill, идемпотентность, безопасность данных',
    directive: 'code-interrogation',
  },
};

const SECURITY_PATTERNS: RegExp[] = [
  /auth/i,
  /token/i,
  /secret/i,
  /password/i,
  /credential/i,
  /crypto/i,
  /permission/i,
  /acl/i,
  /rbac/i,
  /oauth/i,
  /jwt/i,
  /session/i,
  /csrf/i,
  /xss/i,
  /sanitiz/i,
  /escap/i,
  /cipher/i,
  /encrypt/i,
  /decrypt/i,
  /hash/i,
  /salt/i,
  /cert/i,
  /ssl/i,
  /tls/i,
  /key/i,
];

// #region START_DEP_MANIFEST_DETECTION

const DEP_MANIFEST_EXACT_NAMES = new Set([
  'package.json',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  '.npmrc',
  'npm-shrinkwrap.json',
  'go.mod',
  'go.sum',
  'requirements.txt',
  'pyproject.toml',
  'Pipfile',
  'Pipfile.lock',
  'setup.py',
  'setup.cfg',
  'poetry.lock',
  'Cargo.toml',
  'Cargo.lock',
  'Gemfile',
  'Gemfile.lock',
  'composer.json',
  'composer.lock',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'gradle.lockfile',
  'settings.gradle',
  'settings.gradle.kts',
  'mix.exs',
  'mix.lock',
  'stack.yaml',
  'cabal.project',
  'Package.swift',
  'Package.resolved',
  'pubspec.yaml',
  'pubspec.lock',
  'build.zig.zon',
  'deno.json',
  'deno.jsonc',
  'deno.lock',
  'Dockerfile',
  'docker-compose.yml',
  'docker-compose.yaml',
]);

const DEP_MANIFEST_PATTERNS: RegExp[] = [
  /\.cabal$/i,
  /\.csproj$/i,
  /\.fsproj$/i,
  /\.vbproj$/i,
  /\.nimble$/i,
  /\.gemspec$/i,
  /packages\.config$/i,
  /paket\.(dependencies|lock)$/i,
  /Directory\.Packages\.props$/i,
  /conanfile\.(txt|py)$/i,
  /vcpkg\.json$/i,
  /bun\.lockb?$/i,
  /\.nuspec$/i,
  /Podfile$/i,
  /Cartfile$/i,
  /\.podspec$/i,
  /^\.tool-versions$/i,
  /\.python-version$/i,
];

/**
 * @purpose Detect dependency manifest files across languages — Node.js, Go, Python, Rust,
 *   Ruby, PHP, Java, .NET, Elixir, Haskell, Swift, Dart, Zig, Nim, C/C++, Deno, Bun.
 * @param path File path relative to repo root.
 * @returns true when the file is a known dependency manifest or lockfile.
 */
function isDepManifest(path: string): boolean {
  const base = path.split('/').pop() ?? path;
  if (DEP_MANIFEST_EXACT_NAMES.has(base)) return true;
  return DEP_MANIFEST_PATTERNS.some((r) => r.test(base));
}

// #endregion END_DEP_MANIFEST_DETECTION

function isSecurityFile(path: string): boolean {
  return SECURITY_PATTERNS.some((r) => r.test(path));
}

function classifyTrack(path: string): string {
  for (const [track, rules] of Object.entries(TRACK_RULES)) {
    if (rules.patterns.some((r) => r.test(path))) return track;
  }
  return 'architecture';
}

// Vector, not per-language rules: the check binds to whatever coding rules governed each file (its
// SDD phase Rules — typescript-rules for .ts, the Svelte rules for .svelte, …); the orchestrator
// resolves and injects those per file into ## Контекст at enrichment. Focus states WHAT to check.
const CONTRACT_TRACK_FOCUS =
  'CONTRACT — по каждому изменённому контракту/комментарию: (1) есть ли спека; (2) не распух ли по правилам кодирования ЭТОГО файла (contract-budget: пересказ → удалить); (3) не changelog ли (переписать блок, не дописать). Правила берутся из фазы SDD-задачи файла — оркестратор дописывает их в ## Контекст.';

function getTrackFocus(track: string): string {
  if (track === 'dependencies') return 'SUPPLY probe';
  if (track === 'security') return 'SEC+INPUT+AUTHZ+SECRET+SUPPLY+BLAST+INJ probes';
  if (track === 'contracts') return CONTRACT_TRACK_FOCUS;
  if (track === 'architecture' || track === 'review') {
    return 'NAT+IDIOM+LIT+DEP+GLOBAL+BIZ+LOG+TYPO probes; масштабируемость: второй экземпляр (AX_SECOND_INSTANCE_TEST)';
  }
  return TRACK_RULES[track]?.focus ?? 'NAT+IDIOM+LIT+DEP+GLOBAL+BIZ+TYPO probes';
}

function getTrackDirective(track: string): ReviewTrack['directive'] {
  if (track === 'dependencies') return 'security-interrogation';
  if (track === 'security') return 'arch-interrogation + code-interrogation';
  if (track === 'contracts') return 'contract-interrogation';
  return TRACK_RULES[track]?.directive ?? 'arch-interrogation + code-interrogation';
}

function isMeaningfulTrack(name: string): boolean {
  return name !== 'spec' && name !== 'configuration' && name !== 'assets';
}

// #endregion END_TRACK_CLASSIFICATION

// #region START_PLAN_BUILDER

const INLINE_MAX_FILES = 6;
const INLINE_MAX_LINES = 300;

/** @purpose Fixed track order — the sequential worker always walks tracks in this order, docs first. */
const TRACK_ORDER = [
  'spec',
  'configuration',
  'data',
  'dependencies',
  'architecture',
  'interface',
  'verification',
  'contracts',
  'security',
  'assets',
];

/**
 * @purpose Post-docs parallel groups: one worker per group, tracks sequential inside; A/B/C in parallel (max 3).
 * @invariant `docs` is the barrier. `tests` follows `logic` in A; `deps` joins `security` in B.
 */
const GROUP_ORDER: { id: ReviewGroup['id']; names: string[] }[] = [
  { id: 'A', names: ['architecture', 'interface', 'verification'] },
  { id: 'B', names: ['dependencies', 'security'] },
  { id: 'C', names: ['configuration', 'data', 'contracts', 'assets'] },
];

/**
 * @purpose Classify a changeset into inline/fan_out review tracks — deterministic, no LLM.
 * @invariant The specification track (`docs`) always exists and comes first, even without changed
 *   documentation — the worker recovers behavior/graph before any other track.
 * @invariant Track order is fixed by `TRACK_ORDER`, not by changeset file order.
 * @invariant `contractFiles` non-empty adds one mandatory `contract` overlay track spanning them
 *   all — separate vector, not a file partition, so it never shifts inline/fan_out mode.
 * @param changeset File-level diff stats to classify.
 * @param [contractFiles] Files whose diff touched a comment/JSDoc/#region (`computeContractChangedFiles`).
 * @returns Review plan: mode + per-track file/line groupings.
 * @consumer inbox-review-plan.cmd `run`, reviewer.role.ts `node_prepare` (TSK-122)
 */
export function buildReviewPlan(changeset: Changeset, contractFiles: string[] = []): ReviewPlan {
  const tracks = new Map<string, { files: string[]; lineCount: number }>([
    ['spec', { files: [], lineCount: 0 }],
  ]);

  for (const file of changeset.files) {
    let track: string;
    if (isDepManifest(file.path)) {
      track = 'dependencies';
    } else {
      track = classifyTrack(file.path);
      if (isSecurityFile(file.path)) {
        track = 'security';
      }
    }
    const entry = tracks.get(track) ?? { files: [], lineCount: 0 };
    entry.files.push(file.path);
    entry.lineCount += file.plus + file.minus;
    tracks.set(track, entry);
  }

  const meaningfulTracks = [...tracks.entries()].filter(([name]) => isMeaningfulTrack(name));

  const totalLines = changeset.totals.plus + changeset.totals.minus;
  const mode =
    changeset.totals.files <= INLINE_MAX_FILES &&
    totalLines <= INLINE_MAX_LINES &&
    meaningfulTracks.length <= 1
      ? 'inline'
      : 'fan_out';

  const reviewTracks: ReviewTrack[] = [...tracks.entries()]
    .filter(([name, entry]) => entry.files.length > 0 || name === 'spec')
    .map(([name, entry]) => ({
      name,
      files: entry.files,
      lineCount: entry.lineCount,
      focus: getTrackFocus(name),
      directive: getTrackDirective(name),
    }));

  if (contractFiles.length > 0) {
    const fileStats = new Map(changeset.files.map((f) => [f.path, f]));
    reviewTracks.push({
      name: 'contracts',
      files: contractFiles,
      lineCount: contractFiles.reduce((n, f) => {
        const stat = fileStats.get(f);
        return n + (stat ? stat.plus + stat.minus : 0);
      }, 0),
      focus: getTrackFocus('contracts'),
      directive: getTrackDirective('contracts'),
    });
  }

  const orderIndex = (name: string): number => {
    const index = TRACK_ORDER.indexOf(name);
    return index === -1 ? TRACK_ORDER.length : index;
  };
  reviewTracks.sort((a, b) => orderIndex(a.name) - orderIndex(b.name));

  const present = new Set(reviewTracks.map((t) => t.name));
  const groups: ReviewGroup[] = [];
  const grouped = new Set<string>(['spec']);
  for (const spec of GROUP_ORDER) {
    const tracks = spec.names.filter((name) => present.has(name));
    if (tracks.length === 0) continue;
    groups.push({ id: spec.id, tracks });
    for (const name of tracks) grouped.add(name);
  }
  const leftovers = reviewTracks.map((t) => t.name).filter((name) => !grouped.has(name));
  if (leftovers.length > 0) {
    const hygiene = groups.find((g) => g.id === 'C');
    if (hygiene) hygiene.tracks.push(...leftovers);
    else groups.push({ id: 'C', tracks: leftovers });
  }

  return {
    mode,
    barrier: 'spec',
    tracks: reviewTracks,
    groups,
    summary: {
      totalFiles: changeset.totals.files,
      totalLines: changeset.totals.plus + changeset.totals.minus,
      meaningfulTracks: meaningfulTracks.length,
    },
  };
}

// #endregion END_PLAN_BUILDER

/**
 * @purpose One schema violation found while validating a report dir; points at the offending file.
 */
export type ValidateError = {
  /** @purpose Path of the offending file */
  file: string;
  /** @purpose Human-readable violation description */
  error: string;
};

// #region START_DOCUMENT_PARSING — shared frontmatter/section reader for scaffold (idempotency
// check) and validate (schema gate); the pipeline only ever reads back documents it generated
// itself, so a minimal line-based parser is sufficient — no general YAML support needed.

/** @purpose Flat frontmatter map: scalar values or `key:` list blocks (`- item` lines). */
type Frontmatter = Record<string, string | string[]>;

function parseDocument(content: string): { frontmatter: Frontmatter; body: string } {
  const lines = content.split('\n');
  if (lines[0]?.trim() !== '---') return { frontmatter: {}, body: content };
  const end = lines.indexOf('---', 1);
  if (end === -1) return { frontmatter: {}, body: content };

  const frontmatter: Frontmatter = {};
  let currentListKey: string | null = null;
  for (let i = 1; i < end; i++) {
    const line = lines[i];
    const listItem = /^\s*-\s+(.*)$/.exec(line);
    if (listItem && currentListKey) {
      (frontmatter[currentListKey] as string[]).push(listItem[1].trim());
      continue;
    }
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    const [, key, value] = kv;
    if (value === '') {
      frontmatter[key] = [];
      currentListKey = key;
    } else {
      frontmatter[key] = value.trim();
      currentListKey = null;
    }
  }
  return { frontmatter, body: lines.slice(end + 1).join('\n') };
}

function extractSection(body: string, heading: string): string | null {
  const match = new RegExp(`^## ${heading}\\s*$`, 'm').exec(body);
  if (!match) return null;
  const rest = body.slice(match.index + match[0].length);
  const nextHeadingIdx = rest.search(/^## /m);
  return (nextHeadingIdx === -1 ? rest : rest.slice(0, nextHeadingIdx)).trim();
}

function findUnclosedMermaidBlock(body: string): boolean {
  let inMermaid = false;
  for (const line of body.split('\n')) {
    const trimmed = line.trim();
    if (!inMermaid && trimmed.startsWith('```mermaid')) inMermaid = true;
    else if (inMermaid && trimmed === '```') inMermaid = false;
  }
  return inMermaid;
}

/**
 * @purpose True when the text contains at least one closed ```mermaid fenced block.
 * @invariant Opening ```mermaid must be followed by a closing ``` — an unclosed block does NOT count.
 * @param body Markdown text to scan.
 * @returns true if a complete mermaid block exists.
 */
function hasClosedMermaidBlock(body: string): boolean {
  let inMermaid = false;
  for (const line of body.split('\n')) {
    const trimmed = line.trim();
    if (!inMermaid && trimmed.startsWith('```mermaid')) inMermaid = true;
    else if (inMermaid && trimmed === '```') return true;
  }
  return false;
}

// #endregion END_DOCUMENT_PARSING

// #region START_SCAFFOLD_TEMPLATES — mechanical prefill for task/plan/readme/history documents.
// purpose: механика создаёт структуру и словари; смысл (## Context) заполняет оркестратор,
// находки/вердикт — сабагент. Validate (below) enforces the same schema at read time.

const CANDIDATES_COLUMNS = [
  'ID',
  'Файл',
  'Строка',
  'Проблема',
  'Ось',
  'Вид',
  'Важность',
  'Разбор',
  'Локус',
  'Доказательство',
  'Пример',
  'Схема',
];
const CANDIDATES_HEADER = `| ${CANDIDATES_COLUMNS.join(' | ')} |`;
const CANDIDATES_SEPARATOR = `| ${CANDIDATES_COLUMNS.map(() => '---').join(' | ')} |`;

const DISCUSSION_POINTS_COLUMNS = [
  'ID',
  'Тип',
  'Подозрение / вопрос',
  'Факты (путь + символ)',
  'Что проверить',
  'Статус',
];
const DISCUSSION_POINTS_HEADER = `| ${DISCUSSION_POINTS_COLUMNS.join(' | ')} |`;
const DISCUSSION_POINTS_SEPARATOR = `| ${DISCUSSION_POINTS_COLUMNS.map(() => '---').join(' | ')} |`;

const RESEARCH_TOPICS_COLUMNS = [
  'Тема',
  'Из каких фактов / узлов следует',
  'Что ищем',
  'Зачем',
  'Решение оператора',
];
const RESEARCH_TOPICS_HEADER = `| ${RESEARCH_TOPICS_COLUMNS.join(' | ')} |`;
const RESEARCH_TOPICS_SEPARATOR = `| ${RESEARCH_TOPICS_COLUMNS.map(() => '---').join(' | ')} |`;

const RESEARCH_NODE_ID_RE = /\b(?:CON|PAT|PIT|PRA|DEC|CASE|SRC|MAP)-\d+\b/i;
const RESEARCH_FACT_ANCHOR_RE =
  /\b[\w./-]+(?:\.[\w-]+)?:\d+\b|\b(?:CON|PAT|PIT|PRA|DEC|CASE|SRC|MAP)-\d+\b/i;
const RESEARCH_CITATION_RE =
  /https?:\/\/\S+|doi\.org\/\S+|\b(?:CON|PAT|PIT|PRA|DEC|CASE|SRC|MAP)-\d+\b/i;
const RESEARCH_TOPIC_ID_RE = /\bT-\d+\b/i;
const RESEARCH_PLACEHOLDER_RE =
  /(?<![\p{L}\p{N}])(?:TODO|TBD|FIXME|placeholder|lorem ipsum|xxx|заполнить|заглушка|FILL)(?![\p{L}\p{N}])/iu;

function hasResearchPlaceholder(text: string): boolean {
  return RESEARCH_PLACEHOLDER_RE.test(text);
}
const RESEARCH_RESULT_FIELDS: Array<{
  label: string;
  regex: RegExp;
  minChars: number;
  minWords: number;
  allowNa: boolean;
  requiresSource?: boolean;
}> = [
  {
    label: 'Зачем (что в MR зависит)',
    regex: /^\s*[-*]\s*(?:\*\*)?Зачем(?:\s*\([^)]*\))?(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.*)$/i,
    minChars: 20,
    minWords: 3,
    allowNa: false,
  },
  {
    label: 'Что нашли',
    regex: /^\s*[-*]\s*(?:\*\*)?Что нашли(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.*)$/i,
    minChars: 40,
    minWords: 6,
    allowNa: false,
    requiresSource: true,
  },
  {
    label: 'Применимость к MR',
    regex: /^\s*[-*]\s*(?:\*\*)?Применимость к MR(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.*)$/i,
    minChars: 25,
    minWords: 4,
    allowNa: false,
  },
  {
    label: 'Альтернативы и риски',
    regex: /^\s*[-*]\s*(?:\*\*)?Альтернативы и риски(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.*)$/i,
    minChars: 20,
    minWords: 3,
    allowNa: true,
  },
  {
    label: 'Открытые вопросы',
    regex: /^\s*[-*]\s*(?:\*\*)?Открытые вопросы(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.*)$/i,
    minChars: 12,
    minWords: 2,
    allowNa: true,
  },
];

const README_TEMPLATE = `# Отчёт ревью

<!-- Визуал первым, текст последним: реляционное — диаграммой (Mermaid/PlantUML, тип по
     ai/directives/agent-inbox/visual-vocabulary.directive.xml), текст — подпись/лейбл/однострочный
     вердикт/минимальное воспроизведение. Абзац >2 коротких предложений, пересказывающий схему, —
     дефект. Используй разные типы: flowchart, decision tree, mindmap, C4 L1–L4, sequence, state,
     ER, quadrant, before→after, fishbone, timeline — не только архитектурные схемы. -->

## Обзор

<!-- FILL: orchestrator — размер + карта файлов (дерево); текст — короткие подписи. Карта изменения
     обязательна схемой в «Архитектура» (или здесь); «один flowchart на всё» недостаточно. -->

## Фактура MR

<!-- FILL: orchestrator — компактно: задача/проблема, гарантии, минимальное достаточное решение,
     ключевые узлы графа и риски; детали — в spec.task.md, основания research — в research.md.
     Тривиально → n/a — <причина>. Текст — не длинные абзацы, а короткие пункты/таблица. -->


## Архитектура

<!-- FILL: orchestrator — ОБЯЗАТЕЛЬНА схема Mermaid/PlantUML (не сплошной текст): C4 L1–L4 с
     подписанным уровнем в caption (L2 Container — всегда: контейнеры/сервисы/хранилища цветом по
     вердикту, внешние системы чёрным ящиком; L1 Context и L3 Component — когда важны границы/внутренности;
     L4 Code/classDiagram — когда вопрос в классовой структуре). Карта изменения + C4, ≤7 узлов на схему;
     проза — только одна строка-подпись. -->

## Поведение

<!-- FILL: orchestrator — ОБЯЗАТЕЛЬНА схема ИЛИ ровно «n/a — <причина>»: sequenceDiagram (новый флоу)
     ИЛИ before→after (рефактор). Текст — одна строка-подпись. Схема без n/a обязательна (валидатор). -->

## Сценарии

<!-- FILL: orchestrator — ОБЯЗАТЕЛЬНА схема use-case «зачем» ИЛИ ровно «n/a — <причина>»: продуктовые
     сценарии из описания MR/тикета; не заявлено → «предполагаемый». Схема без n/a обязательна (валидатор). -->

## API/DX

<!-- FILL: orchestrator — при изменении/добавлении публичного API/DX: реальные примеры вызова «было»/«стало»
     с file:line и настоящими символами + диаграмма api-dx-diff (Mermaid/PlantUML). Нет изменений API/DX →
     ровно «n/a — <причина>». Отсутствие примеров/диаграммы — ошибка валидации. -->

## Рост радиуса

<!-- FILL: orchestrator — обоснование роста/радиуса или n/a — <причина>; по возможности схемой
     (before→after / mindmap причин), текст — подпись. -->

## Точки обсуждения

<!-- FILL: orchestrator — отдельный канал гипотез, вопросов и точек остановки (H-01/Q-01), НЕ находки.
     Таблица: ID | Тип | Подозрение / вопрос | Факты (путь + символ) | Что проверить | Статус.
     Тип ∈ hypothesis | question | stop-point; Статус ∈ open | in-discussion | resolved | converted | dropped.
     Нет точек → n/a — <причина>. Если есть выбор/ветвление — добавь decision tree или mindmap;
     таблица компактная, без прозаических пересказов. В Кандидаты/постинг/handoff попадают только
     подтверждённые находки или явно решённые вопросы (Статус resolved|converted). -->

## Решения обсуждения

<!-- FILL: orchestrator — что оператор решил на обязательном этапе «Обсуждение»: какие темы углубить,
     какие H/Q-ID закрыты/преобразованы/отброшены; для чистого MR — короткое подтверждение «к действиям».
     Если решений несколько — decision tree/таблица, не абзац. -->

## Исследование

<!-- FILL: orchestrator — фактура MR и темы из research.md с основанием (факты/узлы) и решением
     оператора, применимость к MR со ссылками на источники; сжатый вывод базы review-research,
     ID использованных/добавленных узлов и команды получения деталей; иначе ровно «n/a — ресерч не проводился».
     Для обзора тем/выводов — mindmap или таблица, текст — подписи. -->

## Вердикты

<!-- FILL: orchestrator — таблица вердиктов + при ветвлении рекомендации (approve/request changes/ask)
     decision tree; при рисках — quadrantChart (impact × вероятность) или компактная матрица 2×2. -->

## Кандидаты

<!-- FILL: orchestrator — таблица ID|Файл|Строка|Проблема|Ось|Вид|Важность|Разбор|Локус|Доказательство|Пример|Схема,
     затем proof-блок, реальный пример кода и triage-блок на каждую находку, затем «Отозвано при проверке».
     Находка без proof-блока, примера или схемы в таблицу не попадает; реляционная находка несёт свою
     схему (defect-path / call-trace / decision tree / state-diff / mindmap) вместо абзаца. Только proven
     или решённые вопросы; plausible/arch-suspect/undecided допускаются со ссылкой на resolved/converted
     H/Q-ID из «Точки обсуждения». -->

## Треды

<!-- FILL: orchestrator — компактная таблица; при эскалации/выборе — decision tree. -->
`;

function renderHistoryTemplate(ref: string): string {
  return `# История — ${ref}

<!-- append-only: оркестратор добавляет запись о каждом визите; механика не перезаписывает файл -->
`;
}

/** @purpose Render the `research.md` scaffold: fact block, grounded topics table, operator decision, results. */
function renderResearchTemplate(ref: string): string {
  return `# Исследование — ${ref}

<!-- Ресерч идёт ПОСЛЕ spec-графа и ДО параллельных треков; его темы и результаты направляют треки. -->

## Фактура MR

<!-- FILL: orchestrator — компактно: задача/проблема, гарантии, минимальное достаточное решение,
     ключевые узлы графа и риски; факты с file:line или ID узлов. -->

## База знаний

<!-- FILL: orchestrator — результат gennady research brief "<фактура/механизмы/риски>" --json:
     использованные узлы (ID), сжатый вывод, пробелы и как получить детали (gennady research show <ID> --json);
     после ресерча — добавленные/обновлённые узлы и команды. Если база недоступна/пуста → n/a — <причина>. -->

## Темы ресерча

<!-- FILL: orchestrator — 1–4 темы, каждая с основанием; если тем нет → n/a — <причина>.
     Решение оператора по каждой теме: selected | not-selected | skipped (skip побеждает). -->

${RESEARCH_TOPICS_HEADER}
${RESEARCH_TOPICS_SEPARATOR}

## Решение оператора

<!-- FILL: orchestrator — какие темы выбраны/пропущены (native Ask), темы на углубление;
     либо n/a — <причина>. -->

## Результаты

<!-- FILL: orchestrator — после записи решений выполни
     inbox-review-plan --scaffold-research <reportsDir>: инструмент создаст по секции ### T-NN
     на каждую selected-тему с обязательными полями (Зачем, Что нашли, Применимость к MR,
     Альтернативы и риски, Открытые вопросы). Research worker заполняет их по одной теме:
     citations/source anchor обязательны, объём не TODO. Нет выбранных тем → n/a — ресерч не проводился. -->
`;
}

/** @purpose Render the `## Jira` scaffold section; empty when the MR names no task. */
function renderJiraSection(refs: { keys: string[]; ambiguous: string[] }): string {
  if (refs.keys.length === 0 && refs.ambiguous.length === 0) return '';
  const strong = refs.keys.map((k) => `\`${k}\``).join(', ');
  const weak = refs.ambiguous.map((k) => `\`${k}\``).join(', ');
  return `
## Jira

<!-- FILL: agent — получи задачу \`jira issue view <KEY> --raw\` (UTF-8 JSON) ДО анализа кода.
     Оцени: (1) закрывает ли решение задачу целиком; (2) не раздут ли радиус (файлы/категории/поведение
     вне задачи); (3) какие требования задачи упущены или искажены. Нет доступа → отметить и не блокировать. -->
${strong ? `- Ключи: ${strong}` : ''}
${weak ? `- Возможные (проверить, не ID спеки): ${weak}` : ''}
`;
}

/** @purpose Read MR title/description and extract Jira refs from context.json (missing file → empty). */
function readJiraRefs(dir: string): { keys: string[]; ambiguous: string[]; urls: string[] } {
  const ctxPath = join(dir, 'context.json');
  if (!existsSync(ctxPath)) return { keys: [], ambiguous: [], urls: [] };
  try {
    const ctx = JSON.parse(readFileSync(ctxPath, 'utf8')) as {
      title?: string;
      description?: string;
    };
    return detectJiraRefs(`${ctx.title ?? ''}\n${ctx.description ?? ''}`);
  } catch {
    return { keys: [], ambiguous: [], urls: [] };
  }
}

/**
 * @purpose Render compact MR metadata block injected at the top of the task context section.
 * @param dir Per-MR report dir.
 * @param ref MR reference.
 * @param headSha Resolved MR head SHA.
 * @param base Diff base SHA.
 * @param worktreePath Local worktree path.
 * @returns Markdown metadata lines (never contains FILL placeholders).
 */
function renderReviewContextMetadata(
  dir: string,
  ref: string,
  headSha: string,
  base: string,
  worktreePath: string
): string {
  let webUrl = '';
  let author = '';
  let myRole = '';
  let lastReviewedHeadSha = '';
  const contextPath = join(dir, 'context.json');
  if (existsSync(contextPath)) {
    try {
      const ctx = JSON.parse(readFileSync(contextPath, 'utf8')) as {
        webUrl?: string;
        author?: string;
        myRole?: string;
        lastReviewedHeadSha?: string | null;
      };
      webUrl = ctx.webUrl ?? '';
      author = ctx.author ?? '';
      myRole = ctx.myRole ?? '';
      lastReviewedHeadSha = ctx.lastReviewedHeadSha ?? '';
    } catch {
      /* context.json is optional metadata */
    }
  }
  const lines = [
    '**Метаданные ревью:**',
    `- **Worktree:** \`${worktreePath}\` · **Base:** \`${base}\` · **Head:** \`${headSha}\``,
    `- **MR:** ${webUrl || ref} (\`${ref}\`)${author ? ` · автор \`${author}\`` : ''}${myRole ? ` · роль \`${myRole}\`` : ''}`,
    `- **Отчёт:** \`${dir}\` · **Контекст:** \`${contextPath}\` · **Дискуссии:** \`${join(dir, 'discussions.json')}\``,
    lastReviewedHeadSha
      ? `- **Прошлое ревью:** \`${lastReviewedHeadSha}\``
      : '- **Прошлое ревью:** нет (первый проход)',
  ];
  return lines.join('\n');
}

function renderTaskTemplate(
  ref: string,
  headSha: string,
  track: string,
  files: string[],
  focus: string,
  fileStats: Map<string, FileChange>,
  contextMarkdown?: string,
  dynamicRequirements?: InjectedRequirement[],
  focusItems?: FocusItem[],
  jiraMarkdown?: string,
  yagniMarkdown?: string,
  initialStatus: 'scaffolded' | 'enriched' = 'scaffolded'
): string {
  const frontmatterLines = [
    '---',
    `ref: ${ref}`,
    `headSha: ${headSha}`,
    `track: ${track}`,
    files.length > 0 ? 'files:' : 'files: []',
    ...files.map((f) => `  - ${f}`),
    `status: ${initialStatus}`,
    '---',
  ];

  const scopeLines = files.map((f) => {
    const stat = fileStats.get(f);
    const delta = stat ? ` (+${stat.plus}/-${stat.minus})` : '';
    return `- \`${f}\`${delta}`;
  });

  const trackInstructions =
    track === 'spec'
      ? 'Выполни этот трек первым по `specification-interrogation.directive.xml`. Контракт проверки и допустимые значения — `inbox-review-plan --schema`; не читай исходники CLI, заполняй секции по шаблону и исправляй по ошибкам `--validate`. При отсутствии изменённых документов найди связанные спецификации и графы по целям MR и затронутым точкам входа. Визуал первичен: «Граф сценариев» и реляционные тезисы — схемой (Mermaid/PlantUML: flowchart, decision tree, mindmap, C4 L1–L4, sequence, state), текст — только подписи/лейблы/однострочные вердикты; абзац >2 коротких предложений, пересказывающий схему, — дефект.'
      : 'Сначала прочитай заполненные `spec.task.md` (в этом каталоге) и `research.md` (в корне отчёта, `<reportsDir>/research.md`) — оба обязательны. Сопоставь свой вывод с его графом и свойствами системы. Контракт проверки и допустимые значения — `inbox-review-plan --schema`; не читай исходники CLI, исправляй по ошибкам `--validate`. Если симптом может быть следствием причины в неизменённом узле — проследи цепочку вызовов/данных/механизма до владельца (path+symbol). Визуал первичен: реляционная находка/тезис/выбор/иерархия/риск — схемой (flowchart, decision tree, mindmap, C4 L1–L4, sequence, state, ER, quadrant, fishbone, before→after), текст — подпись/лейбл/однострочный вердикт, не стена текста.';
  const testInstructions =
    track === 'verification' || track === 'review'
      ? '\nПроверь тесты или отсутствие покрытия по `test-interrogation.directive.xml`.\n'
      : '';
  const specificationSections =
    track === 'spec'
      ? '\n## Спецификация поведения\n\n<!-- FILL: agent -->\n\n## Граф сценариев\n\n<!-- FILL: agent — Mermaid: точка входа → основной успешный путь → наблюдаемый результат; достижимые альтернативы и ошибки; пометь восстановленные переходы -->\n\n## Свойства системы\n\n<!-- FILL: agent — инварианты и ограничения с источниками -->\n\n## Минимальное достаточное решение\n\n<!-- FILL: agent — задача и минимальная модель до MR: проблема, гарантии, что требование из постановки, что допущение; владелец операции, вход, результат, состояния, ошибки, ограничения конкурентности -->\n\n## Архитектурные принципы и переиспользуемое\n\n<!-- FILL: agent — до семи архитектурных правил проекта с путями-источниками (видение, слои, local-first/offline-first), плюс каталоги переиспользуемого: shared-пакеты, shared-слои, примитивы фреймворка, дизайн-система -->\n\n## Аудит спецификаций\n\n<!-- FILL: agent — проверь изменённые/связанные спеки, графы, таблицы требований ЦЕЛИКОМ: stale-side (spec или code), внутренняя согласованность functional/non-functional требований, конфликты, устаревшие/неудалённые условия, достижимость/выполнимость, дубли/пересказ кода/бесконечное дописывание/LLM-слоп. По каждому пункту: вердикт consistent|stale|contradiction|duplicate|obsolete-remnant|unachievable|missing-removal, источник section/line/ID, proof и точная сжатая замена/удаление/указатель. Нет изменённых/связанных спек → n/a — <причина>. Проблемы → SPEC-находки. -->\n'
      : '';
  const duplicationSections =
    track === 'architecture' || track === 'review'
      ? '\n## Дубли\n\n<!-- FILL: agent — прогони `gennady dup-check --path <worktree> --base <base> --json`. Новые дубли в изменённых строках → находка; уже существующие → техдолг (не блокер). Нет дублей → «Дублей не найдено». -->\n\n## Обоснование объёма\n\n<!-- FILL: agent — обязательно при приросте SLOC: назови ID узла графа из spec.task.md (достижим от точки входа, обязателен, не [[synthetic]]) и объясни, почему нельзя рефакторингом без прироста. Прироста нет → «n/a — прироста SLOC нет». Сомнение в необходимости роста → находка. -->\n'
      : '';
  const conformanceSections =
    track === 'architecture' || track === 'review'
      ? '\n## Соответствие архитектуре\n\n<!-- FILL: agent — по ряду на каждый пункт ArchitectureConformance: Принципы проекта, Переиспользование, Внутренний фреймворк, Границы слоёв, Продуктовое видение, Радиус изменений, Владелец и цикл, Контракт и состояние, Компенсация и рост, Масштабируемость (второй экземпляр). Обязательный ряд «Масштабируемость» (AX_SECOND_INSTANCE_TEST): что придётся менять при втором таком же объекте; разброс веток/параллельных списков → violation, один шов/источник правила → ok; единственный объект по постановке → n/a (причина — в «Что проверил»). Вердикт — точный токен ok|violation|n/a, источник правила — путь. -->\n\n' +
        CONFORMANCE_HEADER +
        '\n' +
        CONFORMANCE_SEPARATOR +
        '\n'
      : '';
  const thesisSections =
    track === 'architecture' || track === 'review'
      ? '\n## Архитектурные тезисы\n\n<!-- FILL: agent — по одному тезису на корень: владелец/цикл, контракт результата, модель состояния, область общего механизма, компенсация и рост. Каждый тезис — с двумя схемами (как сейчас / как должно быть; flowchart/state/sequence/decision tree/mindmap по смыслу) и без патча; текст — только подпись/лейбл. Нет архитектурных проблем → «n/a — ...». -->\n'
      : '';
  const reachabilitySections =
    track === 'verification' || track === 'review'
      ? '\n## Достижимость тестов\n\n<!-- FILL: agent — одна строка на каждый новый или изменённый тест: кто может дойти до поведения в продукте и как честный продуктовый сценарий/реалистичное окружение воспроизводят проблему. Класс входа ∈ user/app/backend/timer/system/synthetic; Вердикт ∈ reachable/synthetic. В «Сценарий и подготовка»: реальный продуктовый сценарий/честная вариация + как подготовка и окружение воспроизводят проблему через реальный путь и границу (без внутреннего API/отладочных интерфейсов среды исполнения/тест-хуков/невозможного состояния/эмуляции проблемы). Тест без реального класса входа, с synthetic-подготовкой или эмулирующий проблему → находка (ось TEST, major), ложный зелёный. Тестов нет → «n/a — тестовых файлов в MR нет». -->\n\n' +
        REACHABILITY_HEADER +
        '\n' +
        REACHABILITY_SEPARATOR +
        '\n'
      : '';
  const gapSections =
    track === 'verification' || track === 'review'
      ? '\n## Почему тесты не поймали\n\n<!-- FILL: agent — одна строка на каждую находку из других дорожек: Находка | Вердикт | Почему не поймали | Что добавить. Вердикт ∈ no-test/wrong-assertion/mocked-away/synthetic/untestable-at-this-level. Тест, который покраснеет на этой находке, — одна строка. Находок нет → «n/a — находок нет». -->\n\n' +
        GAP_HEADER +
        '\n' +
        GAP_SEPARATOR +
        '\n'
      : '';

  const removedTestsSections =
    track === 'verification' || track === 'review'
      ? '\n## Удалённые и изменённые тесты\n\n<!-- FILL: agent — КРАСНЫЙ ФЛАГ: удалённый тестовый файл / тест-кейс / изменённые или удалённые ассерты (см. DYN-TEST-*). По каждому: какой функционал/сценарий покрывал (из base + spec.task.md), причина автора, проверка причины, что сделать, и согласование с оператором. Даже при обоснованной причине нужно явное согласование оператора в Actions Ask после обсуждения. Нет удалённых/изменённых тестов → «n/a — удалённых/изменённых тестов нет». -->\n\n' +
        REMOVED_TESTS_HEADER +
        '\n' +
        REMOVED_TESTS_SEPARATOR +
        '\n'
      : '';

  const dynamicRequirementsSection =
    dynamicRequirements && dynamicRequirements.length > 0
      ? `\n## Динамические требования\n\n${renderDynamicRequirements(dynamicRequirements)}\n`
      : '';
  const focusSection =
    focusItems && focusItems.length > 0
      ? `\n## Фокус (по риску)\n\n${focusItems
          .map((f) => `- ${f.score} · \`${f.path}\` — ${f.rules.join(', ') || '—'}`)
          .join('\n')}\n`
      : '';

  return `${frontmatterLines.join('\n')}

> **Первый шаг:** один раз выполни \`ls\` корня worktree (путь — в «## Контекст»). Этот единственный
> запрос откроет доступ ко всей папке, дальше файлы ниже читаются без запроса прав на каждый.

${trackInstructions}
${testInstructions}

## Область

- **Фокус:** ${focus}
- **Файлы (${files.length}):**
${scopeLines.join('\n')}

## Контекст

${contextMarkdown ?? '<!-- FILL: orchestrator — смысл, сущности, prior threads, цели -->'}
${jiraMarkdown ?? ''}
${specificationSections}
${duplicationSections}
${thesisSections}
${conformanceSections}
${reachabilitySections}
${gapSections}
${removedTestsSections}
${yagniMarkdown ?? ''}
${dynamicRequirementsSection}
${focusSection}

## Примеры

<!-- FILL: agent — реальные примеры вызова из репозитория/диффа (file:line, настоящие символы, не псевдокод):
     как вызывается код, где ломается состояние/контракт, что видит пользователь. При изменении/добавлении
     API/DX — примеры «было»/«стало». Нет примеров → ровно «n/a — <причина>»; иначе обязательны кодовый блок
     и ссылка file:line. -->

## Точки обсуждения

<!-- FILL: agent — отдельный канал гипотез, вопросов и точек остановки (H-01/Q-01), НЕ находки.
     Таблица: ID | Тип | Подозрение / вопрос | Факты (путь + символ) | Что проверить | Статус.
     Тип ∈ hypothesis | question | stop-point; Статус ∈ open | in-discussion | resolved | converted | dropped.
     Сюда идут подозрения, plausible/weak/arch-suspect/undecided и вопросы, пока оператор не решил;
     в «Факты» — реальный path+symbol, включая неизменённые узлы, и что проверить/кто владелец.
     Только подтверждённые находки (proven) или решённые вопросы (Статус resolved|converted) → «Кандидаты»;
     нерешённая точка не постится и не передаётся разработчику. Нет точек → n/a — <причина>. -->

${DISCUSSION_POINTS_HEADER}
${DISCUSSION_POINTS_SEPARATOR}

## Находки

<!-- FILL: agent — только подтверждённые находки или явно решённые вопросы; сомнения — в «Точки обсуждения» -->

## Доказательства

<!-- FILL: agent — один блок на каждую находку (arch-interrogation STEP_4_DEFECT_PROOF): Путь file:line → … → симптом;
     Условия (триггер); Контрпроверка (что искали и почему не спасает); Вердикт proven|plausible|refuted;
     Схема ОБЯЗАТЕЛЬНА для реляционной/алгоритмической/архитектурной находки: defect-path (зелёный OK /
     жёлтый suspect / красный break), call-trace, state-diff, api-dx-diff, decision tree (выбор/ветвление)
     или mindmap (варианты/причины); текст — подпись/однострочный вердикт, не пересказ схемы.
     refuted сюда не попадает как кандидат: он уходит в «Отозвано при проверке». Без блока находка не
     становится кандидатом. -->

## Кандидаты

<!-- FILL: agent — одна строка на замечание. Нет замечаний → оставь только шапку, placeholder-строку из «—» НЕ добавляй.
     «Ось» = тип находки: архитектурная A–G или код-проба (NAT/IDIOM/LIT/DEP/GLOBAL/TEST/SEC/BIZ/LOG/TYPO).
     «Вид» = КАК постим (не тип проблемы!): new-line-comment / reply-to-thread / correction-reply / awaiting-my-reply / suggestion.
     «Важность» = blocker | major | minor | trivial.
     «Разбор» = arch-interrogation STEP_5_ROOT_CAUSE_TRIAGE: point-fix / arch-suspect / undecided (обязателен в каждой строке); «Локус» обязателен для arch-suspect (где предполагается причина выше), иначе «—».
     «Доказательство» = arch-interrogation STEP_4_DEFECT_PROOF: proven | plausible | refuted; refuted в таблице запрещён (только «Отозвано при проверке»); blocker требует proven; plausible/arch-suspect/undecided допускаются только со ссылкой на resolved/converted H/Q-ID из «Точки обсуждения» (plausible — не blocker/claim).
     Обоснование двух гипотез (A — точечно / B — выше) — компактным блоком под таблицей; TYPO/trivial — одной строкой. -->

${CANDIDATES_HEADER}
${CANDIDATES_SEPARATOR}

## Вердикт

<!-- FILL: agent -->
`;
}

function renderPlanTemplate(
  ref: string,
  headSha: string,
  base: string,
  mode: ReviewPlan['mode'],
  createdAt: string,
  rows: { track: string; files: number; lines: number; focus: string; status: string }[],
  groups: ReviewGroup[]
): string {
  const frontmatterLines = [
    '---',
    `ref: ${ref}`,
    `headSha: ${headSha}`,
    `base: ${base}`,
    `mode: ${mode}`,
    'specificationTrack: required',
    `createdAt: ${createdAt}`,
    '---',
  ];
  const tableRows = rows.map(
    (r) => `| ${r.track} | ${r.files} | ${r.lines} | ${r.focus} | ${r.status} |`
  );
  const groupRows = [
    '| barrier | — | `docs` |',
    ...groups.map((g) => `| ${g.id} | параллельно | ${g.tracks.join(' → ')} |`),
  ];

  return `${frontmatterLines.join('\n')}

# План ревью — ${ref}

| Дорожка | Файлов | Строк | Фокус | Статус |
| --- | --- | --- | --- | --- |
${tableRows.join('\n')}

## Группы (barrier \`docs\` → параллельные группы; внутри группы — строго по порядку)

| Группа | Режим | Треки (в этом порядке) |
| --- | --- | --- |
${groupRows.join('\n')}
`;
}

// #endregion END_SCAFFOLD_TEMPLATES

// #region START_SCAFFOLD_BUILDER

/** @purpose Result of `--scaffold`: paths of every document the pipeline created or reused. */
type ScaffoldResult = {
  scaffolded: true;
  dir: string;
  plan: string;
  tasks: string[];
  /** @purpose Structured Context-section entities per track, from the buildTrackContext pass that filled the markdown | @invariant Absent track key means no worktreePath was given */
  injectedEntities: Record<string, InjectedEntity[]>;
  /** @purpose Dynamic review obligations per track (diff-smell heuristics); absent track = none fired */
  dynamicRequirements: Record<string, InjectedRequirement[]>;
  /** @purpose Existing tracks the orchestrator should ensure are present (reuse, never invent new) */
  suggestedTracks: string[];
  /** @purpose Risk-ranked focus areas for the whole MR (top first). */
  focus: FocusItem[];
};

function readTaskStatus(taskPath: string): string | null {
  if (!existsSync(taskPath)) return null;
  const { frontmatter } = parseDocument(readFileSync(taskPath, 'utf8'));
  return typeof frontmatter.status === 'string' ? frontmatter.status : null;
}

/**
 * @purpose Build the `Changeset` a track's Context-section should be scoped to.
 * @invariant `security` and `docs` see the FULL MR changeset; every other track sees only its own files.
 * @param track Track name.
 * @param trackFiles This track's own file list (from the review plan).
 * @param changeset Full MR changeset (all tracks).
 * @param fileStats Full MR file stats, keyed by path.
 * @returns Changeset scoped per the invariant above.
 */
function scopeChangesetForTrack(
  track: string,
  trackFiles: string[],
  changeset: Changeset,
  fileStats: Map<string, FileChange>
): Changeset {
  if (track === 'security' || track === 'spec') return changeset;
  return {
    files: trackFiles.map((f) => {
      const stat = fileStats.get(f);
      return {
        path: f,
        status: stat?.status ?? 'M',
        plus: stat?.plus ?? 0,
        minus: stat?.minus ?? 0,
      };
    }),
    totals: { files: trackFiles.length, plus: 0, minus: 0 },
  };
}

/**
 * @purpose Materialize PLAN.md + per-track task files + README.md/HISTORY.md into `dir`.
 * @invariant Idempotent re-run: a task file past `scaffolded` status is left untouched (stderr
 *   warning); README.md/HISTORY.md are created once, never rewritten; PLAN.md always regenerates.
 * @param dir Per-MR, per-head report directory (`mrReportsDir`).
 * @param ref MR reference `group/project!iid`.
 * @param headSha Resolved MR head SHA.
 * @param base Base SHA the diff was computed against.
 * @param plan Deterministic review plan (mode + tracks).
 * @param changeset File-level diff stats backing the Scope prefill.
 * @param [worktreePath] Local worktree to compute the Context-section from (AI-40/D-119);
 *   absent (e.g. reviewer.role.ts's current call site) degrades to the pre-existing FILL placeholder.
 * @returns PLAN.md path, all task files (created or pre-existing), the report dir, and the
 *   per-track injectedEntities from the buildTrackContext pass that filled the markdown.
 * @sideEffect FS: creates the report dir tree; always writes PLAN.md; writes task/README/HISTORY
 *   only when absent or still `scaffolded`. With `worktreePath`: spawns git subprocesses.
 * @consumer inbox-review-plan.cmd `run`, reviewer.role.ts `node_prepare` (TSK-122, exported
 *   for in-process reuse per SV-12, never spawned)
 */
export async function scaffoldReviewReports(
  dir: string,
  ref: string,
  headSha: string,
  base: string,
  plan: ReviewPlan,
  changeset: Changeset,
  worktreePath?: string
): Promise<ScaffoldResult> {
  const tasksDir = join(dir, 'tasks');
  mkdirSync(tasksDir, { recursive: true });

  const fileStats = new Map(changeset.files.map((f) => [f.path, f]));
  // docs (specification) is mandatory and first; contract stays a separate overlay in both modes.
  const specificationTrack = plan.tracks.find((t) => t.name === 'spec');
  const contractTracks = plan.tracks.filter((t) => t.name === 'contracts');
  const partitionTracks = plan.tracks.filter((t) => t.name !== 'spec' && t.name !== 'contracts');
  const taskSpecs: { track: string; files: string[]; focus: string; taskPath: string }[] =
    plan.mode === 'inline'
      ? [
          {
            track: 'review',
            files: partitionTracks.flatMap((t) => t.files),
            focus: partitionTracks.map((t) => t.focus).join('; '),
            taskPath: join(tasksDir, 'review.task.md'),
          },
        ]
      : partitionTracks.map((t) => ({
          track: t.name,
          files: t.files,
          focus: t.focus,
          taskPath: join(tasksDir, `${t.name}.task.md`),
        }));
  if (specificationTrack) {
    taskSpecs.unshift({
      track: specificationTrack.name,
      files: specificationTrack.files,
      focus: specificationTrack.focus,
      taskPath: join(tasksDir, 'spec.task.md'),
    });
  }
  for (const t of contractTracks) {
    taskSpecs.push({
      track: t.name,
      files: t.files,
      focus: t.focus,
      taskPath: join(tasksDir, `${t.name}.task.md`),
    });
  }

  // New head = fresh visit in the reused flat dir → refresh everything; same head → idempotent skip.
  const planPath = join(dir, 'PLAN.md');
  const priorPlanHead = existsSync(planPath)
    ? (parseDocument(readFileSync(planPath, 'utf8')).frontmatter.headSha as string | undefined)
    : undefined;
  const isNewHead = priorPlanHead !== undefined && priorPlanHead !== headSha;

  const tasks: string[] = [];
  const rows: { track: string; files: number; lines: number; focus: string; status: string }[] = [];
  const injectedEntities: Record<string, InjectedEntity[]> = {};
  const dynamicRequirements: Record<string, InjectedRequirement[]> = {};

  const focus = worktreePath ? await focusRankingForWorktree(base, worktreePath) : [];
  const defaultStatus: 'scaffolded' | 'enriched' = worktreePath ? 'enriched' : 'scaffolded';

  // #region START_SCOPE_SIGNALS — Jira task refs + new entities with non-test consumer counts.
  const jiraRefs = readJiraRefs(dir);
  const jiraMarkdown = renderJiraSection(jiraRefs);
  let entityUsage: NewEntityUsage[] = [];
  if (worktreePath) {
    try {
      const diffText = execFileSync('git', ['-C', worktreePath, 'diff', '-U0', `${base}..HEAD`], {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      });
      entityUsage = parseNewEntities(diffText).map((e) => ({
        ...e,
        consumers: countNonTestConsumers(worktreePath, e.symbol, e.file, e.line),
      }));
    } catch {
      /* no worktree/diff — YAGNI section stays empty */
    }
  }
  // #endregion END_SCOPE_SIGNALS

  // #region START_WRITE_TASK_FILES — skip-with-warning on filled files (same head); fresh on new head
  for (const spec of taskSpecs) {
    const existingStatus = readTaskStatus(spec.taskPath);
    if (!isNewHead && existingStatus && existingStatus !== 'scaffolded') {
      console.error(
        `⚠ ${spec.taskPath}: status=${existingStatus} — пропущен, не перезаписан (re-scaffold идемпотентен)`
      );
    } else {
      let contextMarkdown: string | undefined;
      if (worktreePath) {
        const scopedChangeset = scopeChangesetForTrack(
          spec.track,
          spec.files,
          changeset,
          fileStats
        );
        const context = await buildTrackContext(spec.track, scopedChangeset, base, worktreePath);
        const metadata = renderReviewContextMetadata(dir, ref, headSha, base, worktreePath);
        contextMarkdown = `${metadata}\n\n${context.markdown}`;
        injectedEntities[spec.track] = context.injectedEntities;
        dynamicRequirements[spec.track] = context.dynamicRequirements;
      }
      writeFileSync(
        spec.taskPath,
        renderTaskTemplate(
          ref,
          headSha,
          spec.track,
          spec.files,
          spec.focus,
          fileStats,
          contextMarkdown,
          dynamicRequirements[spec.track],
          focus.filter((f) => spec.files.includes(f.path)),
          spec.track === 'spec' || (spec.track === 'review' && plan.mode === 'inline')
            ? jiraMarkdown
            : '',
          spec.track === 'spec'
            ? ''
            : renderYagniSection(
                rankByYagniRisk(entityUsage.filter((e) => spec.files.includes(e.file)))
              ),
          contextMarkdown ? 'enriched' : 'scaffolded'
        )
      );
    }
    tasks.push(spec.taskPath);
    rows.push({
      track: spec.track,
      files: spec.files.length,
      lines: spec.files.reduce(
        (n, f) => n + (fileStats.get(f)?.plus ?? 0) + (fileStats.get(f)?.minus ?? 0),
        0
      ),
      focus: spec.focus,
      status: existingStatus && existingStatus !== 'scaffolded' ? existingStatus : defaultStatus,
    });
  }
  // #endregion END_WRITE_TASK_FILES

  writeFileSync(
    planPath,
    renderPlanTemplate(ref, headSha, base, plan.mode, new Date().toISOString(), rows, plan.groups)
  );

  const readmePath = join(dir, 'README.md');
  if (isNewHead || !existsSync(readmePath)) writeFileSync(readmePath, README_TEMPLATE);

  const researchPath = join(dir, 'research.md');
  if (isNewHead || !existsSync(researchPath))
    writeFileSync(researchPath, renderResearchTemplate(ref));

  const historyPath = join(dir, 'HISTORY.md');
  if (!existsSync(historyPath)) writeFileSync(historyPath, renderHistoryTemplate(ref));

  const suggestedTracks = worktreePath ? await suggestTracksForWorktree(base, worktreePath) : [];
  return {
    scaffolded: true,
    dir,
    plan: planPath,
    tasks,
    injectedEntities,
    dynamicRequirements,
    suggestedTracks,
    focus,
  };
}

// #endregion END_SCAFFOLD_BUILDER

/**
 * @purpose Collect stable node IDs from the docs scenario graph for the reachability gate.
 * @param docsBody Completed `spec.task.md` body.
 * @returns Node ID set; empty when the graph is absent or unreadable.
 */
function collectGraphNodeIds(docsBody: string): Set<string> {
  const graph = extractSection(docsBody, 'Граф сценариев') ?? '';
  const fence = graph.match(/```mermaid\n([\s\S]*?)```/);
  const source = fence ? fence[1]! : graph;
  const ids = new Set<string>();
  for (const match of source.matchAll(/([A-Za-z][A-Za-z0-9_]*)\s*[\[({]/g)) ids.add(match[1]!);
  for (const match of source.matchAll(/([A-Za-z][A-Za-z0-9_]*)\s*-->/g)) ids.add(match[1]!);
  for (const match of source.matchAll(/-->\s*(?:\|[^|\n]*\|\s*)?([A-Za-z][A-Za-z0-9_]*)/g)) {
    ids.add(match[1]!);
  }
  return ids;
}

/**
 * @purpose Gate the reachability table (test-interrogation AX_TEST_REACHABILITY, Check 5).
 * @param taskPath Task file path for error location.
 * @param body Task file body.
 * @param errors Accumulator, mutated in place.
 * @param docsNodeIds Node IDs from `spec.task.md`; a set smaller than 3 disables membership checks.
 */
function validateReachabilityTable(
  taskPath: string,
  body: string,
  errors: ValidateError[],
  docsNodeIds: ReadonlySet<string>
): void {
  const section = extractSection(body, 'Достижимость тестов');
  if (!section || /^<!--\s*FILL:/.test(section)) {
    errors.push({ file: taskPath, error: '## Достижимость тестов is empty' });
    return;
  }
  if (/^n\/a\b/i.test(section)) {
    if (!/^n\/a\s*[—-]\s*\S/i.test(section)) {
      errors.push({ file: taskPath, error: `## Достижимость тестов has 'n/a' without a reason` });
    }
    return;
  }
  const rows = section
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('|'));
  if (rows.length === 0) {
    errors.push({ file: taskPath, error: 'Достижимость тестов: table header missing' });
    return;
  }
  const header = rows[0]!
    .split('|')
    .slice(1, -1)
    .map((c) => c.trim());
  if (header.join('|') !== REACHABILITY_COLUMNS.join('|')) {
    errors.push({
      file: taskPath,
      error: `Достижимость тестов header mismatch: expected [${REACHABILITY_COLUMNS.join(', ')}]`,
    });
    return;
  }
  const isEmptyCell = (c: string | undefined) =>
    c === undefined || c === '' || c === '—' || c === '-';
  for (const row of rows.slice(2)) {
    const cells = row
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells.every(isEmptyCell)) continue;
    const [testName, node, entryClass, scenario, outcome, verdict] = cells;
    if (isEmptyCell(testName)) {
      errors.push({ file: taskPath, error: 'Достижимость тестов: «Тест» is required' });
    }
    if (entryClass === undefined || !VALID_ENTRY_CLASSES.has(entryClass)) {
      errors.push({
        file: taskPath,
        error: `invalid Класс входа: ${entryClass ?? 'missing'} (user|app|backend|timer|system|synthetic)`,
      });
    }
    if (verdict === undefined || !VALID_REACHABILITY_VERDICTS.has(verdict)) {
      errors.push({
        file: taskPath,
        error: `invalid Вердикт: ${verdict ?? 'missing'} (reachable|synthetic)`,
      });
    }
    if (entryClass === 'synthetic' && verdict === 'reachable') {
      errors.push({
        file: taskPath,
        error: 'synthetic class cannot be reachable — mark the row synthetic or name a real actor',
      });
    }
    if (isEmptyCell(scenario)) {
      errors.push({
        file: taskPath,
        error: 'Достижимость тестов: «Сценарий и подготовка» is required',
      });
    }
    if (isEmptyCell(outcome)) {
      errors.push({
        file: taskPath,
        error: 'Достижимость тестов: «Наблюдаемый результат» is required',
      });
    }
    if (
      node !== undefined &&
      !isEmptyCell(node) &&
      docsNodeIds.size >= 3 &&
      !docsNodeIds.has(node)
    ) {
      errors.push({
        file: taskPath,
        error: `Достижимость тестов: node ${node} is not in spec.task.md ## Граф сценариев`,
      });
    }
  }
}

// #region START_VALIDATE

const VALID_KINDS = new Set([
  'new-line-comment',
  'reply-to-thread',
  'correction-reply',
  'awaiting-my-reply',
  'suggestion',
]);

const VALID_AXES = new Set([
  'A',
  'B',
  'C',
  'D',
  'E',
  'F',
  'G',
  'NAT',
  'IDIOM',
  'LIT',
  'DEP',
  'GLOBAL',
  'LOG',
  'TEST',
  'SEC',
  'BIZ',
  'TYPO',
  'DUP',
  'SLOC',
  'ORPHAN',
  'SPEC',
  'CAUSE',
  'LAYER',
  'CHURN',
  'FIGHT',
  'RIPPLE',
  'INPUT',
  'PATH',
  'AUTHZ',
  'SECRET',
  'SUPPLY',
  'BLAST',
  'INJ',
]);

/** @purpose Root-cause triage verdicts (arch-interrogation STEP_5_ROOT_CAUSE_TRIAGE) — machine vocabulary, English tokens. */
const VALID_TRIAGE = new Set(['point-fix', 'arch-suspect', 'undecided']);

/** @purpose Defect-proof verdicts (arch-interrogation STEP_4_DEFECT_PROOF) — machine vocabulary, English tokens. */
const VALID_PROOF = new Set(['proven', 'plausible', 'refuted']);

/** @purpose Candidate severity vocabulary. */
const VALID_SEVERITY = new Set(['blocker', 'major', 'minor', 'trivial']);

/** @purpose Conformance checklist columns (arch-interrogation ArchitectureConformance). */
const CONFORMANCE_COLUMNS = ['Пункт', 'Правило (источник)', 'Что проверил', 'Вердикт'];
const CONFORMANCE_HEADER = `| ${CONFORMANCE_COLUMNS.join(' | ')} |`;
const CONFORMANCE_SEPARATOR = `| ${CONFORMANCE_COLUMNS.map(() => '---').join(' | ')} |`;

/** @purpose Conformance verdict tokens. */
const VALID_CONFORMANCE = new Set(['ok', 'violation', 'n/a']);

/** @purpose Test-gap table columns (test-interrogation AX_TEST_GAP_ANSWER, Check 6). */
const GAP_COLUMNS = ['Находка', 'Вердикт', 'Почему не поймали', 'Что добавить'];
const GAP_HEADER = `| ${GAP_COLUMNS.join(' | ')} |`;
const GAP_SEPARATOR = `| ${GAP_COLUMNS.map(() => '---').join(' | ')} |`;

/** @purpose Why the current suite stayed green on a finding. */
const VALID_GAP_VERDICTS = new Set([
  'no-test',
  'wrong-assertion',
  'mocked-away',
  'synthetic',
  'untestable-at-this-level',
]);

const REACHABILITY_COLUMNS = [
  'Тест',
  'Узел графа',
  'Класс входа',
  'Сценарий и подготовка',
  'Наблюдаемый результат',
  'Вердикт',
];
const REACHABILITY_HEADER = `| ${REACHABILITY_COLUMNS.join(' | ')} |`;
const REACHABILITY_SEPARATOR = `| ${REACHABILITY_COLUMNS.map(() => '---').join(' | ')} |`;

const REMOVED_TESTS_COLUMNS = [
  'Тест / файл',
  'Что изменено',
  'Функционал / сценарий',
  'Причина',
  'Проверка причины',
  'Вердикт',
  'Согласование с оператором',
];
const REMOVED_TESTS_HEADER = `| ${REMOVED_TESTS_COLUMNS.join(' | ')} |`;
const REMOVED_TESTS_SEPARATOR = `| ${REMOVED_TESTS_COLUMNS.map(() => '---').join(' | ')} |`;
const VALID_TEST_CHANGE_VERDICTS = new Set([
  'restored',
  'equivalent',
  'justified',
  'lost-coverage',
  'red-flag-pending',
]);
const VALID_TEST_CHANGE_APPROVALS = new Set(['approved', 'rejected', 'pending']);

const VALID_DISCUSSION_POINT_TYPES = new Set(['hypothesis', 'question', 'stop-point']);
const VALID_DISCUSSION_POINT_STATUSES = new Set([
  'open',
  'in-discussion',
  'resolved',
  'converted',
  'dropped',
]);
const VALID_RESEARCH_DECISIONS = new Set(['selected', 'not-selected', 'skipped']);

const VALID_ENTRY_CLASSES = new Set(['user', 'app', 'backend', 'timer', 'system', 'synthetic']);

const VALID_REACHABILITY_VERDICTS = new Set(['reachable', 'synthetic']);

function validateSectionFilled(
  taskPath: string,
  body: string,
  heading: string,
  errors: ValidateError[]
): void {
  const section = extractSection(body, heading) ?? '';
  if (!section || /^<!--\s*FILL:/.test(section)) {
    errors.push({ file: taskPath, error: `## ${heading} is empty` });
    return;
  }
  if (/^n\/a\b/i.test(section) && !/^n\/a\s*[—-]\s*\S/i.test(section)) {
    errors.push({ file: taskPath, error: `## ${heading} has 'n/a' without a reason` });
  }
}

function tableRows(section: string): string[] {
  return section
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('|'));
}

function splitTableCells(row: string): string[] {
  return row
    .split('|')
    .slice(1, -1)
    .map((c) => c.trim());
}

function isEmptyTableCell(c: string | undefined): boolean {
  return c === undefined || c === '' || c === '—' || c === '-' || c === '–';
}

function candidateRowsFromSection(section: string): string[] {
  return tableRows(section).filter((r) => !/^\|\s*-/.test(r) && !/\bID\s*\|\s*Файл/.test(r));
}

function candidateRowHasProof(row: string): boolean {
  return /\b(?:proven|plausible)\b/.test(row);
}

function candidateRowNeedsResolvedPoint(row: string): boolean {
  return /\b(?:plausible|arch-suspect|undecided)\b/.test(row);
}

function candidateRowLinkedToResolvedPoint(
  row: string,
  points: Array<{ id: string; status: string }>
): boolean {
  return points.some(
    (p) =>
      (p.status === 'resolved' || p.status === 'converted') &&
      new RegExp(`(^|[^\\w-])${p.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\w-]|$)`).test(row)
  );
}

function parseDiscussionPoints(body: string): Array<{ id: string; status: string }> {
  const section = extractSection(body, 'Точки обсуждения') ?? '';
  if (!section || /^n\/a\b/i.test(section) || /^<!--\s*FILL:/.test(section)) return [];
  const rows = tableRows(section);
  const points: Array<{ id: string; status: string }> = [];
  for (const row of rows.slice(2)) {
    const cells = splitTableCells(row);
    if (cells.every(isEmptyTableCell)) continue;
    const id = (cells[0] ?? '').replace(/`/g, '').trim();
    const status = (cells[5] ?? '').replace(/`/g, '').trim();
    if (id) points.push({ id, status });
  }
  return points;
}

/**
 * @purpose Gate the separate discussion-points channel — hypotheses/questions/stop-points stay distinct from confirmed findings.
 * @invariant Either `n/a — <reason>` or a table with exact columns and ≥1 row; tokens and file:line anchors validated.
 */
function validateDiscussionPointsSection(
  taskPath: string,
  body: string,
  errors: ValidateError[]
): void {
  const section = extractSection(body, 'Точки обсуждения');
  if (!section || /^<!--\s*FILL:/.test(section)) {
    errors.push({ file: taskPath, error: '## Точки обсуждения is empty' });
    return;
  }
  if (/^n\/a\b/i.test(section)) {
    if (!/^n\/a\s*[—-]\s*\S/i.test(section)) {
      errors.push({ file: taskPath, error: `## Точки обсуждения has 'n/a' without a reason` });
    }
    return;
  }
  const rows = tableRows(section);
  if (rows.length === 0) {
    errors.push({ file: taskPath, error: 'Точки обсуждения: table header missing' });
    return;
  }
  if (splitTableCells(rows[0]!).join('|') !== DISCUSSION_POINTS_COLUMNS.join('|')) {
    errors.push({
      file: taskPath,
      error: `Точки обсуждения header mismatch: expected [${DISCUSSION_POINTS_COLUMNS.join(', ')}]`,
    });
    return;
  }
  let dataRows = 0;
  const seen = new Set<string>();
  for (const row of rows.slice(2)) {
    const cells = splitTableCells(row);
    if (cells.every(isEmptyTableCell)) continue;
    dataRows++;
    const [rawId, rawType, suspicion, facts, check, rawStatus] = cells;
    const id = (rawId ?? '').replace(/`/g, '').trim();
    const type = (rawType ?? '').replace(/`/g, '').trim();
    const status = (rawStatus ?? '').replace(/`/g, '').trim();
    if (!/^[HQ]-\d+$/.test(id)) {
      errors.push({
        file: taskPath,
        error: `Точки обсуждения: invalid ID ${id || 'missing'} (expected H-NN or Q-NN)`,
      });
    } else if (seen.has(id)) {
      errors.push({ file: taskPath, error: `Точки обсуждения: duplicate ID ${id}` });
    } else {
      seen.add(id);
    }
    if (/^H-\d+$/.test(id) && type !== 'hypothesis') {
      errors.push({
        file: taskPath,
        error: `Точки обсуждения: H-NN requires Тип=hypothesis, got ${type || 'missing'}`,
      });
    }
    if (/^Q-\d+$/.test(id) && type !== 'question' && type !== 'stop-point') {
      errors.push({
        file: taskPath,
        error: `Точки обсуждения: Q-NN requires Тип=question|stop-point, got ${type || 'missing'}`,
      });
    }
    if (!VALID_DISCUSSION_POINT_TYPES.has(type)) {
      errors.push({
        file: taskPath,
        error: `Точки обсуждения: invalid Тип ${type || 'missing'} (hypothesis|question|stop-point)`,
      });
    }
    if (isEmptyTableCell(suspicion)) {
      errors.push({
        file: taskPath,
        error: 'Точки обсуждения: «Подозрение / вопрос» is required',
      });
    }
    const factsText = (facts ?? '').replace(/`/g, '');
    const withoutAnchors = factsText.replace(
      /(?<![\w:/.-])(?:\.{1,2}\/)?[\w@.-]+(?:\/[\w@.-]+)*\.[A-Za-z][A-Za-z0-9]*:\d+/g,
      ' '
    );
    const hasSymbol = /[A-Za-z_$][A-Za-z0-9_$]*(?:[.-][A-Za-z0-9_$]+)*/.test(withoutAnchors);
    if (isEmptyTableCell(facts) || !hasRealCodeAnchor(factsText) || !hasSymbol) {
      errors.push({
        file: taskPath,
        error:
          'Точки обсуждения: «Факты (путь + символ)» must carry a real file.ext:line anchor and a code symbol',
      });
    }
    if (isEmptyTableCell(check)) {
      errors.push({ file: taskPath, error: 'Точки обсуждения: «Что проверить» is required' });
    }
    if (!VALID_DISCUSSION_POINT_STATUSES.has(status)) {
      errors.push({
        file: taskPath,
        error: `Точки обсуждения: invalid Статус ${status || 'missing'} (open|in-discussion|resolved|converted|dropped)`,
      });
    }
  }
  if (dataRows === 0) {
    errors.push({
      file: taskPath,
      error: 'Точки обсуждения: table has no rows — fill a row or write `n/a — <причина>`',
    });
  }
}

function stripResearchComments(text: string): string {
  return text.replace(/<!--[\s\S]*?-->/g, ' ');
}

function meaningfulResearchWords(text: string): string[] {
  const normalized = stripResearchComments(text)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return normalized ? normalized.split(/\s+/) : [];
}

function meaningfulResearchChars(text: string): number {
  return stripResearchComments(text).replace(/[^\p{L}\p{N}]+/gu, '').length;
}

function hasSubstantiveResearchNa(text: string): boolean {
  const clean = stripResearchComments(text).trim();
  if (!/^n\/a\b/i.test(clean)) return false;
  if (/(^|\n)\s*(?:\||#{2,}\s)/m.test(clean)) return false;
  const m = /^n\/a\s*[—-]\s*([\s\S]+)$/i.exec(clean);
  if (!m) return false;
  const reason = m[1]!.trim();
  if (hasResearchPlaceholder(reason)) return false;
  if (/(^|\n)\s*(?:\||#{2,}\s)/m.test(reason)) return false;
  return meaningfulResearchChars(reason) >= 12 && meaningfulResearchWords(reason).length >= 2;
}

function researchTextIssue(
  text: string,
  minChars: number,
  minWords: number,
  allowNa: boolean
): string | null {
  const clean = stripResearchComments(text).trim();
  if (!clean) return 'empty';
  if (hasResearchPlaceholder(clean)) return 'placeholder/todo text is not allowed';
  if (/^n\/a\b/i.test(clean)) {
    if (!allowNa) return 'cannot be n/a';
    return hasSubstantiveResearchNa(clean) ? null : 'n/a without a substantive reason';
  }
  const chars = meaningfulResearchChars(clean);
  const words = meaningfulResearchWords(clean).length;
  if (chars < minChars || words < minWords) {
    return `too thin (needs ≥${minChars} meaningful chars / ≥${minWords} words)`;
  }
  return null;
}

function extractResearchResultBlocks(section: string): {
  blocks: Map<string, string>;
  duplicates: string[];
} {
  const blocks = new Map<string, string>();
  const duplicates: string[] = [];
  let current: string | undefined;
  let buf: string[] = [];
  const flush = (): void => {
    if (!current) return;
    if (blocks.has(current)) duplicates.push(current);
    else blocks.set(current, buf.join('\n').trim());
  };
  for (const line of section.split('\n')) {
    const heading = /^###\s+(.*)$/.exec(line.trim());
    if (heading) {
      flush();
      current = /\b(T-\d+)\b/i.exec(heading[1] ?? '')?.[1]?.toUpperCase();
      buf = [];
      continue;
    }
    if (current) buf.push(line);
  }
  flush();
  return { blocks, duplicates };
}

function extractSelectedResearchTopics(content: string): {
  selected: Array<{ id: string; title: string }>;
  errors: string[];
} {
  const topics = extractSection(content, 'Темы ресерча');
  const errors: string[] = [];
  if (!topics || /^<!--\s*FILL:/.test(topics)) {
    errors.push('## Темы ресерча is empty');
    return { selected: [], errors };
  }
  if (/^n\/a\b/i.test(topics)) {
    if (!hasSubstantiveResearchNa(topics)) {
      errors.push(`## Темы ресерча has 'n/a' without a substantive reason`);
    }
    return { selected: [], errors };
  }
  const rows = tableRows(topics);
  if (rows.length === 0) {
    errors.push('Темы ресерча: table header missing');
    return { selected: [], errors };
  }
  if (splitTableCells(rows[0]!).join('|') !== RESEARCH_TOPICS_COLUMNS.join('|')) {
    errors.push(`Темы ресерча header mismatch: expected [${RESEARCH_TOPICS_COLUMNS.join(', ')}]`);
    return { selected: [], errors };
  }
  const selected: Array<{ id: string; title: string }> = [];
  for (const row of rows.slice(2)) {
    const cells = splitTableCells(row);
    if (cells.every(isEmptyTableCell)) continue;
    const topic = (cells[0] ?? '').replace(/[`*]/g, '').trim();
    const id = RESEARCH_TOPIC_ID_RE.exec(topic)?.[0]?.toUpperCase() ?? '';
    const decision = (cells[4] ?? '').replace(/`/g, '').trim();
    if (decision !== 'selected') continue;
    if (!id) {
      errors.push('Темы ресерча: selected topic has no T-NN ID in «Тема»');
      continue;
    }
    const title = topic.replace(new RegExp(`^${id}\\s*[—–:-]?\\s*`, 'i'), '').trim() || id;
    selected.push({ id, title });
  }
  return { selected, errors };
}

function replaceMarkdownSection(body: string, heading: string, content: string): string {
  const lines = body.split('\n');
  const start = lines.findIndex((line) => line.trim() === `## ${heading}`);
  if (start === -1) {
    return `${body.trimEnd()}\n\n## ${heading}\n\n${content.trim()}\n`;
  }
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i]!)) {
      end = i;
      break;
    }
  }
  const merged = [...lines.slice(0, start + 1), '', content.trim(), '', ...lines.slice(end)];
  return `${merged
    .join('\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trimEnd()}\n`;
}

/**
 * @purpose Materialize automatic `### T-NN` result sections in `research.md` for every operator-selected topic.
 * @param dir Per-MR report directory containing `research.md`.
 * @returns Added/existing topic IDs, or validation errors when research.md/topics table is malformed.
 * @sideEffect Writes `research.md` in place (idempotent; existing topic sections are preserved).
 * @consumer inbox-flow.directive.xml research gate before dispatch to the research worker.
 */
export function scaffoldResearchResults(
  dir: string
):
  | { ok: true; file: string; selected: string[]; added: string[]; existing: string[] }
  | { ok: false; errors: ValidateError[] } {
  const file = join(dir, 'research.md');
  if (!existsSync(file)) {
    return { ok: false, errors: [{ file, error: 'research.md missing' }] };
  }
  let content = readFileSync(file, 'utf8');
  const { selected, errors } = extractSelectedResearchTopics(content);
  if (errors.length > 0) {
    return { ok: false, errors: errors.map((error) => ({ file, error })) };
  }
  const results = extractSection(content, 'Результаты') ?? '';
  if (selected.length === 0) {
    if (!results || /^<!--\s*FILL:/.test(results)) {
      content = replaceMarkdownSection(content, 'Результаты', 'n/a — ресерч не проводился.');
      writeFileSync(file, content);
    }
    return { ok: true, file, selected: [], added: [], existing: [] };
  }
  let blocks = results;
  if (
    !blocks ||
    /^<!--\s*FILL:/.test(blocks) ||
    /^n\/a\b/i.test(stripResearchComments(blocks).trim())
  ) {
    blocks = '';
  }
  const added: string[] = [];
  const existing: string[] = [];
  for (const topic of selected) {
    if (new RegExp(`^###\\s+${topic.id}\\b`, 'mi').test(blocks)) {
      existing.push(topic.id);
      continue;
    }
    const fields = RESEARCH_RESULT_FIELDS.map(
      (field) => `- ${field.label}: <!-- FILL: research worker -->`
    ).join('\n');
    const block = `### ${topic.id} — ${topic.title}\n\n${fields}`;
    blocks = blocks.trim() ? `${blocks.trimEnd()}\n\n${block}` : block;
    added.push(topic.id);
  }
  content = replaceMarkdownSection(content, 'Результаты', blocks);
  writeFileSync(file, content);
  return {
    ok: true,
    file,
    selected: selected.map((topic) => topic.id),
    added,
    existing,
  };
}

function validateResearchResultBlock(
  filePath: string,
  id: string,
  block: string,
  errors: ValidateError[]
): void {
  if (/<!--\s*FILL/i.test(block)) {
    errors.push({
      file: filePath,
      error: `## Результаты ${id}: contains FILL placeholder`,
    });
  }
  if (hasResearchPlaceholder(block)) {
    errors.push({
      file: filePath,
      error: `## Результаты ${id}: contains placeholder/todo text`,
    });
  }
  for (const spec of RESEARCH_RESULT_FIELDS) {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => spec.regex.test(l));
    if (lines.length === 0) {
      errors.push({
        file: filePath,
        error: `## Результаты ${id}: missing required field «${spec.label}»`,
      });
      continue;
    }
    if (lines.length > 1) {
      errors.push({
        file: filePath,
        error: `## Результаты ${id}: duplicate required field «${spec.label}»`,
      });
    }
    for (const line of lines) {
      const value = spec.regex.exec(line)?.[1] ?? '';
      const issue = researchTextIssue(value, spec.minChars, spec.minWords, spec.allowNa);
      if (issue) {
        errors.push({
          file: filePath,
          error: `## Результаты ${id} «${spec.label}»: ${issue}`,
        });
        continue;
      }
      if (spec.requiresSource && !RESEARCH_CITATION_RE.test(stripResearchComments(value))) {
        errors.push({
          file: filePath,
          error: `## Результаты ${id} «${spec.label}»: citation/source anchor required (URL or node ID)`,
        });
      }
    }
  }
}

/**
 * @purpose Validate one selected research topic's `### T-NN` block before dispatching the next topic card.
 * @param dir Per-MR report directory containing `research.md`.
 * @param topicId Topic ID (`T-01`) from the research topics section.
 * @returns `{ ok, file, topic, errors }` — ok only when the selected block passes schema/volume/source checks.
 * @sideEffect Reads `research.md` only; no writes.
 * @consumer inbox-flow.directive.xml sequential research/deepen queue gate.
 */
export function validateResearchTopic(
  dir: string,
  topicId: string
):
  | { ok: true; file: string; topic: string }
  | { ok: false; file: string; topic: string; errors: ValidateError[] } {
  const file = join(dir, 'research.md');
  const normalized = topicId.trim().toUpperCase();
  const fail = (errors: ValidateError[]) => ({
    ok: false as const,
    file,
    topic: normalized,
    errors,
  });
  if (!existsSync(file)) {
    return fail([{ file, error: 'research.md missing' }]);
  }
  const content = readFileSync(file, 'utf8');
  const { selected, errors: topicErrors } = extractSelectedResearchTopics(content);
  if (topicErrors.length > 0) {
    return fail(topicErrors.map((error) => ({ file, error })));
  }
  if (!selected.some((topic) => topic.id === normalized)) {
    return fail([{ file, error: `topic ${normalized} is not selected in ## Темы ресерча` }]);
  }
  const results = extractSection(content, 'Результаты') ?? '';
  const { blocks } = extractResearchResultBlocks(results);
  const block = blocks.get(normalized);
  if (!block) {
    return fail([
      {
        file,
        error: `## Результаты missing section for selected topic ${normalized} — run inbox-review-plan --scaffold-research <dir>`,
      },
    ]);
  }
  const errors: ValidateError[] = [];
  validateResearchResultBlock(file, normalized, block, errors);
  return errors.length === 0
    ? { ok: true, file, topic: normalized }
    : { ok: false, file, topic: normalized, errors };
}

/**
 * @purpose Gate `research.md` — fact block, base refs, grounded topics table, operator decision,
 *   and required per-topic result sections with minimum volume/citations (anti-placeholder).
 * @invariant Required at `filled`; selected topics require a filled `### T-NN` block with all fields.
 * @param filePath Absolute path to `research.md`.
 * @param errors Shared validation error sink.
 */
function validateResearchReport(filePath: string, errors: ValidateError[]): void {
  if (!existsSync(filePath)) {
    errors.push({ file: filePath, error: 'research.md missing (research gate not recorded)' });
    return;
  }
  const content = readFileSync(filePath, 'utf8');
  if (/<!--\s*FILL/i.test(content)) {
    errors.push({ file: filePath, error: 'research.md still contains FILL placeholders' });
  }

  const fact = extractSection(content, 'Фактура MR') ?? '';
  if (!fact || /^<!--\s*FILL:/.test(fact)) {
    errors.push({ file: filePath, error: '## Фактура MR is empty' });
  } else {
    const issue = researchTextIssue(fact, 40, 6, false);
    if (issue) errors.push({ file: filePath, error: `## Фактура MR: ${issue}` });
    if (!RESEARCH_FACT_ANCHOR_RE.test(stripResearchComments(fact))) {
      errors.push({
        file: filePath,
        error: '## Фактура MR must cite at least one fact anchor (file:line or node ID)',
      });
    }
  }

  const base = extractSection(content, 'База знаний') ?? '';
  if (!base || /^<!--\s*FILL:/.test(base)) {
    errors.push({ file: filePath, error: '## База знаний is empty' });
  } else {
    const issue = researchTextIssue(base, 30, 5, true);
    if (issue) errors.push({ file: filePath, error: `## База знаний: ${issue}` });
    else if (!/^n\/a\b/i.test(stripResearchComments(base).trim())) {
      const cleanBase = stripResearchComments(base);
      if (!RESEARCH_NODE_ID_RE.test(cleanBase)) {
        errors.push({
          file: filePath,
          error:
            '## База знаний must name at least one used/added node ID (e.g. PAT-0001) or be n/a — <reason>',
        });
      }
      if (!/\bresearch\s+(?:show|brief|search|links|ingest|add|link)\b/i.test(cleanBase)) {
        errors.push({
          file: filePath,
          error:
            '## База знаний must include a retrieval command (e.g. gennady research show <ID> --json)',
        });
      }
    }
  }

  const topics = extractSection(content, 'Темы ресерча');
  const selectedIds: string[] = [];
  const allTopicIds = new Set<string>();
  if (!topics || /^<!--\s*FILL:/.test(topics)) {
    errors.push({ file: filePath, error: '## Темы ресерча is empty' });
  } else if (/^n\/a\b/i.test(topics)) {
    if (!hasSubstantiveResearchNa(topics)) {
      errors.push({
        file: filePath,
        error: `## Темы ресерча has 'n/a' without a substantive reason`,
      });
    }
  } else {
    const rows = tableRows(topics);
    if (rows.length === 0) {
      errors.push({ file: filePath, error: 'Темы ресерча: table header missing' });
    } else if (splitTableCells(rows[0]!).join('|') !== RESEARCH_TOPICS_COLUMNS.join('|')) {
      errors.push({
        file: filePath,
        error: `Темы ресерча header mismatch: expected [${RESEARCH_TOPICS_COLUMNS.join(', ')}]`,
      });
    } else {
      let dataRows = 0;
      for (const row of rows.slice(2)) {
        const cells = splitTableCells(row);
        if (cells.every(isEmptyTableCell)) continue;
        dataRows++;
        const [topic, basis, lookFor, why, decision] = cells;
        const rawTopic = (topic ?? '').replace(/[`*]/g, '').trim();
        const topicId = RESEARCH_TOPIC_ID_RE.exec(rawTopic)?.[0]?.toUpperCase() ?? '';
        if (isEmptyTableCell(topic)) {
          errors.push({ file: filePath, error: 'Темы ресерча: «Тема» is required' });
        } else if (!topicId) {
          errors.push({
            file: filePath,
            error: 'Темы ресерча: «Тема» must contain topic ID T-NN (used by ### T-NN results)',
          });
        } else if (allTopicIds.has(topicId)) {
          errors.push({ file: filePath, error: `Темы ресерча: duplicate topic ID ${topicId}` });
        } else {
          allTopicIds.add(topicId);
        }
        if (isEmptyTableCell(basis)) {
          errors.push({
            file: filePath,
            error: 'Темы ресерча: «Из каких фактов / узлов следует» is required',
          });
        } else if (!RESEARCH_FACT_ANCHOR_RE.test(basis ?? '')) {
          errors.push({
            file: filePath,
            error:
              'Темы ресерча: «Из каких фактов / узлов следует» needs a fact anchor (file:line or node ID)',
          });
        }
        const lookIssue = researchTextIssue(lookFor ?? '', 10, 2, false);
        if (isEmptyTableCell(lookFor) || lookIssue) {
          errors.push({
            file: filePath,
            error: `Темы ресерча: «Что ищем» is empty or too thin${lookIssue ? ` (${lookIssue})` : ''}`,
          });
        }
        const whyIssue = researchTextIssue(why ?? '', 10, 2, false);
        if (isEmptyTableCell(why) || whyIssue) {
          errors.push({
            file: filePath,
            error: `Темы ресерча: «Зачем» is empty or too thin${whyIssue ? ` (${whyIssue})` : ''}`,
          });
        }
        const cleanDecision = (decision ?? '').replace(/`/g, '').trim();
        if (!VALID_RESEARCH_DECISIONS.has(cleanDecision)) {
          errors.push({
            file: filePath,
            error: `Темы ресерча: invalid Решение оператора ${cleanDecision || 'missing'} (selected|not-selected|skipped)`,
          });
        }
        if (cleanDecision === 'selected' && topicId) selectedIds.push(topicId);
      }
      if (dataRows === 0) {
        errors.push({
          file: filePath,
          error: 'Темы ресерча: table has no rows — fill a row or write `n/a — <причина>`',
        });
      }
    }
  }

  const decision = extractSection(content, 'Решение оператора') ?? '';
  if (!decision || /^<!--\s*FILL:/.test(decision)) {
    errors.push({ file: filePath, error: '## Решение оператора is empty' });
  } else {
    const issue = researchTextIssue(decision, 15, 3, true);
    if (issue) errors.push({ file: filePath, error: `## Решение оператора: ${issue}` });
    else if (selectedIds.length > 0 && /^n\/a\b/i.test(stripResearchComments(decision).trim())) {
      errors.push({
        file: filePath,
        error: '## Решение оператора cannot be n/a when at least one topic is selected',
      });
    } else if (!/^n\/a\b/i.test(stripResearchComments(decision).trim())) {
      const decisionVisible = stripResearchComments(decision);
      for (const id of selectedIds) {
        if (!new RegExp(`\\b${id}\\b`, 'i').test(decisionVisible)) {
          errors.push({
            file: filePath,
            error: `## Решение оператора must mention selected topic ${id}`,
          });
        }
      }
    }
  }

  const results = extractSection(content, 'Результаты') ?? '';
  if (!results || /^<!--\s*FILL:/.test(results)) {
    errors.push({ file: filePath, error: '## Результаты is empty' });
  } else if (selectedIds.length === 0) {
    if (!/^n\/a\b/i.test(stripResearchComments(results).trim())) {
      errors.push({
        file: filePath,
        error: '## Результаты must be n/a — <reason> when no topic is selected',
      });
    } else if (!hasSubstantiveResearchNa(results)) {
      errors.push({
        file: filePath,
        error: `## Результаты has 'n/a' without a substantive reason`,
      });
    }
  } else if (/^n\/a\b/i.test(stripResearchComments(results).trim())) {
    errors.push({
      file: filePath,
      error: '## Результаты cannot be n/a when at least one topic is selected',
    });
  } else {
    const { blocks, duplicates } = extractResearchResultBlocks(results);
    for (const id of duplicates) {
      errors.push({ file: filePath, error: `## Результаты has duplicate section ${id}` });
    }
    for (const id of blocks.keys()) {
      if (!selectedIds.includes(id)) {
        errors.push({
          file: filePath,
          error: `## Результаты has section ${id} but that topic is not selected`,
        });
      }
    }
    for (const id of selectedIds) {
      const block = blocks.get(id);
      if (!block) {
        errors.push({
          file: filePath,
          error: `## Результаты missing section for selected topic ${id} — run inbox-review-plan --scaffold-research <dir> and fill ### ${id}`,
        });
        continue;
      }
      validateResearchResultBlock(filePath, id, block, errors);
    }
  }
  if (findUnclosedMermaidBlock(content))
    errors.push({ file: filePath, error: 'unclosed mermaid block' });
  if (hasUnclosedPlantUmlBlock(content)) {
    errors.push({ file: filePath, error: 'unclosed plantuml block' });
  }
  pushStopWordErrors(filePath, content, errors);
}

function validateCandidatesTable(
  taskPath: string,
  body: string,
  errors: ValidateError[],
  discussionPoints: Array<{ id: string; status: string }> = []
): void {
  const section = extractSection(body, 'Кандидаты') ?? '';
  const rows = section
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('|'));

  if (rows.length === 0) {
    errors.push({ file: taskPath, error: 'Candidates table header missing' });
    return;
  }

  const header = rows[0]
    .split('|')
    .slice(1, -1)
    .map((c) => c.trim());
  if (header.join('|') !== CANDIDATES_COLUMNS.join('|')) {
    errors.push({
      file: taskPath,
      error: `Candidates header mismatch: expected [${CANDIDATES_COLUMNS.join(', ')}]`,
    });
    return;
  }

  // A dash/blank cell means "not applicable" — a no-candidate placeholder row is allowed.
  const isEmptyCell = (c: string) => c === '' || c === '—' || c === '-' || c === '–';
  const proofs = extractSection(body, 'Доказательства') ?? '';
  let needsDiagram = false;

  for (const row of rows.slice(2)) {
    const cells = row
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells.every(isEmptyCell)) continue;
    const [id, , , , axis, kind, severity, triage, locus, proof, example, scheme] = cells;
    if (id && !isEmptyCell(id)) {
      const bareId = id.replace(/^\[|\]$/g, '').trim();
      if (bareId && !proofs.includes(`[${bareId}]`)) {
        errors.push({
          file: taskPath,
          error: `Доказательства missing a block for ${id} (expected «[${bareId}]» in ## Доказательства)`,
        });
      }
    }
    if (kind && !isEmptyCell(kind) && !VALID_KINDS.has(kind)) {
      errors.push({ file: taskPath, error: `invalid Kind token: ${kind}` });
    }
    if (axis && !isEmptyCell(axis) && !VALID_AXES.has(axis)) {
      errors.push({ file: taskPath, error: `invalid Ось token: ${axis}` });
    }
    if (severity === undefined || isEmptyCell(severity)) {
      errors.push({ file: taskPath, error: 'Важность is required for every candidate row' });
    } else if (!VALID_SEVERITY.has(severity)) {
      errors.push({ file: taskPath, error: `invalid Важность token: ${severity}` });
    }
    if (triage === undefined || isEmptyCell(triage)) {
      errors.push({ file: taskPath, error: 'Разбор is required for every candidate row' });
    } else if (!VALID_TRIAGE.has(triage)) {
      errors.push({ file: taskPath, error: `invalid Разбор token: ${triage}` });
    }
    if (triage === 'arch-suspect' && (locus === undefined || isEmptyCell(locus))) {
      errors.push({
        file: taskPath,
        error: 'Разбор arch-suspect requires a non-empty Локус',
      });
    }
    if (proof === undefined || isEmptyCell(proof)) {
      errors.push({ file: taskPath, error: 'Доказательство is required for every candidate row' });
    } else if (!VALID_PROOF.has(proof)) {
      errors.push({ file: taskPath, error: `invalid Доказательство token: ${proof}` });
    } else if (proof === 'refuted') {
      errors.push({
        file: taskPath,
        error: 'refuted finding must not be a candidate — move it to «Отозвано при проверке»',
      });
    } else if (severity === 'blocker' && proof !== 'proven') {
      errors.push({
        file: taskPath,
        error: 'blocker requires Доказательство=proven',
      });
    }
    if (
      candidateRowNeedsResolvedPoint(row) &&
      !candidateRowLinkedToResolvedPoint(row, discussionPoints)
    ) {
      errors.push({
        file: taskPath,
        error:
          'candidate with plausible/arch-suspect/undecided must reference a resolved or converted ID from ## Точки обсуждения (e.g. [H-01])',
      });
    }
    const cleanExample = (example ?? '').replace(/`/g, '').trim();
    if (cleanExample === '' || isEmptyCell(cleanExample)) {
      errors.push({
        file: taskPath,
        error: 'Пример (real file:line code example) is required for every candidate row',
      });
    } else if (!/^(?:\.{1,2}\/)?[\w@./-]+\.[A-Za-z][A-Za-z0-9]*:\d+$/.test(cleanExample)) {
      errors.push({
        file: taskPath,
        error: `Пример must be a real file.ext:line code anchor, got: ${example}`,
      });
    }
    const cleanScheme = (scheme ?? '').replace(/`/g, '').trim();
    if (cleanScheme === '' || isEmptyCell(cleanScheme)) {
      errors.push({
        file: taskPath,
        error: 'Схема (diagram reference or n/a — reason) is required for every candidate row',
      });
    } else if (/^n\/a/i.test(cleanScheme)) {
      if (!/^n\/a\s*[—-]\s*\S/i.test(cleanScheme)) {
        errors.push({ file: taskPath, error: `Схема n/a needs a reason: ${scheme}` });
      }
    } else {
      if (!VALID_SCHEME_TOKENS.has(cleanScheme.toLowerCase())) {
        errors.push({
          file: taskPath,
          error: `invalid Схема token: ${scheme} (expected a diagram type or 'n/a — <причина>')`,
        });
      }
      needsDiagram = true;
    }
  }
  if (needsDiagram && !hasClosedMermaidBlock(body) && extractPlantUmlBlocks(body).length === 0) {
    errors.push({
      file: taskPath,
      error:
        'candidate references a diagram, but the task contains no closed Mermaid/PlantUML block',
    });
  }
}

/**
 * @purpose Gate README candidate rows: proof token present and uncertain rows linked to resolved/converted H/Q points.
 * @invariant Only table data rows are checked; prose/n/a candidate summaries remain valid.
 */
function validateReadmeCandidates(
  readmePath: string,
  readme: string,
  errors: ValidateError[]
): void {
  const rows = candidateRowsFromSection(extractSection(readme, 'Кандидаты') ?? '');
  const points = parseDiscussionPoints(readme);
  for (const row of rows) {
    if (!candidateRowHasProof(row)) {
      errors.push({
        file: readmePath,
        error: 'README ## Кандидаты: every candidate row needs proof (proven|plausible)',
      });
    }
    if (candidateRowNeedsResolvedPoint(row) && !candidateRowLinkedToResolvedPoint(row, points)) {
      errors.push({
        file: readmePath,
        error:
          'README ## Кандидаты: plausible/arch-suspect/undecided row must reference a resolved or converted ID from ## Точки обсуждения',
      });
    }
  }
}

/**
 * @purpose Gate the test-gap table (test-interrogation AX_TEST_GAP_ANSWER, Check 6).
 * @param taskPath Task file path for error location.
 * @param body Task file body.
 * @param errors Accumulator, mutated in place.
 */
/**
 * @purpose Gate the architecture conformance checklist (arch-interrogation ArchitectureConformance).
 * @param taskPath Task file path for error location.
 * @param body Task file body.
 * @param errors Accumulator, mutated in place.
 */
function validateConformanceTable(taskPath: string, body: string, errors: ValidateError[]): void {
  const section = extractSection(body, 'Соответствие архитектуре');
  if (!section || /^<!--\s*FILL:/.test(section)) {
    errors.push({ file: taskPath, error: '## Соответствие архитектуре is empty' });
    return;
  }
  if (/^n\/a\b/i.test(section)) {
    if (!/^n\/a\s*[—-]\s*\S/i.test(section)) {
      errors.push({
        file: taskPath,
        error: `## Соответствие архитектуре has 'n/a' without a reason`,
      });
    }
    return;
  }
  const rows = section
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('|'));
  if (rows.length === 0) {
    errors.push({ file: taskPath, error: 'Соответствие архитектуре: table header missing' });
    return;
  }
  const header = rows[0]!
    .split('|')
    .slice(1, -1)
    .map((c) => c.trim());
  if (header.join('|') !== CONFORMANCE_COLUMNS.join('|')) {
    errors.push({
      file: taskPath,
      error: `Соответствие архитектуре header mismatch: expected [${CONFORMANCE_COLUMNS.join(', ')}]`,
    });
    return;
  }
  const isEmptyCell = (c: string | undefined) =>
    c === undefined || c === '' || c === '—' || c === '-';
  let hasScalabilityRow = false;
  for (const row of rows.slice(2)) {
    const cells = row
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells.every(isEmptyCell)) continue;
    const [item, rule, checked, verdict] = cells;
    if (item && /масштабируем|масштабирован|второй экземпляр|second.instance/i.test(item)) {
      hasScalabilityRow = true;
    }
    if (isEmptyCell(item)) {
      errors.push({ file: taskPath, error: 'Соответствие архитектуре: «Пункт» is required' });
    }
    if (isEmptyCell(rule)) {
      errors.push({
        file: taskPath,
        error: 'Соответствие архитектуре: «Правило (источник)» is required',
      });
    }
    if (isEmptyCell(checked)) {
      errors.push({
        file: taskPath,
        error: 'Соответствие архитектуре: «Что проверил» is required',
      });
    }
    if (verdict === undefined || !VALID_CONFORMANCE.has(verdict)) {
      errors.push({
        file: taskPath,
        error: `invalid Вердикт: ${verdict ?? 'missing'} (ok|violation|n/a)`,
      });
    }
  }
  if (!hasScalabilityRow) {
    errors.push({
      file: taskPath,
      error:
        'Соответствие архитектуре: missing mandatory row «Масштабируемость» (AX_SECOND_INSTANCE_TEST: что изменится при втором таком же объекте)',
    });
  }
}

function validateGapTable(taskPath: string, body: string, errors: ValidateError[]): void {
  const section = extractSection(body, 'Почему тесты не поймали');
  if (!section || /^<!--\s*FILL:/.test(section)) {
    errors.push({ file: taskPath, error: '## Почему тесты не поймали is empty' });
    return;
  }
  if (/^n\/a\b/i.test(section)) {
    if (!/^n\/a\s*[—-]\s*\S/i.test(section)) {
      errors.push({
        file: taskPath,
        error: `## Почему тесты не поймали has 'n/a' without a reason`,
      });
    }
    return;
  }
  const rows = section
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('|'));
  if (rows.length === 0) {
    errors.push({ file: taskPath, error: 'Почему тесты не поймали: table header missing' });
    return;
  }
  const header = rows[0]!
    .split('|')
    .slice(1, -1)
    .map((c) => c.trim());
  if (header.join('|') !== GAP_COLUMNS.join('|')) {
    errors.push({
      file: taskPath,
      error: `Почему тесты не поймали header mismatch: expected [${GAP_COLUMNS.join(', ')}]`,
    });
    return;
  }
  const isEmptyCell = (c: string | undefined) =>
    c === undefined || c === '' || c === '—' || c === '-';
  for (const row of rows.slice(2)) {
    const cells = row
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells.every(isEmptyCell)) continue;
    const [finding, verdict, why, test] = cells;
    if (isEmptyCell(finding)) {
      errors.push({ file: taskPath, error: 'Почему тесты не поймали: «Находка» is required' });
    }
    if (verdict === undefined || !VALID_GAP_VERDICTS.has(verdict)) {
      errors.push({
        file: taskPath,
        error: `invalid Вердикт: ${verdict ?? 'missing'} (${[...VALID_GAP_VERDICTS].join('|')})`,
      });
    }
    if (isEmptyCell(why)) {
      errors.push({
        file: taskPath,
        error: 'Почему тесты не поймали: «Почему не поймали» is required',
      });
    }
    if (isEmptyCell(test)) {
      errors.push({ file: taskPath, error: 'Почему тесты не поймали: «Что добавить» is required' });
    }
  }
}

function validateRemovedTestsTable(taskPath: string, body: string, errors: ValidateError[]): void {
  const section = extractSection(body, 'Удалённые и изменённые тесты');
  if (!section || /^<!--\s*FILL:/.test(section)) {
    errors.push({ file: taskPath, error: '## Удалённые и изменённые тесты is empty' });
    return;
  }
  if (/^n\/a\b/i.test(section)) {
    if (!/^n\/a\s*[—-]\s*\S/i.test(section)) {
      errors.push({
        file: taskPath,
        error: `## Удалённые и изменённые тесты has 'n/a' without a reason`,
      });
    }
    if (/\[DYN-TEST-/.test(body)) {
      errors.push({
        file: taskPath,
        error:
          '## Удалённые и изменённые тесты has DYN-TEST-* flags — fill the table instead of n/a',
      });
    }
    return;
  }
  const rows = section
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('|'));
  if (rows.length === 0) {
    errors.push({ file: taskPath, error: 'Удалённые и изменённые тесты: table header missing' });
    return;
  }
  const header = rows[0]!
    .split('|')
    .slice(1, -1)
    .map((c) => c.trim());
  if (header.join('|') !== REMOVED_TESTS_COLUMNS.join('|')) {
    errors.push({
      file: taskPath,
      error: `Удалённые и изменённые тесты header mismatch: expected [${REMOVED_TESTS_COLUMNS.join(', ')}]`,
    });
    return;
  }
  const isEmptyCell = (c: string | undefined) =>
    c === undefined || c === '' || c === '—' || c === '-';
  for (const row of rows.slice(2)) {
    const cells = row
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells.every(isEmptyCell)) continue;
    const [testFile, changed, coverage, reason, check, verdict, approval] = cells;
    if (isEmptyCell(testFile)) {
      errors.push({
        file: taskPath,
        error: 'Удалённые и изменённые тесты: «Тест / файл» is required',
      });
    }
    if (isEmptyCell(changed)) {
      errors.push({
        file: taskPath,
        error: 'Удалённые и изменённые тесты: «Что изменено» is required',
      });
    }
    if (isEmptyCell(coverage)) {
      errors.push({
        file: taskPath,
        error: 'Удалённые и изменённые тесты: «Функционал / сценарий» is required',
      });
    }
    if (isEmptyCell(reason)) {
      errors.push({ file: taskPath, error: 'Удалённые и изменённые тесты: «Причина» is required' });
    }
    if (isEmptyCell(check)) {
      errors.push({
        file: taskPath,
        error: 'Удалённые и изменённые тесты: «Проверка причины» is required',
      });
    }
    if (verdict === undefined || !VALID_TEST_CHANGE_VERDICTS.has(verdict)) {
      errors.push({
        file: taskPath,
        error: `invalid Вердикт теста: ${verdict ?? 'missing'} (${[...VALID_TEST_CHANGE_VERDICTS].join('|')})`,
      });
    }
    if (approval === undefined || !VALID_TEST_CHANGE_APPROVALS.has(approval)) {
      errors.push({
        file: taskPath,
        error: `invalid Согласование с оператором: ${approval ?? 'missing'} (${[...VALID_TEST_CHANGE_APPROVALS].join('|')})`,
      });
    }
  }
}

/**
 * @purpose True when the text contains a closed non-diagram code fence (```ts/```json/…).
 * @param text Markdown section body.
 * @returns true when at least one real code block exists (mermaid/plantuml fences excluded).
 */
function hasRealCodeFence(text: string): boolean {
  const re = /```([^\n]*)\n([\s\S]*?)```/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const lang = (m[1] ?? '').trim().toLowerCase();
    if (lang === 'mermaid' || lang === 'plantuml') continue;
    if ((m[2] ?? '').trim().length > 0) return true;
  }
  return false;
}

/**
 * @purpose True when the text contains a real repo path:line anchor (not URL/time).
 * @param text Markdown section body.
 * @returns true when at least one file.ext:line anchor exists.
 */
function hasRealCodeAnchor(text: string): boolean {
  const re = /(?<![\w:/.-])(?:\.{1,2}\/)?[\w@.-]+(?:\/[\w@.-]+)*\.[A-Za-z][A-Za-z0-9]*:\d+/g;
  return re.test(text);
}

/** @purpose Allowed diagram-type tokens for the candidate scheme column. */
const VALID_SCHEME_TOKENS = new Set([
  'tree',
  'c4',
  'c4-l1',
  'c4-l2',
  'c4-l3',
  'c4-l4',
  'c4-context',
  'c4-container',
  'c4-component',
  'c4-code',
  'context',
  'container',
  'component',
  'flowchart',
  'process',
  'decision',
  'decision-tree',
  'mindmap',
  'sequence',
  'sequencediagram',
  'before-after',
  'use-case',
  'state',
  'statediagram-v2',
  'quadrant',
  'quadrantchart',
  'er',
  'erdiagram',
  'fishbone',
  'dependency',
  'impact',
  'timeline',
  'journey',
  'requirement',
  'requirementdiagram',
  'class',
  'classdiagram',
  'gitgraph',
  'defect-path',
  'call-trace',
  'state-diff',
  'api-dx-diff',
  'mermaid',
  'plantuml',
]);

/** @purpose True when the section contains both before and after invocation examples. */
function hasBeforeAfter(text: string): boolean {
  return /было/i.test(text) && /стало/i.test(text);
}

function validateTaskFile(
  taskPath: string,
  stage: 'enriched' | 'filled',
  planHeadSha: string | undefined,
  errors: ValidateError[],
  requireWebResearch = false,
  requireSpecification = false,
  docsNodeIds: ReadonlySet<string> = new Set<string>()
): void {
  const { frontmatter, body } = parseDocument(readFileSync(taskPath, 'utf8'));

  const status = typeof frontmatter.status === 'string' ? frontmatter.status : undefined;
  const track = typeof frontmatter.track === 'string' ? frontmatter.track : undefined;
  const requiredStatuses =
    stage === 'enriched' && !requireSpecification ? ['enriched', 'filled'] : ['filled'];
  if (!status || !requiredStatuses.includes(status)) {
    errors.push({
      file: taskPath,
      error: `invalid status: expected one of [${requiredStatuses.join(', ')}], got ${status ?? 'missing'} — run --scaffold with --path (auto-enriched) or set status: enriched after filling ## Контекст; see --schema`,
    });
  }

  const taskHeadSha = typeof frontmatter.headSha === 'string' ? frontmatter.headSha : undefined;
  if (planHeadSha && taskHeadSha !== planHeadSha) {
    errors.push({
      file: taskPath,
      error: `stale report: headSha ${taskHeadSha ?? 'missing'} does not match PLAN.md headSha ${planHeadSha}`,
    });
  }

  validateSectionFilled(taskPath, body, 'Контекст', errors);
  // #region START_VALIDATE_DYNAMIC — every injected DYN-* obligation must carry a verdict.
  if (stage === 'filled') {
    const dyn = extractSection(body, 'Динамические требования') ?? '';
    for (const line of dyn.split('\n')) {
      if (line.includes('[DYN-') && !/→\s*(?:✅|❗|➖)/.test(line)) {
        errors.push({
          file: taskPath,
          error: `dynamic requirement not answered: ${line.trim().slice(0, 100)}`,
        });
      }
    }
  }
  // #endregion END_VALIDATE_DYNAMIC
  if (stage === 'enriched' && requireWebResearch) {
    validateSectionFilled(taskPath, body, 'Веб-исследование', errors);
  }
  if (requireSpecification) {
    for (const heading of [
      'Спецификация поведения',
      'Граф сценариев',
      'Свойства системы',
      'Минимальное достаточное решение',
      'Архитектурные принципы и переиспользуемое',
      'Аудит спецификаций',
    ]) {
      validateSectionFilled(taskPath, body, heading, errors);
    }
    const graph = extractSection(body, 'Граф сценариев') ?? '';
    if (!hasClosedMermaidBlock(graph)) {
      errors.push({ file: taskPath, error: '## Граф сценариев must include a Mermaid graph' });
    }
  }
  if (stage === 'filled' || requireSpecification) {
    validateSectionFilled(taskPath, body, 'Находки', errors);
    validateSectionFilled(taskPath, body, 'Доказательства', errors);
    validateSectionFilled(taskPath, body, 'Вердикт', errors);
    validateDiscussionPointsSection(taskPath, body, errors);
    validateCandidatesTable(taskPath, body, errors, parseDiscussionPoints(body));
    const examples = extractSection(body, 'Примеры') ?? '';
    validateSectionFilled(taskPath, body, 'Примеры', errors);
    if (examples && !/^n\/a\b/i.test(examples)) {
      if (!hasRealCodeFence(examples)) {
        errors.push({
          file: taskPath,
          error: '## Примеры must contain a real code fence (not a diagram; or n/a — reason)',
        });
      }
      if (!hasRealCodeAnchor(examples)) {
        errors.push({
          file: taskPath,
          error: '## Примеры must anchor the code example with file.ext:line',
        });
      }
    }
  }
  if (stage === 'filled' && (track === 'architecture' || track === 'review')) {
    validateSectionFilled(taskPath, body, 'Дубли', errors);
    validateSectionFilled(taskPath, body, 'Обоснование объёма', errors);
  }
  if (stage === 'filled' && (track === 'architecture' || track === 'review')) {
    validateConformanceTable(taskPath, body, errors);
    validateSectionFilled(taskPath, body, 'Архитектурные тезисы', errors);
  }
  if (stage === 'filled' && (track === 'verification' || track === 'review')) {
    validateReachabilityTable(taskPath, body, errors, docsNodeIds);
    validateGapTable(taskPath, body, errors);
    validateRemovedTestsTable(taskPath, body, errors);
  }

  if (findUnclosedMermaidBlock(body)) {
    errors.push({ file: taskPath, error: 'unclosed mermaid block' });
  }
  if (hasUnclosedPlantUmlBlock(body)) {
    errors.push({ file: taskPath, error: 'unclosed plantuml block' });
  }

  pushStopWordErrors(taskPath, body, errors);
}

/**
 * @purpose Scan an artifact body for banned words and add file-scoped errors with a replacement hint.
 * @param path Artifact path for the error location.
 * @param text Artifact body (code fences / inline code skipped by findStopWords).
 * @param errors Accumulator, mutated in place.
 */
function pushStopWordErrors(path: string, text: string, errors: ValidateError[]): void {
  for (const hit of findStopWords(text)) {
    errors.push({
      file: path,
      error: `стоп-слово «${hit.word}» (${hit.why}) на строке ${hit.line} — замени на «${hit.use}»`,
    });
  }
}

/**
 * @purpose Deterministic schema gate over a scaffolded report dir: structure/dictionaries only,
 *   never text length or quality (that is the directives' job, per D57).
 * @invariant `PLAN.md specificationTrack: required` forces the spec gate at `filled` and via the flag.
 * @param dir Per-MR, per-head report directory to validate.
 * @param stage `enriched` gates dispatch (Context filled); `filled` gates synthesis (all sections).
 * @param [opts] `requireSpecification` — also gate `spec.task.md` (spec + graph) as a completed track.
 * @returns `{ ok: true }` or `{ ok: false, errors }` — one entry per violation, file-scoped.
 * @sideEffect Reads PLAN.md and every `tasks/*.task.md` file under `dir`.
 * @consumers inbox-review-plan.cmd `run`, ArtifactValidator (agent-inbox, TSK-113)
 */
export function validateReviewReports(
  dir: string,
  stage: 'enriched' | 'filled',
  opts?: { requireWebResearch?: boolean; requireSpecification?: boolean }
): { ok: true } | { ok: false; errors: ValidateError[] } {
  const errors: ValidateError[] = [];

  const planPath = join(dir, 'PLAN.md');
  if (!existsSync(planPath)) {
    return { ok: false, errors: [{ file: planPath, error: 'PLAN.md missing' }] };
  }
  const { frontmatter: planFrontmatter } = parseDocument(readFileSync(planPath, 'utf8'));
  const planHeadSha =
    typeof planFrontmatter.headSha === 'string' ? planFrontmatter.headSha : undefined;
  const requireSpecification =
    planFrontmatter.specificationTrack === 'required' &&
    (stage === 'filled' || opts?.requireSpecification === true);

  const tasksDir = join(dir, 'tasks');
  const taskFiles = existsSync(tasksDir)
    ? readdirSync(tasksDir)
        .filter((f) => f.endsWith('.task.md'))
        .map((f) => join(tasksDir, f))
    : [];

  if (taskFiles.length === 0) {
    errors.push({ file: tasksDir, error: 'no task files found' });
  }
  const specificationPath = join(tasksDir, 'spec.task.md');
  if (requireSpecification && !taskFiles.includes(specificationPath)) {
    errors.push({ file: tasksDir, error: 'spec.task.md missing (specification track required)' });
  }

  const docsNodeIds = existsSync(specificationPath)
    ? collectGraphNodeIds(parseDocument(readFileSync(specificationPath, 'utf8')).body)
    : new Set<string>();

  for (const taskPath of taskFiles) {
    validateTaskFile(
      taskPath,
      stage,
      planHeadSha,
      errors,
      opts?.requireWebResearch ?? false,
      requireSpecification && taskPath === specificationPath,
      docsNodeIds
    );
  }

  // #region START_VALIDATE_README_DIAGRAM — synthesis must carry a diagram, never just prose.
  // Comprehension is the reviewer's #1 challenge (Bacchelli & Bird 2013) — forces ≥1 diagram (D59).
  if (stage === 'filled') {
    const readmePath = join(dir, 'README.md');
    if (!existsSync(readmePath)) {
      errors.push({ file: readmePath, error: 'README.md missing (synthesis not written)' });
    } else {
      const readme = readFileSync(readmePath, 'utf8');
      if (findUnclosedMermaidBlock(readme)) {
        errors.push({ file: readmePath, error: 'unclosed mermaid block' });
      }
      if (!hasClosedMermaidBlock(readme) && extractPlantUmlBlocks(readme).length === 0) {
        errors.push({
          file: readmePath,
          error:
            'no diagram: README must contain ≥1 diagram block (```mermaid or ```plantuml; ## Архитектура — карта изменения, не проза; даже одна строка → минимальный граф)',
        });
      }
      if (hasUnclosedPlantUmlBlock(readme)) {
        errors.push({ file: readmePath, error: 'unclosed plantuml block' });
      }
      validateSectionFilled(readmePath, readme, 'API/DX', errors);
      const apiDx = extractSection(readme, 'API/DX') ?? '';
      if (apiDx && !/^n\/a\b/i.test(apiDx)) {
        if (!hasRealCodeFence(apiDx)) {
          errors.push({
            file: readmePath,
            error: '## API/DX must contain real «было/стало» code examples (or n/a — reason)',
          });
        }
        if (!hasBeforeAfter(apiDx)) {
          errors.push({
            file: readmePath,
            error: '## API/DX must label both «было» and «стало» invocation examples',
          });
        }
        if (!hasRealCodeAnchor(apiDx)) {
          errors.push({
            file: readmePath,
            error: '## API/DX examples must anchor real code with file.ext:line',
          });
        }
        if (!hasClosedMermaidBlock(apiDx) && extractPlantUmlBlocks(apiDx).length === 0) {
          errors.push({
            file: readmePath,
            error: '## API/DX must include the api-dx-diff diagram (```mermaid or ```plantuml)',
          });
        }
      }
      const arch = extractSection(readme, 'Архитектура') ?? '';
      if (!arch || /^<!--\s*FILL:/.test(arch)) {
        errors.push({ file: readmePath, error: '## Архитектура is empty (synthesis incomplete)' });
      } else if (
        !/^n\/a\b/i.test(arch) &&
        !hasClosedMermaidBlock(arch) &&
        extractPlantUmlBlocks(arch).length === 0
      ) {
        errors.push({
          file: readmePath,
          error:
            '## Архитектура must include a diagram (Mermaid/PlantUML: C4 L1–L4 / change map; text alone is not synthesis)',
        });
      }
      validateSectionFilled(readmePath, readme, 'Фактура MR', errors);
      validateSectionFilled(readmePath, readme, 'Поведение', errors);
      validateSectionFilled(readmePath, readme, 'Сценарии', errors);
      // #region START_VALIDATE_VISUAL_LADDER — every relational rung is a diagram or an explicit n/a.
      for (const [heading, hint] of [
        ['Поведение', 'sequenceDiagram or before→after'],
        ['Сценарии', 'use-case flowchart'],
      ] as const) {
        const body = extractSection(readme, heading) ?? '';
        if (
          body &&
          !/^n\/a\b/i.test(body) &&
          !hasClosedMermaidBlock(body) &&
          extractPlantUmlBlocks(body).length === 0
        ) {
          errors.push({
            file: readmePath,
            error: `## ${heading} must include a diagram (${hint}) or start with "n/a — <причина>" — prose alone is not a rung`,
          });
        }
      }
      // #endregion END_VALIDATE_VISUAL_LADDER
      validateSectionFilled(readmePath, readme, 'Рост радиуса', errors);
      validateDiscussionPointsSection(readmePath, readme, errors);
      validateSectionFilled(readmePath, readme, 'Исследование', errors);
      validateReadmeCandidates(readmePath, readme, errors);
      validateResearchReport(join(dir, 'research.md'), errors);
      pushStopWordErrors(readmePath, readme, errors);
    }
  }
  // #endregion END_VALIDATE_README_DIAGRAM

  return { ok: errors.length === 0, errors };
}

/** @purpose One deterministic quality check over a review report. */
export type QualityCheck = {
  /** @purpose Stable check id, e.g. `dyn-answered`. */
  id: string;
  /** @purpose Whether the check passed. */
  ok: boolean;
  /** @purpose Weight in the total score. */
  weight: number;
  /** @purpose Actionable hint shown when the check fails. */
  hint: string;
};

/** @purpose Deterministic review-quality assessment (score + what is missing). */
export type QualityResult = {
  /** @purpose Weighted completeness score, 0–100. */
  score: number;
  /** @purpose Per-check results with weights and hints. */
  checks: QualityCheck[];
  /** @purpose Failed checks as actionable hints. */
  missing: string[];
  /** @purpose Next-step suggestions (same as missing, kept explicit). */
  suggestions: string[];
  /** @purpose A blocker without proof — hard fail regardless of score. */
  hardFail: boolean;
};

/**
 * @purpose Assess how completely a review report is filled; the agent calls this before finishing.
 * @param dir Per-MR report dir (PLAN.md, tasks/*.task.md, README.md, optional context.json/discussions.json).
 * @returns Score 0–100, per-check results, missing hints and next-step suggestions.
 * @sideEffect Reads report files only; no writes.
 */
/**
 * @purpose Find newly exported symbols with no references outside their own file (orphans).
 * @param worktreePath Local worktree.
 * @param base Diff base SHA.
 * @returns Up to 8 orphan symbols (definition-only, no import/use) as reachability signals.
 */
function detectOrphanSymbols(
  worktreePath: string,
  base: string
): Array<{ symbol: string; file: string; line: number }> {
  try {
    const diff = execFileSync('git', ['-C', worktreePath, 'diff', '-U0', `${base}..HEAD`], {
      encoding: 'utf8',
    });
    let cur = '';
    let newLine = 0;
    const added: Array<{ file: string; line: number; text: string }> = [];
    for (const line of diff.split('\n')) {
      const m = /^\+\+\+ b\/(.+)$/.exec(line);
      if (m) {
        cur = m[1];
        continue;
      }
      const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (h) {
        newLine = Number(h[1]);
        continue;
      }
      if (!cur) continue;
      if (line.startsWith('+') && !line.startsWith('+++')) {
        added.push({ file: cur, line: newLine, text: line.slice(1) });
        newLine++;
      } else if (!line.startsWith('-') && !line.startsWith('\\')) {
        newLine++;
      }
    }
    const exp =
      /export\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|interface|type)\s+([A-Za-z_$][\w$]*)/;
    const syms = new Map<string, { file: string; line: number }>();
    for (const a of added) {
      const m = exp.exec(a.text);
      if (m && m[1].length >= 6 && !syms.has(m[1])) syms.set(m[1], { file: a.file, line: a.line });
    }
    const out: Array<{ symbol: string; file: string; line: number }> = [];
    for (const [symbol, loc] of [...syms.entries()].slice(0, 8)) {
      let refs = 0;
      try {
        const g = execFileSync('git', ['-C', worktreePath, 'grep', '-n', '--', symbol], {
          encoding: 'utf8',
        });
        const defPrefix = `${loc.file}:${loc.line}:`;
        refs = g.split('\n').filter((l) => l && !l.startsWith(defPrefix)).length;
      } catch {
        refs = 0;
      }
      if (refs === 0) out.push({ symbol, ...loc });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * @purpose Assess how completely a review report is filled; the agent calls this before finishing.
 * @param dir Per-MR report dir.
 * @returns Score, checks, missing hints and suggestions.
 * @sideEffect Reads report files only; no writes.
 */
export function assessReviewQuality(dir: string): QualityResult {
  const checks: QualityCheck[] = [];
  const tasksDir = join(dir, 'tasks');
  const taskFiles = existsSync(tasksDir)
    ? readdirSync(tasksDir)
        .filter((f) => f.endsWith('.task.md'))
        .map((f) => join(tasksDir, f))
    : [];
  const bodies = taskFiles.map((p) => readFileSync(p, 'utf8'));
  const readmePath = join(dir, 'README.md');
  const readme = existsSync(readmePath) ? readFileSync(readmePath, 'utf8') : '';
  const researchPath = join(dir, 'research.md');
  const researchText = existsSync(researchPath) ? readFileSync(researchPath, 'utf8') : '';
  const contextPath = join(dir, 'context.json');
  let contextData: Record<string, unknown> | null = null;
  if (existsSync(contextPath)) {
    try {
      contextData = JSON.parse(readFileSync(contextPath, 'utf8')) as Record<string, unknown>;
    } catch {
      contextData = null;
    }
  }
  const deltaTaskFiles = taskFiles.filter((p) =>
    /(?:^|\/)(?:delta|round|update)[^/]*\.task\.md$/i.test(p)
  );
  const worktreePath =
    typeof (contextData?.worktree as Record<string, unknown> | undefined)?.path === 'string'
      ? ((contextData!.worktree as Record<string, unknown>).path as string)
      : '';
  const lastReviewedHeadSha =
    typeof contextData?.lastReviewedHeadSha === 'string' ? contextData.lastReviewedHeadSha : '';
  const contextHeadChanged = contextData?.headChanged as { kind?: string } | undefined;
  const deltaMode =
    Boolean(lastReviewedHeadSha && contextHeadChanged?.kind === 'fast_forward') &&
    (deltaTaskFiles.length > 0 || /^##\s+(?:Дельта|Обновление)(?=[\s-]|$)/im.test(readme));
  let deltaChanged: string[] | null = null;
  let deltaCodePlus = 0;
  let deltaTestsPlus = 0;
  if (deltaMode && worktreePath && lastReviewedHeadSha) {
    try {
      const ns = execFileSync(
        'git',
        ['-C', worktreePath, 'diff', '--name-status', `${lastReviewedHeadSha}..HEAD`],
        { encoding: 'utf8', stdio: 'pipe' }
      ) as string;
      deltaChanged = ns
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const parts = line.split('\t');
          return parts[parts.length - 1] ?? '';
        })
        .filter(Boolean);
      const numstat = execFileSync(
        'git',
        ['-C', worktreePath, 'diff', '--numstat', `${lastReviewedHeadSha}..HEAD`],
        { encoding: 'utf8', stdio: 'pipe' }
      ) as string;
      for (const line of numstat.split('\n').filter(Boolean)) {
        const parts = line.split('\t');
        const plus = Number(parts[0]) || 0;
        const path = parts[parts.length - 1] ?? '';
        const isTest = /(?:\.test\.|\.spec\.|__tests__|\/tests?\/)/.test(path);
        const isCode =
          /\.(?:ts|tsx|js|jsx|mjs|cjs|svelte|vue|py|go|rs|java|kt|kts|c|cc|cpp|h|hpp|cs|swift|scala)$/.test(
            path
          ) && !isTest;
        if (isTest) deltaTestsPlus += plus;
        else if (isCode) deltaCodePlus += plus;
      }
    } catch {
      deltaChanged = null;
    }
  }

  const filled =
    bodies.length > 0 &&
    taskFiles.every(
      (p, i) =>
        /status:\s*filled/.test(bodies[i]!) ||
        (deltaMode &&
          deltaTaskFiles.includes(p) &&
          !/status:/.test(bodies[i]!) &&
          (bodies[i] ?? '').trim().length >= 60)
    );
  checks.push({
    id: 'tasks-filled',
    ok: filled,
    weight: 3,
    hint: 'task-файлы не filled — прогони треки до конца',
  });

  const dynBad = bodies.some((b) =>
    b.split('\n').some((l) => l.includes('[DYN-') && !/→\s*(?:✅|❗|➖)/.test(l))
  );
  checks.push({
    id: 'dyn-answered',
    ok: !dynBad,
    weight: 3,
    hint: 'есть неотвеченные [DYN-*] — дай ✅/❗/➖',
  });

  const section = (name: string) => (extractSection(readme, name) ?? '').trim();
  const filledSection = (name: string) => {
    const s = section(name);
    return s.length > 0 && !s.startsWith('<!-- FILL');
  };
  const pointsFilled = (text: string) => {
    const s = (extractSection(text, 'Точки обсуждения') ?? '').trim();
    return s.length > 0 && !s.startsWith('<!-- FILL');
  };
  const gateBodies =
    deltaMode && deltaTaskFiles.length > 0
      ? deltaTaskFiles.map((p) => readFileSync(p, 'utf8'))
      : bodies;
  checks.push({
    id: 'discussion-gate',
    ok:
      gateBodies.length > 0 &&
      gateBodies.every(pointsFilled) &&
      (deltaMode || filledSection('Фактура MR')) &&
      filledSection('Точки обсуждения') &&
      filledSection('Решения обсуждения'),
    weight: 3,
    hint: 'обсуждение: заполни «Фактура MR» (в full-режиме), «Точки обсуждения» в task/README и «Решения обсуждения» (или n/a — причина)',
  });

  const researchFilled = (name: string) => {
    const s = (extractSection(researchText, name) ?? '').trim();
    return s.length > 0 && !s.startsWith('<!-- FILL');
  };
  const researchErrors: ValidateError[] = [];
  if (researchText.length > 0) validateResearchReport(researchPath, researchErrors);
  const legacyResearch =
    deltaMode &&
    /^##\s+T-\d+\b/m.test(researchText) &&
    !extractSection(researchText, 'Темы ресерча') &&
    !/<!--\s*FILL/i.test(researchText) &&
    researchText.trim().length >= 200;
  checks.push({
    id: 'research-gate',
    ok:
      researchText.length > 0 &&
      (legacyResearch ||
        (['Фактура MR', 'База знаний', 'Темы ресерча', 'Решение оператора', 'Результаты'].every(
          researchFilled
        ) &&
          filledSection('Исследование') &&
          researchErrors.length === 0)),
    weight: 3,
    hint: 'research.md: заполни секции по схеме (или n/a — причина), для selected-тем — все поля ### T-NN с объёмом и источниками; гейт: --scaffold-research + --validate / --validate-topic',
  });

  const ladder =
    (filledSection('Обзор') || filledSection('Карта изменения')) &&
    filledSection('Архитектура') &&
    filledSection('Поведение') &&
    filledSection('Сценарии');
  checks.push({
    id: 'ladder',
    ok: ladder,
    weight: 3,
    hint: 'README: нужна карта изменения/Обзор + C4 + поведение + сценарии',
  });

  const checksLine = readme.split('\n').find((l) => l.includes('**Проверки:**')) ?? '';
  const gauges =
    ['🚦', '🔁', '🧪'].every((g) => checksLine.includes(g)) &&
    (checksLine.includes('🔀') || /конфликт/i.test(checksLine));
  checks.push({
    id: 'checks-line',
    ok: gauges,
    weight: 2,
    hint: '**Проверки:** должен нести 🚦🔀🔁🧪',
  });

  const doneLine = /\*\*DONE:\*\*/.test(readme);
  const doneStateLine = readme.split('\n').find((l) => l.includes('**DONE:**')) ?? '';
  const doneExplicit = /^\s*\*\*DONE:\*\*\s*(?:✅\s*ГОТОВО|⏳\s*ЖД[ЕЁ]Т|🔴\s*ОСТАЛОСЬ)/.test(
    doneStateLine
  );
  checks.push({
    id: 'done-line',
    ok: doneLine && doneExplicit,
    weight: 2,
    hint: '**DONE:** должен начинаться с явного статуса: ✅ ГОТОВО / ⏳ ЖДЁТ … / 🔴 ОСТАЛОСЬ …',
  });

  const cand = extractSection(readme, 'Кандидаты') ?? '';
  const rows = candidateRowsFromSection(cand);
  const readmePoints = parseDiscussionPoints(readme);
  const proofOk = rows.every(
    (r) =>
      candidateRowHasProof(r) &&
      (deltaMode ||
        !candidateRowNeedsResolvedPoint(r) ||
        candidateRowLinkedToResolvedPoint(r, readmePoints))
  );
  checks.push({
    id: 'candidates-proof',
    ok: proofOk,
    weight: 3,
    hint: 'у каждого кандидата нужен proof (proven|plausible); plausible/arch-suspect/undecided — со ссылкой на resolved/converted H/Q-ID',
  });

  let threadsOk = true;
  let threadsHint = '';
  const discPath = join(dir, 'discussions.json');
  if (existsSync(discPath)) {
    try {
      const myLogin = typeof contextData?.myLogin === 'string' ? contextData.myLogin : 'k.lebedev';
      const mrAuthor = typeof contextData?.author === 'string' ? contextData.author : '';
      const discs = JSON.parse(readFileSync(discPath, 'utf8')) as Array<Record<string, unknown>>;
      const unanswered = discs.filter((d) => {
        if (d.resolved === true) return false;
        const notes = ((d.notes as Array<Record<string, unknown>>) ?? []).filter((n) => {
          if (n.system === true || /changed this line/i.test(String(n.body ?? ''))) return false;
          const body = String(n.body ?? '').trim();
          const username = String(
            (n.username as string) ??
              (n.author as { username?: string } | undefined)?.username ??
              ''
          );
          if (!/\n/.test(body) && /^\/[a-z0-9_-]+$/i.test(body)) return false;
          if (/^svc-|bot(?:\d|$)/i.test(username)) return false;
          return true;
        });
        if (notes.length === 0) return false;
        const authors = notes.map((n) =>
          String(
            (n.username as string) ??
              (n.author as { username?: string } | undefined)?.username ??
              ''
          )
        );
        if (authors.includes(myLogin)) return false;
        const mentionsMe =
          myLogin.length > 0 && notes.some((n) => String(n.body ?? '').includes(`@${myLogin}`));
        const firstAuthor = authors[0] ?? '';
        if (mrAuthor && !mentionsMe && firstAuthor !== mrAuthor) return false;
        return true;
      });
      threadsOk = unanswered.length === 0;
      threadsHint = threadsOk
        ? ''
        : `не отвечено в тредах: ${unanswered.length} — ответь или объясни`;
    } catch {
      /* ignore malformed discussions */
    }
  }
  checks.push({
    id: 'threads-answered',
    ok: threadsOk,
    weight: 3,
    hint: threadsHint || 'треды: все, где нужен мой ответ, отвечены',
  });

  const allTaskBodies = new Map(taskFiles.map((p) => [p, readFileSync(p, 'utf8')]));
  const logicLike = taskFiles.filter((p) => {
    if (/(?:^|\/)logic\.task\.md$/.test(p)) return true;
    if (!/(?:^|\/)review\.task\.md$/.test(p)) return false;
    const b = allTaskBodies.get(p) ?? '';
    return /^##\s+(?:Дубли|Обоснование объёма)(?=\s|$)/m.test(b);
  });
  const dupOk = logicLike.every((p) => {
    const b = readFileSync(p, 'utf8');
    const d = (extractSection(b, 'Дубли') ?? '').trim();
    const s = (extractSection(b, 'Обоснование объёма') ?? '').trim();
    return d.length > 0 && s.length > 0 && !d.startsWith('<!-- FILL') && !s.startsWith('<!-- FILL');
  });
  if (logicLike.length > 0)
    checks.push({
      id: 'dup-sloc',
      ok: dupOk,
      weight: 2,
      hint: 'logic: заполни «Дубли» и «Обоснование объёма»',
    });

  const testLike = taskFiles.filter((p) => {
    if (/(?:^|\/)verification\.task\.md$/.test(p)) return true;
    if (!/(?:^|\/)review\.task\.md$/.test(p)) return false;
    const b = allTaskBodies.get(p) ?? '';
    return /^##\s+Достижимость тестов(?=\s|$)/m.test(b);
  });
  const reachOk = testLike.every((p) => {
    const t = (extractSection(readFileSync(p, 'utf8'), 'Достижимость тестов') ?? '').trim();
    return t.length > 0 && !t.startsWith('<!-- FILL');
  });
  if (testLike.length > 0)
    checks.push({
      id: 'tests-reachability',
      ok: reachOk,
      weight: 2,
      hint: 'tests: заполни «Достижимость тестов»',
    });

  // #region START_QUALITY_EVIDENCE — reviewed head must be named; candidates need file:line anchors.
  let headOk = true;
  const ctxPathForHead = join(dir, 'context.json');
  if (existsSync(ctxPathForHead)) {
    try {
      const ctx = JSON.parse(readFileSync(ctxPathForHead, 'utf8')) as {
        worktree?: { diffRefs?: { head_sha?: string } };
      };
      const sha = ctx.worktree?.diffRefs?.head_sha;
      if (sha) headOk = readme.includes(sha) || readme.includes(sha.slice(0, 7));
    } catch {
      /* ignore malformed context */
    }
  }
  checks.push({
    id: 'head-sha',
    ok: headOk,
    weight: 3,
    hint: 'README: укажи reviewed head <sha> (diffRefs.head_sha)',
  });

  // `.mjs`/`.cjs` count too — their findings still carry a file+line anchor.
  const anchorOk = rows.every(
    (r) => /\.(?:[mc]?[jt]sx?|svelte|css|md|json)\b/.test(r) && /\d/.test(r)
  );
  checks.push({
    id: 'code-anchor',
    ok: anchorOk,
    weight: 2,
    hint: 'у каждого кандидата — путь файла и строка (file#L)',
  });

  const hardUnproven = rows.filter((r) => /blocker/i.test(r) && !/proven/i.test(r));
  const hardFail = hardUnproven.length > 0;
  if (hardFail)
    checks.push({
      id: 'blocker-proven',
      ok: false,
      weight: 5,
      hint: 'blocker без proven — понизь severity или докажи',
    });
  // #endregion END_QUALITY_EVIDENCE

  // #region START_QUALITY_CLAIMS — claim-vs-evidence checks (specs/tests/real e2e).
  let changed: string[] = [];
  let cats: Record<string, { plus?: number }> = {};
  let filesCount = 0;
  const ctxFilesPath = join(dir, 'context.json');
  if (existsSync(ctxFilesPath)) {
    try {
      const c = JSON.parse(readFileSync(ctxFilesPath, 'utf8')) as {
        changeset?: {
          files?: Array<{ path?: string } | string>;
          byCategory?: Record<string, { plus?: number }>;
        };
      };
      changed = (c.changeset?.files ?? [])
        .map((f) => (typeof f === 'string' ? f : f.path))
        .filter((x): x is string => Boolean(x));
      cats = c.changeset?.byCategory ?? {};
      filesCount = (c.changeset?.files ?? []).length;
    } catch {
      /* ignore */
    }
  }
  const allText = readme + '\n' + bodies.join('\n');
  if (changed.some((p) => /(?:^|\/)specs\//.test(p))) {
    const okSpec =
      /drift|under-spec|недоспек|\(ok\)|спека\s*=\s*код|\b(?:consistent|stale|contradiction|duplicate|obsolete-remnant|unachievable|missing-removal)\b/i.test(
        allText
      );
    checks.push({
      id: 'spec-verdict',
      ok: okSpec,
      weight: 3,
      hint: 'specs изменены — укажи вердикт аудита (consistent|stale|contradiction|... либо drift/ok)',
    });
  }
  if (changed.some((p) => /(?:\.test\.|\.spec\.|__tests__)/.test(p))) {
    const okRed = /\bRED\b|падал|failed\s+before|fails?\s+before/i.test(allText);
    checks.push({
      id: 'test-red-proof',
      ok: okRed,
      weight: 2,
      hint: 'тесты изменены — укажи RED (падал до фикса)',
    });
  }
  if (/e2e\s*\(real\)|real-only|live-кейс/i.test(allText)) {
    const okReal = /https?:\/\/|job\s*id|pipeline|trace/i.test(allText);
    checks.push({
      id: 'real-run-proof',
      ok: okReal,
      weight: 3,
      hint: 'заявлен real e2e — приложи job/trace',
    });
  }
  // #endregion END_QUALITY_CLAIMS

  // #region START_QUALITY_BLOAT_REACH — scope/code/test bloat + result reachability.
  const codePlus = cats.code?.plus ?? 0;
  const testsPlus = cats.tests?.plus ?? 0;
  const effectiveCodePlus = deltaChanged !== null ? deltaCodePlus : codePlus;
  const effectiveTestsPlus = deltaChanged !== null ? deltaTestsPlus : testsPlus;
  const logicBodies = logicLike.map((p) => allTaskBodies.get(p) ?? '');
  const justification = logicBodies
    .map((b) => (extractSection(b, 'Обоснование объёма') ?? '').trim())
    .join('\n')
    .trim();
  const justificationOk =
    justification.length > 0 &&
    !justification.startsWith('<!-- FILL') &&
    !/^n\/a/i.test(justification);
  if (effectiveCodePlus > 1200) {
    checks.push({
      id: 'code-bloat',
      ok: justificationOk,
      weight: 3,
      hint: `код +${effectiveCodePlus} — обоснуй объём (reachable-узел/декомпозиция), иначе раздутие`,
    });
  }
  if (effectiveTestsPlus > 400 && effectiveTestsPlus > effectiveCodePlus * 2) {
    checks.push({
      id: 'test-bloat',
      ok: justificationOk,
      weight: 2,
      hint: `тесты +${effectiveTestsPlus} > кода +${effectiveCodePlus}×2 — проверь дублирование сценариев/сетапа`,
    });
  }
  const effectiveChanged =
    deltaMode && deltaChanged && deltaChanged.length > 0 ? deltaChanged : changed;
  const effectiveFilesCount =
    deltaMode && deltaChanged && deltaChanged.length > 0 ? deltaChanged.length : filesCount;
  const topDirs = new Set(effectiveChanged.map((p) => p.split('/')[0]));
  if (effectiveFilesCount > 50 || topDirs.size > 5) {
    checks.push({
      id: 'scope-bloat',
      ok: false,
      weight: 2,
      hint: `${effectiveFilesCount} файлов / ${topDirs.size} верхних директорий — проверь, не раздут ли скоуп`,
    });
  }
  const testBodies = testLike.map((p) => allTaskBodies.get(p) ?? '');
  const reach = testBodies
    .map((b) => (extractSection(b, 'Достижимость тестов') ?? '').trim())
    .join('\n');
  if (testBodies.length > 0) {
    const reachFilled = reach.length > 0 && !reach.startsWith('<!-- FILL');
    const syntheticRows = testBodies.flatMap((body) => {
      const sec = extractSection(body, 'Достижимость тестов') ?? '';
      return sec
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.startsWith('|'))
        .filter((row) => {
          const cells = row
            .split('|')
            .slice(1, -1)
            .map((c) => c.trim().toLowerCase());
          return cells.some((c) => c === 'synthetic' || c.startsWith('синтет'));
        });
    });
    const hasTestFinding = taskFiles.some((p) => /\|\s*TEST\s*\|/.test(readFileSync(p, 'utf8')));
    checks.push({
      id: 'reachability',
      ok: reachFilled && (syntheticRows.length === 0 || hasTestFinding),
      weight: 3,
      hint: 'достижимость: synthetic-строка без TEST-находки или пусто → находка',
    });
  }
  // #endregion END_QUALITY_BLOAT_REACH

  // #region START_QUALITY_SCOPE — Jira task consulted; every new entity has a YAGNI verdict.
  let jiraRefs = { keys: [] as string[], ambiguous: [] as string[], urls: [] as string[] };
  const ctxPathScope = join(dir, 'context.json');
  if (existsSync(ctxPathScope)) {
    try {
      const ctx = JSON.parse(readFileSync(ctxPathScope, 'utf8')) as {
        title?: string;
        description?: string;
      };
      jiraRefs = detectJiraRefs(`${ctx.title ?? ''}\n${ctx.description ?? ''}`);
    } catch {
      /* ignore malformed context */
    }
  }
  if (jiraRefs.keys.length > 0 || jiraRefs.urls.length > 0) {
    const jiraText = bodies
      .map((b) => (extractSection(b, 'Jira') ?? '').trim())
      .filter(Boolean)
      .join('\n');
    const jiraOk =
      jiraText.length > 80 &&
      !jiraText.startsWith('<!-- FILL') &&
      jiraRefs.keys.some((k) => jiraText.includes(k));
    checks.push({
      id: 'jira-scope',
      ok: jiraOk,
      weight: 3,
      hint: `Jira ${jiraRefs.keys.join(', ')}: получи задачу (jira issue view) и оцени закрытие / радиус / упущенное`,
    });
  }
  const yagniRows = bodies.flatMap((b) => parseYagniVerdicts(b));
  if (yagniRows.length > 0) {
    const candText = `${rows.join('\n')}\n${extractSection(readme, 'Кандидаты') ?? ''}`;
    const unresolved = yagniRows.filter((r) => !/^(used|justified|abstract)$/.test(r.verdict));
    const mentions = (sym: string) =>
      new RegExp(`(^|[^\\w$])${sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\w$]|$)`).test(
        candText
      );
    const abstractNoFinding = yagniRows.filter(
      (r) => r.verdict === 'abstract' && !mentions(r.symbol)
    );
    checks.push({
      id: 'yagni',
      ok: unresolved.length === 0 && abstractNoFinding.length === 0,
      weight: 3,
      hint:
        unresolved.length > 0
          ? `YAGNI без вердикта: ${unresolved.map((r) => r.symbol).join(', ')} (used|justified|abstract)`
          : `YAGNI abstract без находки: ${abstractNoFinding.map((r) => r.symbol).join(', ')}`,
    });
  }
  // #endregion END_QUALITY_SCOPE

  const totalW = checks.reduce((a, c) => a + c.weight, 0);
  const gotW = checks.reduce((a, c) => a + (c.ok ? c.weight : 0), 0);
  const baseScore = totalW ? Math.round((gotW / totalW) * 100) : 0;
  const score = hardFail ? 0 : baseScore;
  const missing = checks.filter((c) => !c.ok).map((c) => `${c.id}: ${c.hint}`);
  return { score, checks, missing, suggestions: missing, hardFail };
}

/** @purpose One discussion thread recorded in the review state. */
export type ReviewStateThread = {
  /** @purpose Full discussion id. */
  id: string;
  /** @purpose Short id (first 8 chars). */
  shortId: string;
  /** @purpose Whether resolved on the VCS. */
  resolved: boolean;
  /** @purpose First human author username. */
  author?: string;
  /** @purpose File the thread is attached to. */
  file?: string;
  /** @purpose Line the thread is attached to. */
  line?: number;
};

/** @purpose One candidate finding recorded from the task files. */
export type ReviewStateFinding = {
  /** @purpose Finding id (e.g. F1 / C1). */
  id: string;
  /** @purpose File. */
  file: string;
  /** @purpose Line(s). */
  line: string;
  /** @purpose Problem text (for text-overlap matching in benchmarks). */
  problem: string;
  /** @purpose Axis. */
  axis: string;
  /** @purpose Severity. */
  severity: string;
  /** @purpose Proof verdict. */
  proof: string;
};

/** @purpose Structured per-MR review state (machine source; HISTORY stays the append-only log). */
export type ReviewState = {
  /** @purpose MR ref. */
  ref: string;
  /** @purpose Role. */
  myRole?: string;
  /** @purpose Reviewed head SHA. */
  reviewedHeadSha?: string;
  /** @purpose ISO timestamp. */
  updatedAt: string;
  /** @purpose Head-change kind from inbox-context. */
  headChanged?: unknown;
  /** @purpose Threads snapshot. */
  threads: ReviewStateThread[];
  /** @purpose Findings snapshot. */
  findings: ReviewStateFinding[];
  /** @purpose DYN obligations: total and answered. */
  dyn: { total: number; answered: number };
};

/**
 * @purpose Build a structured review state from report files (context/discussions/tasks).
 * @param dir Per-MR report dir.
 * @returns Machine-readable state; best-effort (missing files yield empty sections).
 * @sideEffect Reads report files only; no writes.
 */
export function buildReviewState(dir: string): ReviewState {
  const state: ReviewState = {
    ref: '',
    updatedAt: new Date().toISOString(),
    threads: [],
    findings: [],
    dyn: { total: 0, answered: 0 },
  };
  const ctxPath = join(dir, 'context.json');
  if (existsSync(ctxPath)) {
    try {
      const ctx = JSON.parse(readFileSync(ctxPath, 'utf8')) as {
        ref?: string;
        myRole?: string;
        headChanged?: unknown;
        worktree?: { diffRefs?: { head_sha?: string } };
      };
      state.ref = ctx.ref ?? '';
      state.myRole = ctx.myRole;
      state.reviewedHeadSha = ctx.worktree?.diffRefs?.head_sha;
      state.headChanged = ctx.headChanged;
    } catch {
      /* ignore malformed context */
    }
  }
  const discPath = join(dir, 'discussions.json');
  if (existsSync(discPath)) {
    try {
      const discs = JSON.parse(readFileSync(discPath, 'utf8')) as Array<Record<string, unknown>>;
      state.threads = discs.map((d) => {
        const notes = ((d.notes as Array<Record<string, unknown>>) ?? []).filter(
          (n) => n.system !== true && !/changed this line/i.test(String(n.body ?? ''))
        );
        const first = notes[0] ?? {};
        const author =
          (first.username as string) ??
          (first.author as { username?: string } | undefined)?.username;
        return {
          id: String(d.id ?? ''),
          shortId: String(d.id ?? '').slice(0, 8),
          resolved: d.resolved === true,
          author,
          file: first.file as string | undefined,
          line: first.line as number | undefined,
        };
      });
    } catch {
      /* ignore malformed discussions */
    }
  }
  const tasksDir = join(dir, 'tasks');
  if (existsSync(tasksDir)) {
    for (const f of readdirSync(tasksDir).filter((x) => x.endsWith('.task.md'))) {
      const body = readFileSync(join(tasksDir, f), 'utf8');
      const cand = extractSection(body, 'Кандидаты') ?? '';
      for (const line of cand.split('\n')) {
        if (!/^\|/.test(line.trim())) continue;
        if (/^\|\s*-/.test(line.trim()) || /\bID\s*\|\s*Файл/.test(line)) continue;
        const cells = line.split('|').map((c) => c.trim());
        const files = (cells[2] ?? '')
          .split(';')
          .map((x) => x.trim())
          .filter(Boolean);
        const lines = (cells[3] ?? '').split(';').map((x) => x.trim());
        const fileList = files.length > 0 ? files : [''];
        fileList.forEach((file, idx) =>
          state.findings.push({
            id: cells[1] ?? '',
            file,
            line: lines[idx] ?? lines[0] ?? '',
            problem: cells[4] ?? '',
            axis: cells[5] ?? '',
            severity: cells[7] ?? '',
            proof: cells[10] ?? '',
          })
        );
      }
      for (const line of body.split('\n')) {
        if (line.includes('[DYN-')) {
          state.dyn.total++;
          if (/→\s*(?:✅|❗|➖)/.test(line)) state.dyn.answered++;
        }
      }
    }
  }
  return state;
}

// #endregion END_VALIDATE

// #region START_VALIDATE_DESCRIPTION — durable MR description contract (author-handoff IX_DescriptionRewrite)
const DESCRIPTION_FORBIDDEN: Array<{ re: RegExp; why: string }> = [
  { re: /(?:^|\n)\s*(?:\*\*)?Состояние(?:\*\*)?:\s*/i, why: "live-UI state line 'Состояние:'" },
  { re: /(?:^|\n)\s*(?:\*\*)?Проверки(?:\*\*)?:\s*/i, why: "live-UI checks line 'Проверки:'" },
  { re: /(?:^|\n)\s*проверки:\s*(?:успешно|идут|упало|нет|да)/i, why: 'live pipeline status' },
  { re: /\bpipeline\s*#?\d+/i, why: 'pipeline id' },
  { re: /(?<![\p{L}\p{N}_])пайплайн\s*#?\d+/iu, why: 'pipeline id' },
  { re: /pipelines\/\d+/i, why: 'pipeline link/id' },
  {
    re: /\bpipeline\s*[:—-]\s*(?:passed|failed|running|success|успешно|упало|идут)/i,
    why: 'live pipeline status',
  },
  {
    re: /(?<![\p{L}\p{N}_])пайплайн\s*[:—-]\s*(?:passed|failed|running|успешно|упало|идут)/iu,
    why: 'live pipeline status',
  },
  { re: /(?:^|\n)\s*согласование:\s*/i, why: 'live approvals state' },
  { re: /(?:^|\n)\s*конфликты:\s*(?:нет|есть)/i, why: 'live conflicts state' },
  {
    re: /(?<![\p{L}\p{N}_])(?:approvals?|апрувы?)\s*[:—-]\s*\d+/iu,
    why: 'live approvals count',
  },
  {
    re: /(?<![\p{L}\p{N}_])\d+\s+(?:файл(?:ов|а)?\s+изменен\p{L}*|коммит(?:ов|а)?|тест(?:ов|а)?)(?![\p{L}\p{N}_])/iu,
    why: 'live UI count (files/commits/tests)',
  },
  { re: /\+\d+\s*[/,−-]\s*[−-]?\d+/, why: 'static diffstat (+N/−M)' },
  { re: /\bchange\s+id\b/i, why: 'change id' },
  { re: /\bhead\s+sha\b/i, why: 'live head SHA' },
  { re: /\bhead\s+[0-9a-f]{7,40}\b/i, why: 'live head SHA' },
];

/**
 * @purpose Validate one durable MR description body: structure + absence of live-UI data.
 * @param body MR description markdown body.
 * @returns List of validation errors; empty when the description is valid.
 */
export function validateDescriptionBody(body: string): string[] {
  const errors: string[] = [];
  const required: Array<{ name: string; aliases: string[]; allowNa: boolean }> = [
    { name: 'Суть', aliases: ['Суть', 'TL;DR'], allowNa: false },
    { name: 'Поведение', aliases: ['Поведение'], allowNa: false },
    { name: 'Решения', aliases: ['Решения'], allowNa: false },
    { name: 'Ограничения и риски', aliases: ['Ограничения и риски'], allowNa: false },
    { name: 'Метрики и инсайды', aliases: ['Метрики и инсайды'], allowNa: true },
    { name: 'Открытые вопросы', aliases: ['Открытые вопросы'], allowNa: true },
    { name: 'API/DX', aliases: ['API/DX'], allowNa: true },
  ];
  for (const req of required) {
    const sec = req.aliases.map((a) => extractSection(body, a)).find((v) => v !== null) ?? null;
    if (sec === null) {
      errors.push(`missing description section: ## ${req.name}`);
      continue;
    }
    if (!sec || /^<!--\s*FILL:/.test(sec)) {
      errors.push(`description section ## ${req.name} is empty`);
    } else if (/^n\/a\b/i.test(sec)) {
      if (!req.allowNa)
        errors.push(`description section ## ${req.name} cannot be n/a — fill real content`);
      else if (!/^n\/a\s*[—-]\s*\S/i.test(sec))
        errors.push(`description section ## ${req.name} has n/a without a reason`);
    }
  }
  const apiDx = extractSection(body, 'API/DX') ?? '';
  if (apiDx && !/^n\/a\b/i.test(apiDx)) {
    if (!hasRealCodeFence(apiDx)) {
      errors.push('## API/DX must contain real «было/стало» code examples (or n/a — reason)');
    }
    if (!hasBeforeAfter(apiDx)) {
      errors.push('## API/DX must label both «было» and «стало» invocation examples');
    }
    if (!hasRealCodeAnchor(apiDx)) {
      errors.push('## API/DX examples must anchor real code with file.ext:line');
    }
    if (!hasClosedMermaidBlock(apiDx) && extractPlantUmlBlocks(apiDx).length === 0) {
      errors.push('## API/DX must include the api-dx-diff diagram (```mermaid or ```plantuml)');
    }
  }
  if (hasUnclosedPlantUmlBlock(body)) errors.push('unclosed plantuml block');
  if (findUnclosedMermaidBlock(body)) errors.push('unclosed mermaid block');
  for (const rule of DESCRIPTION_FORBIDDEN) {
    if (rule.re.test(body)) errors.push(`forbidden live-UI data: ${rule.why}`);
  }
  return errors;
}

const DESCRIPTION_TITLE_FORBIDDEN: Array<{ re: RegExp; why: string }> = [
  { re: /(?:\*\*)?(?:Состояние|Проверки)(?:\*\*)?\s*:/i, why: 'live-UI state/checks line' },
  {
    re: /(?<![\p{L}\p{N}_])(?:pipeline|пайплайн)\s*#?\d+/iu,
    why: 'pipeline id',
  },
  {
    re: /(?<![\p{L}\p{N}_])(?:pipeline|пайплайн)\s*[:—-]\s*(?:passed|failed|running|success|успешно|упало|идут)/iu,
    why: 'live pipeline status',
  },
  { re: /\bpipelines\/\d+/i, why: 'pipeline link/id' },
  {
    re: /(?<![\p{L}\p{N}_])(?:approvals?|апрувы?)\s*[:—-]\s*\d+/iu,
    why: 'live approvals count',
  },
  {
    re: /(?<![\p{L}\p{N}_])\d+\s+(?:файл(?:ов|а)?\s+изменен\p{L}*|коммит(?:ов|а)?|тест(?:ов|а)?)(?![\p{L}\p{N}_])/iu,
    why: 'live UI count (files/commits/tests)',
  },
  { re: /\+\d+\s*[/,−-]\s*[−-]?\d+/, why: 'static diffstat (+N/−M)' },
  { re: /\bchange\s+id\b/i, why: 'change id' },
  { re: /\bhead\s+sha\b/i, why: 'live head SHA' },
  { re: /\bhead\s+[0-9a-f]{7,40}\b/i, why: 'live head SHA' },
];

/**
 * @purpose Validate actualized MR title: clear what+why, linked Jira key, no commit-copy/live data.
 * @param title Proposed MR title.
 * @param [jiraKeys] Linked Jira keys that must be present in the title.
 * @returns List of validation errors; empty when the title is valid.
 */
export function validateDescriptionTitle(title: string, jiraKeys: string[] = []): string[] {
  const errors: string[] = [];
  const clean = title.trim();
  if (!clean) return ['MR title is required'];
  if (/\r|\n/.test(clean)) errors.push('MR title must be a single line');
  const withoutKey = clean
    .replace(/^\s*[A-Z][A-Z0-9]+-\d+\s*[:—–-]?\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (withoutKey.length < 6) {
    errors.push('MR title is too short — state plainly what changed and why');
  }
  if (
    /^(?:feat|fix|chore|docs|refactor|test|build|ci|perf|style|revert)(?:\([^)]*\))?!?:\s+/i.test(
      withoutKey
    )
  ) {
    errors.push(
      'MR title looks like a raw commit message / conventional commit prefix — state what changed and why for the MR'
    );
  }
  if (
    /^(?:wip|fixup|tmp|update|updates|changes|refactor|test|merge|revert)\b[\s!.:–-]/i.test(
      withoutKey
    ) ||
    /^(?:wip|fixup|tmp|update|updates|changes|refactor|test|merge|revert)[\s!.:–-]*$/i.test(
      withoutKey
    ) ||
    /^(?:fix|fixes)[\s!.:–-]*$/i.test(withoutKey) ||
    /^(?:fix|fixes)\s*:/i.test(withoutKey)
  ) {
    errors.push('MR title is generic — state what changed and why');
  }
  const fileExt =
    'ts|tsx|jsx|mjs|cjs|svelte|vue|rb|php|py|go|rs|java|kt|kts|c|cc|cpp|h|hpp|cs|swift|scala|sh|bash|zsh|ps1|sql|graphql|gql|proto|json|jsonc|yaml|yml|toml|ini|cfg|conf|md|mdx|txt|rst|html|htm|css|scss|sass|less|xml|svg|tf|hcl|nix|lua|dart|astro|ex|exs|erl|hrl|hs|lhs|clj|cljs|cljc|zig|nim|nims|groovy|gradle|pl|pm|ml|mli|fs|fsx|vb|jl|r|sol|move|cue|dhall|bicep|rego|avsc|thrift';
  const pathFile = new RegExp(
    `(?:^|[\\s(])(?:\\.{0,2}\\/)?[\\w.-]+\\/[\\w.-]+\\.(?:${fileExt}|js)\\b`,
    'i'
  ).test(withoutKey);
  const codeFileTokens =
    withoutKey.match(new RegExp(`(?<![\\w-])[\\w.-]+\\.(?:${fileExt})\\b`, 'gi')) ?? [];
  const jsTokens = withoutKey.match(/(?<![\w-])[\w.-]+\.js\b/gi) ?? [];
  const lowerJsProducts = new Set([
    'node.js',
    'next.js',
    'nuxt.js',
    'vue.js',
    'react.js',
    'angular.js',
    'alpine.js',
    'ember.js',
    'backbone.js',
    'express.js',
    'nest.js',
    'lodash.js',
    'underscore.js',
    'moment.js',
    'jquery.js',
    'ramda.js',
    'immutable.js',
    'redux.js',
    'mobx.js',
    'rxjs.js',
    'zone.js',
    'chart.js',
    'three.js',
    'p5.js',
    'd3.js',
    'pixi.js',
    'phaser.js',
    'webpack.js',
    'vite.js',
    'rollup.js',
    'esbuild.js',
    'parcel.js',
    'babel.js',
    'eslint.js',
    'prettier.js',
    'jest.js',
    'mocha.js',
    'vitest.js',
    'cypress.js',
    'playwright.js',
    'socket.io.js',
  ]);
  const filenameJsTokens = jsTokens.filter((token) => !lowerJsProducts.has(token.toLowerCase()));
  if (pathFile || codeFileTokens.length > 0 || filenameJsTokens.length > 0) {
    errors.push(
      'MR title lists files rather than the outcome — move file paths to the description'
    );
  }
  const rawLeadingJiraKey = /^\s*([A-Z][A-Z0-9]{1,9}-\d+)\s*[:—–]\s+/.exec(clean)?.[1];
  const leadingJiraKey =
    rawLeadingJiraKey && !JIRA_TECHNICAL_PREFIXES.has(rawLeadingJiraKey.split('-')[0] ?? '')
      ? rawLeadingJiraKey
      : '';
  const titleJiraKeys = leadingJiraKey ? [leadingJiraKey] : [];
  const midTitleJiraKeys = parseJiraKeys(clean).filter((key) => !titleJiraKeys.includes(key));
  if (jiraKeys.length === 0) {
    const invented = [...new Set([...titleJiraKeys, ...midTitleJiraKeys])];
    if (invented.length > 0) {
      errors.push(
        `MR title contains Jira key (${invented.join(', ')}) but no linked Jira task is declared — add **Jira:** ${invented[0]} or remove the invented key`
      );
    }
  } else {
    const allTitleKeys = [...new Set([...titleJiraKeys, ...midTitleJiraKeys])];
    const undeclared = allTitleKeys.filter((key) => !jiraKeys.includes(key));
    if (undeclared.length > 0) {
      errors.push(
        `MR title uses undeclared Jira key (${undeclared.join(', ')}) — only linked keys (${jiraKeys.join(', ')}) are allowed`
      );
    }
    const hasKey = jiraKeys.some((key) =>
      new RegExp(`\\b${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(clean)
    );
    if (!hasKey) {
      errors.push(`MR title must include linked Jira key (${jiraKeys.join(', ')})`);
    }
  }
  for (const rule of DESCRIPTION_TITLE_FORBIDDEN) {
    if (rule.re.test(clean)) errors.push(`forbidden live-UI data in MR title: ${rule.why}`);
  }
  return errors;
}

type DescriptionEntry = {
  body: string;
  title?: string;
  jiraKeys: string[];
  jiraMetaPresent: boolean;
  structured: boolean;
};

const JIRA_TECHNICAL_PREFIXES = new Set([
  'SHA',
  'ISO',
  'RFC',
  'HTTP',
  'HTTPS',
  'UTF',
  'UTF8',
  'UTF16',
  'AES',
  'TLS',
  'SSL',
  'IP',
  'IPV',
  'IPV4',
  'IPV6',
  'BASE',
  'ASCII',
  'CVE',
  'ECMA',
  'IEEE',
  'POSIX',
  'ANSI',
  'URI',
  'URL',
  'UUID',
  'GUID',
  'ARM',
  'ARM64',
  'X86',
  'X64',
  'X86_64',
  'TCP',
  'UDP',
  'DNS',
  'HTTP2',
  'HTTP3',
  'AMD',
  'SSE',
  'AVX',
  'CSS',
  'HTML',
  'ES',
  'RSA',
  'SSH',
  'PNG',
  'JPEG',
  'JPG',
  'GIF',
  'WEBP',
  'SVG',
  'PDF',
  'ZIP',
  'GZIP',
  'TAR',
  'MP3',
  'MP4',
  'CSV',
  'SQL',
  'JSON',
  'YAML',
  'XML',
  'OAUTH',
]);

function parseJiraKeys(value: string): string[] {
  return [
    ...new Set(
      (value.match(/\b[A-Z][A-Z0-9]{1,9}-\d+\b/g) ?? []).filter((key) => {
        const prefix = key.split('-')[0] ?? '';
        return !JIRA_TECHNICAL_PREFIXES.has(prefix);
      })
    ),
  ];
}

function parseTitleMeta(line: string): string | undefined {
  const normalized = line.trim().replace(/^\*\*/, '').trim();
  const m = /^(?:Заголовок|Title)\s*(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.*)$/i.exec(normalized);
  if (!m) return undefined;
  return m[1]!.replace(/^\*\*|\*\*$/g, '').trim();
}

function parseJiraMeta(line: string): string[] | undefined {
  const normalized = line.trim().replace(/^\*\*/, '').trim();
  const m = /^(?:Jira|Jira-задача|Jira task)\s*(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.*)$/i.exec(normalized);
  if (!m) return undefined;
  return parseJiraKeys(m[1]!);
}

/** @purpose Extract fenced MR title/body entries from descriptions.md or raw text. */
function extractDescriptionBlocks(content: string): {
  entries: DescriptionEntry[];
  unfenced: string[];
} {
  const lines = content.split('\n');
  const entries: DescriptionEntry[] = [];
  const unfenced: string[] = [];
  let pendingTitle: string | undefined;
  let pendingJiraKeys: string[] = [];
  let pendingJiraMetaPresent = false;
  let currentHeading: string | undefined;
  let currentHasFence = false;
  let currentHasBody = false;
  let currentHasMetadata = false;
  const finalize = (): void => {
    if (currentHasBody || (currentHasMetadata && !currentHasFence)) {
      unfenced.push(currentHeading ?? '(top-level)');
    }
    currentHeading = undefined;
    currentHasFence = false;
    currentHasBody = false;
    currentHasMetadata = false;
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const open = /^(\s*)(`{3,})(.*)$/.exec(line);
    if (open) {
      const fenceLen = open[2]!.length;
      const lang = (open[3] ?? '').trim().toLowerCase();
      const closeRe = new RegExp(`^\\s*\`{${fenceLen},}\\s*$`);
      const buf: string[] = [];
      let j = i + 1;
      while (j < lines.length && !closeRe.test(lines[j]!)) {
        buf.push(lines[j]!);
        j += 1;
      }
      if (j < lines.length && (!lang || lang === 'markdown' || lang === 'md' || lang === 'text')) {
        entries.push({
          body: buf.join('\n'),
          title: pendingTitle,
          jiraKeys: pendingJiraKeys,
          jiraMetaPresent: pendingJiraMetaPresent,
          structured: true,
        });
        currentHasFence = true;
        pendingTitle = undefined;
        pendingJiraKeys = [];
        pendingJiraMetaPresent = false;
      } else if (line.trim() !== '') {
        currentHasBody = true;
      }
      i = j + 1;
      continue;
    }
    if (/^##\s+/.test(line.trim())) {
      finalize();
      currentHeading = line.trim().replace(/^##\s+/, '');
      pendingTitle = undefined;
      pendingJiraKeys = [];
      pendingJiraMetaPresent = false;
      i += 1;
      continue;
    }
    const titleMeta = parseTitleMeta(line);
    if (titleMeta !== undefined) {
      pendingTitle = titleMeta;
      currentHasMetadata = true;
    } else {
      const jiraMeta = parseJiraMeta(line);
      if (jiraMeta !== undefined) {
        pendingJiraKeys = jiraMeta;
        pendingJiraMetaPresent = true;
        currentHasMetadata = true;
      } else if (line.trim() !== '') {
        currentHasBody = true;
      }
    }
    i += 1;
  }
  finalize();
  if (entries.length > 0) return { entries, unfenced };
  let title: string | undefined;
  let jiraKeys: string[] = [];
  let jiraMetaPresent = false;
  for (const line of lines) {
    const titleMeta = parseTitleMeta(line);
    if (titleMeta !== undefined) title = titleMeta;
    const jiraMeta = parseJiraMeta(line);
    if (jiraMeta !== undefined) {
      jiraKeys = jiraMeta;
      jiraMetaPresent = true;
    }
  }
  return {
    entries: [{ body: content, title, jiraKeys, jiraMetaPresent, structured: false }],
    unfenced: [],
  };
}

/**
 * @purpose Validate descriptions.md (every fenced MR body) or a single body file.
 * @param path Path to descriptions.md or a single description body file.
 * @returns `{ ok, errors }` with file-scoped validation errors.
 */
export async function validateDescriptionsFile(
  path: string
): Promise<{ ok: boolean; errors: ValidateError[] }> {
  let content: string;
  try {
    content = readFileSync(path, 'utf8');
  } catch (cause) {
    return {
      ok: false,
      errors: [
        {
          file: path,
          error: `cannot read description file: ${cause instanceof Error ? cause.message : String(cause)}`,
        },
      ],
    };
  }
  const { entries: blocks, unfenced } = extractDescriptionBlocks(content);
  const errors: ValidateError[] = [];
  for (const section of unfenced) {
    errors.push({
      file: path,
      error: `section ${section} has content outside a fenced markdown body — wrap the body in a 4+ backtick markdown fence`,
    });
  }
  for (let i = 0; i < blocks.length; i++) {
    const entry = blocks[i]!;
    const body = entry.body;
    const prefix = blocks.length > 1 ? `[body ${i + 1}] ` : '';
    if (!entry.title || !entry.title.trim()) {
      errors.push({
        file: path,
        error: `${prefix}MR title is missing: add **Заголовок:** <title> before the body fence`,
      });
    } else {
      if (entry.jiraMetaPresent && entry.jiraKeys.length === 0) {
        errors.push({
          file: path,
          error: `${prefix}**Jira:** line has no valid Jira key — use KEY-123 or remove the line`,
        });
      }
      for (const err of validateDescriptionTitle(entry.title, entry.jiraKeys)) {
        errors.push({ file: path, error: `${prefix}${err}` });
      }
    }
    for (const err of validateDescriptionBody(body)) {
      errors.push({ file: path, error: `${prefix}${err}` });
    }
    for (const f of await checkSpecMermaid(path, body)) {
      errors.push({ file: path, error: `${prefix}${f.message}` });
    }
    for (const e of await checkSpecPlantUml(path, body)) {
      errors.push({ file: path, error: `${prefix}${e.message}` });
    }
  }
  return { ok: errors.length === 0, errors };
}
// #endregion END_VALIDATE_DESCRIPTION

// #region START_MAIN

function resolveHeadSha(worktreePath: string): string {
  return execFileSync('git', ['-C', worktreePath, 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
    stdio: 'pipe',
  }).trim();
}

async function runScaffold(argv: string[]): Promise<number> {
  const worktreePath = getFlagValue(argv, '--path');
  const baseSha = getFlagValue(argv, '--base');
  const ref = getFlagValue(argv, '--ref');

  if (!worktreePath || !baseSha || !ref) {
    console.error(
      JSON.stringify({
        ok: false,
        error: 'INVALID_ARGS',
        detail:
          '--path <worktree>, --base <sha> and --ref <group/project!iid> required for --scaffold',
      })
    );
    return 1;
  }

  let changeset: Changeset;
  let headSha: string;
  try {
    changeset = computeChangeset(worktreePath, baseSha);
    headSha = resolveHeadSha(worktreePath);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    console.error(JSON.stringify({ ok: false, error: 'WORKTREE', detail: message }));
    return 1;
  }

  const plan = buildReviewPlan(changeset, computeContractChangedFiles(worktreePath, baseSha));
  const dir = mrReportsDir(resolveStateDir(argv), ref);
  const result = await scaffoldReviewReports(
    dir,
    ref,
    headSha,
    baseSha,
    plan,
    changeset,
    worktreePath
  );
  console.info(JSON.stringify(result));
  return 0;
}

async function runValidate(argv: string[], dir: string): Promise<number> {
  const stageArg = getFlagValue(argv, '--stage');
  const stage: 'enriched' | 'filled' = stageArg === 'enriched' ? 'enriched' : 'filled';
  const result = validateReviewReports(dir, stage, {
    requireSpecification: hasFlag(argv, '--require-spec'),
  });
  let ok = result.ok;
  const errors: ValidateError[] = result.ok ? [] : [...result.errors];
  // #region START_VALIDATE_DIAGRAMS — syntax, not presence: every Mermaid/PlantUML block in
  // report artifacts must parse/render via the real engine (not a regex).
  if (stage === 'filled') {
    const mdFiles: string[] = [];
    const collectMd = (d: string, depth = 0): void => {
      if (depth > 4 || !existsSync(d)) return;
      for (const entry of readdirSync(d, { withFileTypes: true })) {
        const fp = join(d, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === 'patches') continue;
          collectMd(fp, depth + 1);
        } else if (entry.name.endsWith('.md')) {
          mdFiles.push(fp);
        }
      }
    };
    collectMd(dir);
    for (const mdPath of mdFiles) {
      const text = readFileSync(mdPath, 'utf8');
      const findings = await checkSpecMermaid(mdPath, text);
      for (const f of findings) errors.push({ file: f.file, error: f.message });
      const pumlErrors = await checkSpecPlantUml(mdPath, text);
      for (const e of pumlErrors) errors.push({ file: e.file, error: e.message });
      if (findings.length > 0 || pumlErrors.length > 0) ok = false;
    }
  }
  // #endregion END_VALIDATE_DIAGRAMS
  console.info(JSON.stringify(ok ? { ok: true } : { ok: false, errors }));
  return ok ? 0 : 1;
}

/**
 * @purpose Print a deterministic quality assessment for a review report; exit non-zero below threshold.
 * @param dir Per-MR report dir.
 * @returns Process exit code — 0 when score ≥ 80, else 1.
 */
function runQuality(dir: string): number {
  const result = assessReviewQuality(dir);
  console.info(JSON.stringify(result));
  return result.score >= 80 ? 0 : 1;
}

/**
 * @purpose CLI wrapper for `--scaffold-research`: materialize selected-topic result sections and print JSON.
 * @param dir Per-MR report directory.
 * @returns Process exit code — 0 on success, 1 on validation errors.
 */
function runScaffoldResearch(dir: string): number {
  const result = scaffoldResearchResults(dir);
  console.info(JSON.stringify(result));
  return result.ok ? 0 : 1;
}

/**
 * @purpose CLI wrapper for `--validate-topic`: gate one selected topic's result block before the next card.
 * @param dir Per-MR report directory.
 * @param topicId Topic ID such as `T-01`.
 * @returns Process exit code — 0 when the topic block is fully valid, else 1.
 */
function runValidateTopic(dir: string, topicId: string): number {
  const result = validateResearchTopic(dir, topicId);
  console.info(JSON.stringify(result));
  return result.ok ? 0 : 1;
}

/**
 * @purpose Write a structured state.json for a review report and print a compact summary.
 * @param dir Per-MR report dir.
 * @returns Process exit code (0).
 */
/** @purpose One expected finding (from a golden set or a reviewer's notes). */
export type BenchFinding = {
  /** @purpose File path of the expected finding. */
  file: string;
  /** @purpose Line of the expected finding (optional). */
  line?: number;
  /** @purpose Note text (optional). */
  text?: string;
};

/** @purpose Benchmark result: recall/precision/F1 of our findings vs a golden set. */
export type BenchResult = {
  /** @purpose Recall: matched golden / all golden. */
  recall: number;
  /** @purpose Precision: matched / all our candidates. */
  precision: number;
  /** @purpose Harmonic mean of recall and precision. */
  f1: number;
  /** @purpose Number of matched golden findings. */
  matched: number;
  /** @purpose Number of golden findings. */
  golden: number;
  /** @purpose Number of our candidate findings. */
  candidates: number;
  /** @purpose Recall counting the same problem class found in ANOTHER file (strict token overlap). */
  classRecall: number;
  /** @purpose Missed golden findings (file:line). */
  missing: string[];
  /** @purpose Extra candidates not in golden (file:line). */
  extra: string[];
};

/**
 * @purpose Load expected findings from a golden file (array of findings or discussions.json).
 * @param path JSON file path.
 * @returns Findings with file (and optional line/text); empty when no file.
 */
export function loadGolden(path: string): BenchFinding[] {
  const data = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  const out: BenchFinding[] = [];
  const visit = (n: Record<string, unknown>) => {
    if (n.system === true) return;
    const pos = (n.position as Record<string, unknown> | undefined) ?? {};
    const body = String(n.body ?? '');
    // Only real findings count as golden; skip map/risk/question/nit and overview summaries.
    const hasCr = /\bcr:/.test(body);
    if (hasCr) {
      if (!/cr:finding\b/.test(body)) return;
    } else if (!/#L\d+/.test(body) || !/(?:🔴|🟠|🟡|⚪)/.test(body)) {
      return;
    }
    const link = /\[([^\]:]+\.(?:ts|tsx|js|jsx|svelte|css|md)):(\d+)\]/.exec(body);
    const cr = /path=([^\s>]+)/.exec(body);
    const hash = /#L(\d+)/.exec(body);
    const file = (pos.new_path as string) ?? (pos.old_path as string) ?? link?.[1] ?? cr?.[1];
    const line =
      (pos.new_line as number) ??
      (pos.old_line as number) ??
      (link ? Number(link[2]) : undefined) ??
      (hash ? Number(hash[1]) : undefined);
    if (file) out.push({ file, line, text: body });
  };
  if (Array.isArray(data)) {
    for (const item of data) {
      if (item && Array.isArray((item as { notes?: unknown[] }).notes)) {
        for (const n of (item as { notes: Record<string, unknown>[] }).notes) visit(n);
      } else if (item && (item as BenchFinding).file) {
        out.push(item as BenchFinding);
      }
    }
  }
  return out;
}

/**
 * @purpose Compare our report's findings against a golden set (recall/precision/F1).
 * @param dir Per-MR report dir.
 * @param [goldenPath] Optional golden JSON (findings or discussions.json).
 * @param [exclude] Golden `file:line` entries not actionable at the reviewed head (stale).
 * @param [opts] Tuning: `classOverlap` (tokens for class match, default 4), `lineTol` (line tolerance, default 20).
 * @returns Benchmark result; empty golden → recall 0.
 */
export function runBenchmark(
  dir: string,
  goldenPath?: string,
  exclude: string[] = [],
  opts: { classOverlap?: number; lineTol?: number } = {}
): BenchResult {
  const state = buildReviewState(dir);
  const cands = state.findings.filter((f) => f.file);
  let golden = goldenPath && existsSync(goldenPath) ? loadGolden(goldenPath) : [];
  if (exclude.length > 0) {
    const norm0 = (p: string) => p.split('/').pop() ?? p;
    golden = golden.filter(
      (g) =>
        !exclude.some(
          (e) => e === `${g.file}:${g.line ?? ''}` || e === `${norm0(g.file)}:${g.line ?? ''}`
        )
    );
  }
  const norm = (p: string) => p.split('/').pop() ?? p;
  const STOP = new Set([
    'that',
    'with',
    'this',
    'from',
    'into',
    'when',
    'then',
    'than',
    'для',
    'что',
    'как',
    'при',
    'или',
    'это',
    'уже',
    'все',
    'его',
    'если',
  ]);
  const tokens = (t: string) =>
    new Set((t.toLowerCase().match(/[a-zа-я0-9]{4,}/g) ?? []).filter((w) => !STOP.has(w)));
  const overlap = (a: Set<string>, b: Set<string>) => {
    let n = 0;
    for (const x of a) if (b.has(x)) n++;
    return n;
  };
  const rangeStart = (line: string) => {
    const m = /(\d+)/.exec(line ?? '');
    return m ? Number(m[1]) : Number.NaN;
  };
  const matchedGolden = new Set<number>();
  const matchedCand = new Set<number>();
  golden.forEach((g, gi) => {
    cands.forEach((c, ci) => {
      if (matchedCand.has(ci)) return;
      if (norm(c.file) !== norm(g.file)) return;
      const cl = rangeStart(c.line);
      const gl = g.line ?? Number.NaN;
      const lineClose =
        Number.isNaN(gl) || Number.isNaN(cl) ? true : Math.abs(cl - gl) <= (opts.lineTol ?? 20);
      const textClose = overlap(tokens(c.problem), tokens(g.text ?? '')) >= 2;
      if (!lineClose && !textClose) return;
      matchedGolden.add(gi);
      matchedCand.add(ci);
    });
  });
  const gN = golden.length;
  const cN = cands.length;
  const recall = gN ? matchedGolden.size / gN : 0;
  const precision = cN ? matchedCand.size / cN : 0;
  const f1 = recall + precision ? (2 * recall * precision) / (recall + precision) : 0;
  const classMatched = golden.filter((g, gi) => {
    if (matchedGolden.has(gi)) return true;
    const b = tokens(g.text ?? '');
    return cands.some((c) => overlap(tokens(c.problem), b) >= (opts.classOverlap ?? 4));
  }).length;
  return {
    classRecall: gN ? Number((classMatched / gN).toFixed(2)) : 0,
    recall: Number(recall.toFixed(2)),
    precision: Number(precision.toFixed(2)),
    f1: Number(f1.toFixed(2)),
    matched: matchedGolden.size,
    golden: gN,
    candidates: cN,
    missing: golden
      .filter((_, i) => !matchedGolden.has(i))
      .map((g) => `${g.file}:${g.line ?? '?'}`),
    extra: cands.filter((_, i) => !matchedCand.has(i)).map((c) => `${c.file}:${c.line}`),
  };
}

function runBench(
  dir: string,
  golden?: string,
  exclude: string[] = [],
  opts: { classOverlap?: number; lineTol?: number } = {}
): number {
  const r = runBenchmark(dir, golden, exclude, opts);
  console.info(JSON.stringify(r));
  return r.recall >= 0.8 ? 0 : 1;
}

/**
 * @purpose Print a risk-ranked focus list for the report's MR (where to look first).
 * @param dir Per-MR report dir (needs context.json with worktree + base).
 * @returns Process exit code.
 */
async function runFocus(dir: string): Promise<number> {
  const ctxPath = join(dir, 'context.json');
  if (!existsSync(ctxPath)) {
    console.info(JSON.stringify({ error: 'context.json missing' }));
    return 1;
  }
  try {
    const ctx = JSON.parse(readFileSync(ctxPath, 'utf8')) as {
      worktree?: { path?: string; diffRefs?: { base_sha?: string } };
    };
    const wt = ctx.worktree?.path;
    const base = ctx.worktree?.diffRefs?.base_sha;
    if (!wt || !base) {
      console.info(JSON.stringify({ error: 'no worktree/base' }));
      return 1;
    }
    const focus = await focusRankingForWorktree(base, wt);
    console.info(JSON.stringify({ focus }));
    return 0;
  } catch (e) {
    console.info(JSON.stringify({ error: String(e) }));
    return 1;
  }
}

const RETRO_RULES: Array<[RegExp, string]> = [
  [/spec|спек|источник|source|обеща|прежн/i, 'DYN-SPEC-DRIFT'],
  [/caption|подпис|заголов|label|preview/i, 'DYN-DERIVED-UI-CONTEXT'],
  [/whitespace|отступ|trim|рендер|scroll|caret|layout/i, 'DYN-RUNTIME-PERCEPTUAL'],
  [/тест|test|assert|mock|snapshot/i, 'DYN-TEST-TAUTOLOGY'],
  [/local.?first|offline|офлайн|синк/i, 'DYN-LOCAL-FIRST'],
  [/perf|n\+1|цикл|loop/i, 'DYN-PERF-N1'],
  [/secret|token|pii|лог/i, 'DYN-SECRET'],
  [/contract|api|semver|deprecat/i, 'DYN-API-COMPAT'],
  [/гонк|race|late|epoch/i, 'DYN-LATE-RESPONSE'],
];

/**
 * @purpose Aggregate golden findings into rule-class suggestions (closing the loop).
 * @param dir Per-MR report dir.
 * @param [goldenPath] Optional golden JSON (findings or discussions.json).
 * @returns Process exit code.
 */
export function runRetro(dir: string, goldenPath?: string): number {
  const state = buildReviewState(dir);
  const golden = goldenPath && existsSync(goldenPath) ? loadGolden(goldenPath) : [];
  const counts = new Map<string, number>();
  for (const g of golden) {
    let id = 'DYN-INDUSTRY-PRACTICE';
    for (const [re, rule] of RETRO_RULES) {
      if (re.test(g.text ?? '')) {
        id = rule;
        break;
      }
    }
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const suggestions = [...counts.entries()]
    .map(([rule, count]) => ({ rule, count }))
    .sort((a, b) => b.count - a.count);
  console.info(
    JSON.stringify({ candidates: state.findings.length, golden: golden.length, suggestions })
  );
  return 0;
}

/**
 * @purpose Print suspected orphan exports (new symbol, definition-only) — opt-in reachability lens.
 * @param dir Per-MR report dir (needs context.json worktree + base).
 * @returns Process exit code.
 */
function runOrphans(dir: string): number {
  const ctxPath = join(dir, 'context.json');
  if (!existsSync(ctxPath)) {
    console.info(JSON.stringify({ error: 'context.json missing' }));
    return 1;
  }
  try {
    const ctx = JSON.parse(readFileSync(ctxPath, 'utf8')) as {
      worktree?: { path?: string; diffRefs?: { base_sha?: string } };
    };
    const wt = ctx.worktree?.path;
    const base = ctx.worktree?.diffRefs?.base_sha;
    if (!wt || !base) {
      console.info(JSON.stringify({ error: 'no worktree/base' }));
      return 1;
    }
    console.info(JSON.stringify({ orphans: detectOrphanSymbols(wt, base) }));
    return 0;
  } catch (e) {
    console.info(JSON.stringify({ error: String(e) }));
    return 1;
  }
}

function pct(a: number[], q: number): number {
  if (a.length === 0) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor((q / 100) * (s.length - 1)))];
}

/**
 * @purpose Calibrate bloat thresholds from real report contexts (percentiles).
 * @param root Reports root (default ~/.gennady/agent-inbox/mrs).
 * @returns Process exit code.
 */
function runCalibrate(root: string): number {
  const files: number[] = [];
  const codePlus: number[] = [];
  const testsPlus: number[] = [];
  const topDirs: number[] = [];
  if (existsSync(root)) {
    for (const name of readdirSync(root)) {
      const ctx = join(root, name, 'report', 'context.json');
      if (!existsSync(ctx)) continue;
      try {
        const c = JSON.parse(readFileSync(ctx, 'utf8')) as {
          changeset?: {
            files?: Array<{ path?: string } | string>;
            byCategory?: Record<string, { plus?: number }>;
          };
        };
        const list = (c.changeset?.files ?? [])
          .map((f) => (typeof f === 'string' ? f : f.path))
          .filter((x): x is string => Boolean(x));
        files.push(list.length);
        codePlus.push(c.changeset?.byCategory?.code?.plus ?? 0);
        testsPlus.push(c.changeset?.byCategory?.tests?.plus ?? 0);
        topDirs.push(new Set(list.map((x) => x.split('/')[0])).size);
      } catch {
        /* skip */
      }
    }
  }
  const out = {
    samples: files.length,
    files: { p50: pct(files, 50), p75: pct(files, 75), p90: pct(files, 90) },
    codePlus: { p50: pct(codePlus, 50), p75: pct(codePlus, 75), p90: pct(codePlus, 90) },
    testsPlus: { p50: pct(testsPlus, 50), p75: pct(testsPlus, 75), p90: pct(testsPlus, 90) },
    topDirs: { p50: pct(topDirs, 50), p75: pct(topDirs, 75), p90: pct(topDirs, 90) },
    recommended: {
      scopeFiles: pct(files, 75),
      codePlus: pct(codePlus, 75),
      topDirs: pct(topDirs, 75),
      testRatio: 1.5,
    },
  };
  console.info(JSON.stringify(out));
  return 0;
}

/**
 * @purpose Print new entities with non-test consumer counts — opt-in YAGNI lens.
 * @param dir Per-MR report dir (needs context.json worktree + base).
 * @returns Process exit code; 0 when the lens ran (findings still need human judgement).
 */
function runYagni(dir: string): number {
  const ctxPath = join(dir, 'context.json');
  if (!existsSync(ctxPath)) {
    console.info(JSON.stringify({ error: 'context.json missing' }));
    return 1;
  }
  try {
    const ctx = JSON.parse(readFileSync(ctxPath, 'utf8')) as {
      worktree?: { path?: string; diffRefs?: { base_sha?: string } };
    };
    const wt = ctx.worktree?.path;
    const base = ctx.worktree?.diffRefs?.base_sha;
    if (!wt || !base) {
      console.info(JSON.stringify({ error: 'no worktree/base' }));
      return 1;
    }
    const diff = execFileSync('git', ['-C', wt, 'diff', '-U0', `${base}..HEAD`], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    const entities = parseNewEntities(diff)
      .map((e) => ({ ...e, consumers: countNonTestConsumers(wt, e.symbol, e.file, e.line) }))
      .filter((e) => e.consumers <= 1);
    console.info(JSON.stringify({ suspects: rankByYagniRisk(entities), total: entities.length }));
    return 0;
  } catch (e) {
    console.info(JSON.stringify({ error: String(e) }));
    return 1;
  }
}

function runState(dir: string): number {
  const state = buildReviewState(dir);
  const path = join(dir, 'state.json');
  writeFileSync(path, JSON.stringify(state, null, 2));
  console.info(
    JSON.stringify({
      state: path,
      findings: state.findings.length,
      threads: state.threads.length,
      dyn: state.dyn,
    })
  );
  return 0;
}

/**
 * @purpose Machine-readable contract of task/report gates for workers (no need to read CLI sources).
 * @returns Compact schema of statuses, stages, sections, tables, allowed tokens and stop-words.
 */
function reviewPlanSchema(): Record<string, unknown> {
  return {
    statuses: {
      scaffolded: 'черновик без авто-контекста; не проходит --stage enriched',
      enriched: '## Контекст заполнен (авто при --scaffold --path); проходит --stage enriched',
      filled: 'все обязательные секции трека заполнены; проходит --stage filled',
    },
    stages: {
      enriched: {
        acceptedStatuses: ['enriched', 'filled'],
        requiredSections: ['Контекст'],
        note: '--require-spec additionally requires spec.task.md sections',
      },
      filled: {
        acceptedStatuses: ['filled'],
        commonRequiredSections: [
          'Контекст',
          'Находки',
          'Доказательства',
          'Вердикт',
          'Примеры',
          'Точки обсуждения',
          'Кандидаты',
        ],
        sectionsByTrack: {
          spec: [
            'Спецификация поведения',
            'Граф сценариев',
            'Свойства системы',
            'Минимальное достаточное решение',
            'Архитектурные принципы и переиспользуемое',
            'Аудит спецификаций',
          ],
          architecture: [
            'Дубли',
            'Обоснование объёма',
            'Соответствие архитектуре',
            'Архитектурные тезисы',
          ],
          review: [
            'Дубли',
            'Обоснование объёма',
            'Соответствие архитектуре',
            'Архитектурные тезисы',
            'Достижимость тестов',
            'Почему тесты не поймали',
            'Удалённые и изменённые тесты',
          ],
          verification: [
            'Достижимость тестов',
            'Почему тесты не поймали',
            'Удалённые и изменённые тесты',
          ],
        },
        examples: {
          required: 'реальный code fence + file.ext:line, либо "n/a — <причина>"',
          specGraph: 'закрытый ```mermaid блок в разделе «Граф сценариев»',
        },
      },
    },
    tables: {
      candidates: CANDIDATES_COLUMNS,
      discussionPoints: DISCUSSION_POINTS_COLUMNS,
      conformance: CONFORMANCE_COLUMNS,
      gap: GAP_COLUMNS,
      reachability: REACHABILITY_COLUMNS,
      removedTests: REMOVED_TESTS_COLUMNS,
      researchTopics: RESEARCH_TOPICS_COLUMNS,
    },
    allowed: {
      kinds: [...VALID_KINDS],
      axes: [...VALID_AXES],
      triage: [...VALID_TRIAGE],
      proof: [...VALID_PROOF],
      severity: [...VALID_SEVERITY],
      conformance: [...VALID_CONFORMANCE],
      gapVerdicts: [...VALID_GAP_VERDICTS],
      entryClasses: [...VALID_ENTRY_CLASSES],
      reachabilityVerdicts: [...VALID_REACHABILITY_VERDICTS],
      testChangeVerdicts: [...VALID_TEST_CHANGE_VERDICTS],
      testChangeApprovals: [...VALID_TEST_CHANGE_APPROVALS],
      discussionPointTypes: [...VALID_DISCUSSION_POINT_TYPES],
      discussionPointStatuses: [...VALID_DISCUSSION_POINT_STATUSES],
      researchDecisions: [...VALID_RESEARCH_DECISIONS],
      schemeTokens: [...VALID_SCHEME_TOKENS],
    },
    stopWords: STOP_WORDS.map((item) => ({
      pattern: item.re.source,
      why: item.why,
      use: item.use,
    })),
    visualContract: {
      principle:
        'visual-first, text-last (visual-vocabulary AX_VISUAL_FIRST_TEXT_LAST): relational content is a diagram; text is a caption/label/one-line verdict/minimal reproduction; a paragraph >2 short sentences retelling a diagram is a defect',
      reportGates: {
        architecture:
          'closed Mermaid/PlantUML diagram (C4 L1–L4 / change map), text alone fails --validate',
        behaviour:
          'closed Mermaid/PlantUML diagram (sequence | before→after) or section starts with "n/a — <reason>"',
        scenarios:
          'closed Mermaid/PlantUML diagram (use-case) or section starts with "n/a — <reason>"',
        apiDx:
          'real «было/стало» code examples with file:line + api-dx-diff diagram, or "n/a — <reason>"',
      },
      diagramTypes: [
        'flowchart (process/dependencies)',
        'decision tree (flowchart with {?} diamonds)',
        'mindmap (ideas/options/causes/hierarchy)',
        'C4 L1 Context / L2 Container / L3 Component / L4 Code (classDiagram)',
        'sequenceDiagram',
        'stateDiagram-v2',
        'erDiagram',
        'quadrantChart (risk/priority)',
        'before→after pair / PlantUML combined',
        'fishbone (flowchart LR)',
        'timeline / journey / requirementDiagram / classDiagram / gitGraph',
      ],
      textBudget:
        'captions/labels/one-line verdicts only; no narrative retelling of a diagram; keep visible prose ≤2 short sentences per block',
      protocol:
        '--validate enforces diagram-or-n/a for Architecture/Behaviour/Scenarios and api-dx-diff for API/DX; every Mermaid/PlantUML block must parse/render',
    },
  };
}

/**
 * @purpose CLI entry for `inbox-review-plan`: dispatches --help / --schema / --scaffold / --validate / --quality / --state / default-plan modes off `process.argv`.
 * @returns Process exit code — 0 on success, non-zero on argument, worktree, or validation errors.
 */
export async function run(): Promise<number> {
  const argv = process.argv.slice(2);

  if (hasFlag(argv, '--help')) {
    const b = (s: string) => `\x1b[1m${s}\x1b[0m`;
    console.info(b('gennady inbox-review-plan') + ' — детерминированный план ревью MR');
    console.info('');
    console.info('  ' + b('Использование:'));
    console.info(
      '    npx tsx ~/Developer/gennady/cli/gennady.ts inbox-review-plan --path <worktree> --base <sha>'
    );
    console.info(
      '    npx tsx ~/Developer/gennady/cli/gennady.ts inbox-review-plan --scaffold --path <worktree> --base <sha> --ref <group/project!iid>'
    );
    console.info(
      '    npx tsx ~/Developer/gennady/cli/gennady.ts inbox-review-plan --validate <dir> [--stage enriched|filled]'
    );
    console.info(
      '    npx tsx ~/Developer/gennady/cli/gennady.ts inbox-review-plan --validate-description <file>'
    );
    console.info(
      '    npx tsx ~/Developer/gennady/cli/gennady.ts inbox-review-plan --scaffold-research <dir>'
    );
    console.info(
      '    npx tsx ~/Developer/gennady/cli/gennady.ts inbox-review-plan --validate-topic <dir> --topic <T-NN>'
    );
    console.info('');
    console.info('  ' + b('Флаги:'));
    console.info('    --path <worktree>   Путь к git worktree (из ответа inbox-context)');
    console.info('    --base <sha>        Базовый SHA для git diff (из ответа inbox-context)');
    console.info('    npx tsx ~/Developer/gennady/cli/gennady.ts inbox-review-plan --schema');
    console.info(
      '    --scaffold          Материализовать PLAN.md + tasks/*.task.md + README.md + HISTORY.md'
    );
    console.info(
      '                        с --path tasks сразу enriched (контекст + метаданные из context.json)'
    );
    console.info('    --ref <ref>         MR-референс group/project!iid (требуется с --scaffold)');
    console.info(
      '    --validate <dir>    Проверить схему отчётного каталога (структура + словари)'
    );
    console.info('    --stage <stage>     enriched|filled (default filled) — только с --validate');
    console.info(
      '    --require-spec      Требовать готовый spec.task.md (спека + граф) — только с --validate'
    );
    console.info(
      '    --validate-description <file>  Проверить durable-описание MR (структура + запрет live-UI данных)'
    );
    console.info(
      '    --scaffold-research <dir>  Создать ### T-NN секции результатов в research.md для selected-тем'
    );
    console.info(
      '    --validate-topic <dir> --topic <T-NN>  Проверить заполненность/объём/источник одной темы результатов'
    );
    console.info(
      '    --state-dir <dir>   Корень состояния, default ~/.gennady — только с --scaffold'
    );
    console.info(
      '    --schema            JSON-контракт гейтов: статусы, секции, таблицы, словари, стоп-слова'
    );
    console.info('    --help              Этот текст');
    console.info('');
    console.info('  ' + b('Вывод:'));
    console.info(
      '    Без флагов: JSON с ReviewPlan: mode (inline|fan_out), barrier (docs), tracks[], groups[] (A/B/C) с name/focus/directive/files/lineCount.'
    );
    console.info(
      '    Трек docs (спецификация + граф) идёт первым всегда, даже без изменённых документов; порядок треков фиксирован.'
    );
    console.info('    --scaffold: { scaffolded: true, dir, plan, tasks: [...] }.');
    console.info('    --state <dir>: пишет state.json (reviewed_sha, findings, threads, dyn).');
    console.info(
      '    --benchmark <dir> [--golden <json>]: recall/precision/F1 наших находок против эталона.'
    );
    console.info(
      '    --quality <dir>: { score, checks[], missing[], suggestions[] } — оценка полноты ревью; вызывать в конце.'
    );
    console.info(
      '    --validate: { ok: true } либо { ok: false, errors: [{ file, error }] }, exit ≠ 0 при ошибках.'
    );
    console.info(
      '    --scaffold-research: { ok, file, selected, added, existing } — авто-секции ### T-NN для selected-тем.'
    );
    console.info(
      '    --validate-topic: { ok, file, topic, errors[] } — блокер для следующей темы, пока текущая не заполнена.'
    );
    console.info(
      '    Один воркер на MR проходит треки последовательно; агент не принимает решений — раскладку задаёт команда.'
    );
    return 0;
  }

  if (hasFlag(argv, '--schema')) {
    console.info(JSON.stringify(reviewPlanSchema(), null, 2));
    return 0;
  }
  const descriptionPath = getFlagValue(argv, '--validate-description');
  if (descriptionPath) {
    const result = await validateDescriptionsFile(descriptionPath);
    console.info(JSON.stringify(result));
    return result.ok ? 0 : 1;
  }
  const validateDir = getFlagValue(argv, '--validate');
  const scaffoldResearchDir = getFlagValue(argv, '--scaffold-research');
  if (scaffoldResearchDir) return runScaffoldResearch(scaffoldResearchDir);
  const validateTopicDir = getFlagValue(argv, '--validate-topic');
  if (validateTopicDir) {
    const topicId = getFlagValue(argv, '--topic');
    if (!topicId) {
      console.error(
        JSON.stringify({
          ok: false,
          error: 'INVALID_ARGS',
          detail: '--validate-topic <dir> requires --topic <T-NN>',
        })
      );
      return 1;
    }
    return runValidateTopic(validateTopicDir, topicId);
  }
  if (hasFlag(argv, '--calibrate'))
    return runCalibrate(
      getFlagValue(argv, '--calibrate') || join(process.env.HOME ?? '', '.gennady/agent-inbox/mrs')
    );
  const yagniDir = getFlagValue(argv, '--yagni');
  if (yagniDir) return runYagni(yagniDir);
  const orphansDir = getFlagValue(argv, '--orphans');
  if (orphansDir) return runOrphans(orphansDir);
  const focusDir = getFlagValue(argv, '--focus');
  if (focusDir) return await runFocus(focusDir);
  const retroDir = getFlagValue(argv, '--retro');
  if (retroDir) return runRetro(retroDir, getFlagValue(argv, '--golden'));
  const benchDir = getFlagValue(argv, '--benchmark');
  if (benchDir) {
    const ex = getFlagValue(argv, '--exclude');
    const co = getFlagValue(argv, '--class-overlap');
    const lt = getFlagValue(argv, '--line-tol');
    return runBench(benchDir, getFlagValue(argv, '--golden'), ex ? ex.split(',') : [], {
      classOverlap: co ? Number(co) : undefined,
      lineTol: lt ? Number(lt) : undefined,
    });
  }
  const stateDir = getFlagValue(argv, '--state');
  if (stateDir) return runState(stateDir);
  const qualityDir = getFlagValue(argv, '--quality');
  if (qualityDir) return runQuality(qualityDir);
  if (validateDir) return await runValidate(argv, validateDir);

  if (hasFlag(argv, '--scaffold')) return await runScaffold(argv);

  const worktreePath = getFlagValue(argv, '--path');
  const baseSha = getFlagValue(argv, '--base');

  if (!worktreePath || !baseSha) {
    console.error(
      JSON.stringify({
        ok: false,
        error: 'INVALID_ARGS',
        detail: '--path <worktree> and --base <sha> required',
      })
    );
    return 1;
  }

  let changeset: Changeset;
  try {
    changeset = computeChangeset(worktreePath, baseSha);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    console.error(JSON.stringify({ ok: false, error: 'WORKTREE', detail: message }));
    return 1;
  }

  const plan = buildReviewPlan(changeset, computeContractChangedFiles(worktreePath, baseSha));
  console.info(JSON.stringify(plan));
  return 0;
}

// #endregion END_MAIN

// #region START_SELF_EXECUTING — invariant: self-executes only when file matches process.argv[1] (direct invocation)
if (process.argv[1]) {
  const selfPath = fileURLToPath(import.meta.url);
  if (selfPath === process.argv[1] || selfPath.endsWith(process.argv[1])) {
    process.exit(await run());
  }
}
// #endregion END_SELF_EXECUTING
