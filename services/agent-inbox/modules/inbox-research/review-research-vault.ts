// @file: Filesystem vault, markdown/frontmatter parsing, node rendering and taxonomy for review-research.
// @consumers: inbox-research indexer/writer/validator, research CLI
// @tasks: N/A

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import {
  normalizeResearchKey,
  normalizeResearchText,
  researchTokensOf,
} from './review-research-text.ts';
import type {
  ReviewResearchFrontmatter,
  ReviewResearchNodeType,
  ReviewResearchNote,
} from './types/review-research-node.type.ts';

/** @purpose Index folder name inside the research vault. */
export const RESEARCH_INDEX_DIR = '.index';
/** @purpose Archive folder name inside the research vault. */
export const RESEARCH_ARCHIVE_DIR = '.archive';

/** @purpose Node type to storage folder mapping. */
export const RESEARCH_NODE_DIRS: Record<ReviewResearchNodeType, string> = {
  concept: 'concepts',
  pattern: 'patterns',
  pitfall: 'pitfalls',
  practice: 'practices',
  source: 'sources',
  case: 'cases',
  decision: 'decisions',
  map: 'maps',
};

/** @purpose Node type to stable ID prefix mapping. */
export const RESEARCH_ID_PREFIXES: Record<ReviewResearchNodeType, string> = {
  concept: 'CON',
  pattern: 'PAT',
  pitfall: 'PIT',
  practice: 'PRA',
  source: 'SRC',
  case: 'CASE',
  decision: 'DEC',
  map: 'MAP',
};

/** @purpose Stable node ID prefix to type mapping. */
export const RESEARCH_TYPE_BY_PREFIX: Record<string, ReviewResearchNodeType> = Object.fromEntries(
  Object.entries(RESEARCH_ID_PREFIXES).map(([type, prefix]) => [prefix, type])
) as Record<string, ReviewResearchNodeType>;

/**
 * @purpose Default root path `~/.gennady/review-research` or explicit override.
 * @param [rootOverride] Explicit vault root path.
 * @returns Absolute vault root.
 */
export function resolveReviewResearchRoot(rootOverride?: string): string {
  if (rootOverride && rootOverride.trim() !== '') return resolve(rootOverride);
  return join(homedir(), '.gennady', 'review-research');
}

/**
 * @purpose Stable prefix for a node type.
 * @param type Node type.
 * @returns Three/four-letter ID prefix.
 */
export function researchIdPrefix(type: ReviewResearchNodeType): string {
  return RESEARCH_ID_PREFIXES[type];
}

/** @purpose Valid stable node ID format shared by writers, parser and validator. */
export const RESEARCH_ID_RE = /^[A-Z]{3,4}-\d{4}$/;

/**
 * @purpose Node type from a stable ID prefix or id string.
 * @param id Node ID.
 * @returns Node type or undefined for invalid/unknown ID.
 */
export function researchTypeOfId(id: string): ReviewResearchNodeType | undefined {
  if (!RESEARCH_ID_RE.test(id)) return undefined;
  const prefix = id.split('-')[0] ?? '';
  return RESEARCH_TYPE_BY_PREFIX[prefix];
}

/**
 * @purpose Resolve a vault-relative path to an absolute filesystem path.
 * @param root Vault root.
 * @param relPath Vault-relative POSIX path.
 * @returns Absolute filesystem path.
 */
export function vaultAbsPath(root: string, relPath: string): string {
  return join(root, ...relPath.split('/'));
}

/**
 * @purpose Create a filesystem-safe slug from a title (Unicode-aware).
 * @param title Node title.
 * @returns Lowercase slug (max 64 chars).
 */
export function researchSlug(title: string): string {
  const slug = normalizeResearchText(title)
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '');
  return slug || 'note';
}

/**
 * @purpose Default relative path for a new node.
 * @param type Node type.
 * @param id Stable node ID.
 * @param title Node title.
 * @returns Vault-relative markdown path.
 */
export function researchNodePath(type: ReviewResearchNodeType, id: string, title: string): string {
  const dir = RESEARCH_NODE_DIRS[type];
  return `nodes/${dir}/${id}-${researchSlug(title)}.md`;
}

/**
 * @purpose Recursively list markdown files in nodes/ and maps/, sorted deterministically.
 * @param root Vault root.
 * @returns Sorted vault-relative markdown paths.
 */
export function listResearchMarkdownFiles(root: string): string[] {
  const out: string[] = [];
  const visit = (relDir: string): void => {
    const abs = join(root, ...relDir.split('/'));
    if (!existsSync(abs)) return;
    let entries: string[];
    try {
      entries = readdirSync(abs).sort();
    } catch {
      return;
    }
    for (const name of entries) {
      if (name.startsWith('.')) continue;
      const childRel = `${relDir}/${name}`;
      const childAbs = join(abs, name);
      let stat;
      try {
        stat = statSync(childAbs);
      } catch {
        continue;
      }
      if (stat.isDirectory()) visit(childRel);
      else if (stat.isFile() && name.endsWith('.md')) out.push(childRel);
    }
  };
  visit('nodes');
  visit('maps');
  return out.sort();
}

/**
 * @purpose Read a file as UTF-8.
 * @param root Vault root.
 * @param relPath Vault-relative path.
 * @returns File content.
 */
export function readResearchText(root: string, relPath: string): string {
  return readFileSync(vaultAbsPath(root, relPath), 'utf8');
}

/**
 * @purpose Write a vault-relative file, creating parent directories.
 * @param root Vault root.
 * @param relPath Vault-relative path.
 * @param content File content.
 */
export function writeResearchText(root: string, relPath: string, content: string): void {
  const abs = vaultAbsPath(root, relPath);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content.endsWith('\n') ? content : `${content}\n`, 'utf8');
}

/**
 * @purpose Extract a level-two section body from markdown.
 * @param body Markdown body.
 * @param heading Heading text without prefix.
 * @returns Section content or empty string.
 */
export function researchSection(body: string, heading: string): string {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`^## ${escaped}\\s*$`, 'm').exec(body);
  if (!match) return '';
  const rest = body.slice(match.index + match[0].length);
  const next = rest.search(/^## /m);
  return (next === -1 ? rest : rest.slice(0, next)).trim();
}

/**
 * @purpose Replace or append a level-two section body.
 * @param body Markdown body.
 * @param heading Heading text without prefix.
 * @param content New section content.
 * @returns Updated markdown body.
 */
export function replaceResearchSection(body: string, heading: string, content: string): string {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`^## ${escaped}\\s*$`, 'm').exec(body);
  const block = `## ${heading}\n\n${content.trim()}\n`;
  if (!match) {
    return `${body.trim()}\n\n${block}`.trim();
  }
  const before = body.slice(0, match.index).trimEnd();
  const rest = body.slice(match.index + match[0].length);
  const next = rest.search(/^## /m);
  const after = next === -1 ? '' : rest.slice(next).trim();
  return `${before}\n\n${block}${after ? `\n${after}\n` : ''}`.trim();
}

/**
 * @purpose Plain summary extracted from the summary section, trimmed for briefs.
 * @param body Markdown body.
 * @param [maxLength] Max summary length.
 * @returns Plain summary text.
 */
export function extractResearchSummary(body: string, maxLength = 320): string {
  const section = researchSection(body, 'Суть');
  const plain = section
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`>#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= maxLength) return plain;
  return `${plain.slice(0, maxLength - 1).trimEnd()}…`;
}

/**
 * @purpose Extract frontmatter from markdown.
 * @invariant Returns empty object when no valid `---` block exists.
 * @param content Markdown file content.
 * @returns Parsed frontmatter data and body.
 */
export function parseResearchFrontmatter(content: string): {
  data: Record<string, unknown>;
  body: string;
} {
  const normalized = content.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) return { data: {}, body: normalized };
  const end = normalized.indexOf('\n---\n', 4);
  if (end === -1) return { data: {}, body: normalized };
  const yamlText = normalized.slice(4, end);
  const body = normalized.slice(end + '\n---\n'.length);
  try {
    const parsed = parseYaml(yamlText);
    return {
      data:
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : {},
      body,
    };
  } catch {
    return { data: {}, body };
  }
}

/**
 * @purpose Parse a markdown note file from a vault path.
 * @param root Vault root.
 * @param relPath Vault-relative markdown path.
 * @returns Parsed note.
 */
export function parseResearchNodeAt(root: string, relPath: string): ReviewResearchNote {
  const content = readResearchText(root, relPath);
  return parseResearchNodeContent(content, relPath);
}

/**
 * @purpose Parse markdown node content + relative path into a note.
 * @param content Markdown content.
 * @param relPath Vault-relative path.
 * @returns Parsed note.
 */
export function parseResearchNodeContent(content: string, relPath: string): ReviewResearchNote {
  const normalized = content.replace(/\r\n/g, '\n');
  const { data, body } = parseResearchFrontmatter(normalized);
  const typeRaw = String(data.type ?? '').trim();
  const type = (typeRaw in RESEARCH_NODE_DIRS ? typeRaw : 'concept') as ReviewResearchNodeType;
  const id = String(data.id ?? '').trim();
  const title = String(data.title ?? firstHeading(body) ?? id ?? 'Untitled').trim();
  const statusRaw = String(data.status ?? 'active').trim();
  const status =
    statusRaw === 'needs-review' || statusRaw === 'deprecated' ? statusRaw : ('active' as const);
  const confidenceRaw = String(data.confidence ?? 'medium').trim();
  const confidence =
    confidenceRaw === 'high' || confidenceRaw === 'low' ? confidenceRaw : ('medium' as const);
  const frontmatter: ReviewResearchFrontmatter = {
    schema: Number(data.schema ?? 1) || 1,
    id,
    type,
    status,
    title,
    aliases: toStringArray(data.aliases)
      .map((x) => x.trim())
      .filter(Boolean),
    tags: toStringArray(data.tags).map(normalizeResearchKey).filter(Boolean),
    confidence,
    relations: toRelations(data.relations),
    sources: toSources(data.sources),
    origin: toOrigin(data.origin),
    created: data.created ? String(data.created) : undefined,
    updated: data.updated ? String(data.updated) : undefined,
    researched: data.researched ? String(data.researched) : undefined,
    verified: data.verified ? String(data.verified) : undefined,
  };
  const headings = extractHeadings(normalized);
  return {
    ...frontmatter,
    path: relPath,
    body: body.trim(),
    contentHash: createHash('sha256').update(normalized).digest('hex'),
    summary: extractResearchSummary(body),
    headings,
  };
}

function firstHeading(body: string): string | undefined {
  const line = body.split('\n').find((l) => /^#\s+/.test(l.trim()));
  return line?.replace(/^#\s+/, '').trim();
}

function extractHeadings(content: string): Array<{ heading: string; line: number }> {
  const out: Array<{ heading: string; line: number }> = [];
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^(#{1,3})\s+(.+)$/.exec(lines[i]!.trim());
    if (m) out.push({ heading: m[2]!.trim(), line: i + 1 });
  }
  return out;
}

function toStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((v) => String(v ?? ''));
  if (typeof value === 'string' && value.trim() !== '') {
    return value
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);
  }
  return [];
}

function toRelations(value: unknown): Array<{ rel: string; to: string }> {
  if (!Array.isArray(value)) return [];
  return value
    .map((v) => {
      if (typeof v === 'string') {
        const m = /^([^\s:]+)\s*:\s*([A-Z]{3,4}-\d{4})$/.exec(v.trim());
        return m ? { rel: m[1]!, to: m[2]! } : null;
      }
      if (!v || typeof v !== 'object') return null;
      const item = v as Record<string, unknown>;
      const rel = String(item.rel ?? item.relation ?? '').trim();
      const to = String(item.to ?? item.target ?? '').trim();
      return rel && to ? { rel, to } : null;
    })
    .filter((x): x is { rel: string; to: string } => x !== null);
}

function toSources(value: unknown): ReviewResearchFrontmatter['sources'] {
  if (!Array.isArray(value)) return [];
  return value
    .map((v) => {
      if (typeof v === 'string') return v.trim() ? { url: v.trim() } : null;
      if (!v || typeof v !== 'object') return null;
      const item = v as Record<string, unknown>;
      const source: ReviewResearchFrontmatter['sources'][number] = {};
      if (item.url) source.url = String(item.url).trim();
      if (item.title) source.title = String(item.title).trim();
      if (item.date) source.date = String(item.date).trim();
      if (item.note) source.note = String(item.note).trim();
      return Object.keys(source).length > 0 ? source : null;
    })
    .filter((x): x is ReviewResearchFrontmatter['sources'][number] => x !== null);
}

function toOrigin(value: unknown): ReviewResearchFrontmatter['origin'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const item = value as Record<string, unknown>;
  const origin: ReviewResearchFrontmatter['origin'] = {};
  for (const key of ['mr', 'report', 'topic', 'run', 'worker', 'repo', 'commit'] as const) {
    if (item[key]) origin[key] = String(item[key]);
  }
  return origin;
}

/**
 * @purpose Serialize a note into markdown frontmatter + body deterministically.
 * @param note Parsed note.
 * @returns Markdown file content.
 */
export function serializeResearchNode(note: ReviewResearchNote): string {
  const frontmatter = {
    schema: note.schema ?? 1,
    id: note.id,
    type: note.type,
    status: note.status,
    title: note.title,
    aliases: note.aliases,
    tags: note.tags,
    confidence: note.confidence,
    relations: note.relations,
    sources: note.sources,
    origin: note.origin,
    created: note.created,
    updated: note.updated,
    researched: note.researched,
    verified: note.verified,
  };
  for (const key of Object.keys(frontmatter) as Array<keyof typeof frontmatter>) {
    if (frontmatter[key] === undefined) delete frontmatter[key];
  }
  const yaml = stringifyYaml(frontmatter, { lineWidth: 0 }).trimEnd();
  return `---\n${yaml}\n---\n\n${note.body.trim()}\n`;
}

/**
 * @purpose Build default markdown body for a new node with stable headings.
 * @param note Core note fields.
 * @param [sections] Optional section overrides by heading.
 * @returns Rendered markdown body.
 */
export function renderResearchNodeBody(
  note: Pick<
    ReviewResearchNote,
    'title' | 'type' | 'summary' | 'relations' | 'sources' | 'origin' | 'tags'
  >,
  sections: Record<string, string> = {}
): string {
  const section = (name: string, fallback: string): string => {
    const value = sections[name];
    return value && value.trim() !== '' ? value.trim() : fallback;
  };
  const relationLines =
    note.relations.length > 0
      ? note.relations.map((r) => `- \`${r.rel}\` → [[${r.to}]]`).join('\n')
      : 'n/a — связей пока нет.';
  const sourceLines =
    note.sources.length > 0
      ? note.sources
          .map((s) =>
            s.url
              ? `- ${s.url}${s.title ? ` — ${s.title}` : ''}${s.date ? ` (${s.date})` : ''}`
              : `- ${s.title ?? s.note ?? 'источник без URL'}`
          )
          .join('\n')
      : 'n/a — внешние источники не указаны.';
  const originLine = Object.entries(note.origin)
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}: ${v}`)
    .join('; ');
  return `# ${note.title}

## Суть

${section('Суть', note.summary || 'n/a — суть не заполнена.')}

## Границы применимости

${section('Границы применимости', 'n/a — границы не указаны.')}

## Признаки

${section('Признаки', 'n/a — признаки не указаны.')}

## Как проверить

${section('Как проверить', 'n/a — проверки не указаны.')}

## Практика / решение

${section('Практика / решение', 'n/a — практика не указана.')}

## Риски и компромиссы

${section('Риски и компромиссы', 'n/a — риски не указаны.')}

## Связи

${section('Связи', relationLines)}

## Источники и происхождение

${section('Источники и происхождение', `${sourceLines}${originLine ? `\n\nПроисхождение: ${originLine}` : ''}`)}

## Открытые вопросы

${section('Открытые вопросы', 'n/a — открытых вопросов нет.')}
`;
}

/**
 * @purpose Parse taxonomy synonym table into normalized term synonym map.
 * @param root Vault root.
 * @returns Map term -> sorted synonym tokens.
 */
export function readTaxonomySynonyms(root: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  const taxonomyPath = vaultAbsPath(root, 'taxonomy.md');
  if (!existsSync(taxonomyPath)) return map;
  let text = '';
  try {
    text = readFileSync(taxonomyPath, 'utf8');
  } catch {
    return map;
  }
  const section = researchSection(text, 'Синонимы');
  for (const line of section.split('\n')) {
    if (!line.trim().startsWith('|')) continue;
    if (/^\|\s*-/.test(line.trim())) continue;
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells.length < 2 || /канон/i.test(cells[0]!)) continue;
    const head = cells[0]!.replace(/`/g, '').trim();
    const aliases = cells[1]!
      .split(/[,;]/)
      .map((x) => x.replace(/`/g, '').trim())
      .filter(Boolean);
    const headTokens = researchTokensOf(head);
    const aliasTokens = aliases.flatMap((a) => researchTokensOf(a));
    const relatedAll = [...headTokens, ...aliasTokens];
    for (const token of new Set(relatedAll)) {
      const related = new Set<string>(relatedAll);
      related.delete(token);
      if (related.size > 0) {
        const prev = new Set(map.get(token) ?? []);
        for (const r of related) prev.add(r);
        map.set(token, [...prev].sort());
      }
    }
  }
  return map;
}

/**
 * @purpose Initialize the markdown research vault scaffold (idempotent).
 * @param root Vault root.
 * @returns Created paths and root.
 */
export function initResearchVault(root: string): {
  ok: true;
  root: string;
  created: string[];
} {
  const created: string[] = [];
  mkdirSync(root, { recursive: true });
  const dirs = [
    'maps',
    ...Object.values(RESEARCH_NODE_DIRS)
      .filter((d) => d !== 'maps')
      .map((d) => `nodes/${d}`),
    RESEARCH_INDEX_DIR,
    RESEARCH_ARCHIVE_DIR,
  ];
  for (const dir of dirs) {
    const abs = join(root, ...dir.split('/'));
    if (!existsSync(abs)) {
      mkdirSync(abs, { recursive: true });
      created.push(dir);
    }
  }
  const readme = vaultAbsPath(root, 'README.md');
  if (!existsSync(readme)) {
    writeFileSync(readme, DEFAULT_RESEARCH_README, 'utf8');
    created.push('README.md');
  }
  const taxonomy = vaultAbsPath(root, 'taxonomy.md');
  if (!existsSync(taxonomy)) {
    writeFileSync(taxonomy, DEFAULT_RESEARCH_TAXONOMY, 'utf8');
    created.push('taxonomy.md');
  }
  return { ok: true, root, created };
}

/**
 * @purpose Ensure a normalized token list is unique and sorted.
 * @param values Iterable of strings.
 * @returns Sorted unique array.
 */
export function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

/**
 * @purpose Default README content written by init.
 */
export const DEFAULT_RESEARCH_README = `# Review Research Base

Persistent markdown knowledge graph for agent-inbox research.

- \`nodes/\` — atomic knowledge nodes (concepts, patterns, pitfalls, practices, sources, cases, decisions).
- \`maps/\` — Map of Content (MOC) notes that group related nodes.
- \`taxonomy.md\` — node/relation vocabulary and RU/EN synonyms.
- \`.index/\` — generated deterministic index; safe to delete and rebuild.

Main commands:

\`\`\`bash
npx gennady research reindex
npx gennady research search "keywords" --json
npx gennady research brief "question" --json
npx gennady research show PAT-0001 --json
npx gennady research links PAT-0001 --depth 2 --json
npx gennady research add --type pattern --title "..." --summary "..."
npx gennady research upsert --json
npx gennady research ingest <research.md> --report <dir> --ref <ref>
npx gennady research freshness
npx gennady research verify <ID>
npx gennady research repair
npx gennady research validate
\`\`\`

Research nodes carry a mandatory \`researched\` date (and optional \`verified\`); freshness is
non-aggressive by default: \`verify\` after 30 days, \`stale\` after 90 days, plus changed repository
anchors for code-grounded nodes. \`research brief\` surfaces freshness markers and suggested
actuality checks; \`research verify <ID>\` records a manual actuality re-check.

Search is deterministic: normalization (NFKC, lowercase, ё→е), aliases, field-weighted BM25-like
ranking, graph neighbors, and explicit retrieval commands. AI works on top of \`brief\`; the base
itself never loses data and has no external database dependency.
`;

/**
 * @purpose Default taxonomy written by init.
 */
export const DEFAULT_RESEARCH_TAXONOMY = `# Research Base Taxonomy

## Типы узлов

| Тип | Префикс | Папка | Назначение |
| --- | --- | --- | --- |
| concept | CON | concepts | Идея, механизм, сущность |
| pattern | PAT | patterns | Повторяемое архитектурное/инженерное решение |
| pitfall | PIT | pitfalls | Типичная ошибка и её признаки |
| practice | PRA | practices | Практика/процесс проверки или разработки |
| source | SRC | sources | Внешний источник и его основные утверждения |
| case | CASE | cases | Разобранный кейс или результат ресёрча |
| decision | DEC | decisions | Принятое решение/вывод |
| map | MAP | maps | MOC-карта связанных узлов |

## Статусы и уверенность

- Статус: \`active\` | \`needs-review\` | \`deprecated\`
- Уверенность: \`high\` | \`medium\` | \`low\`

## Типы связей

\`supports\`, \`supported_by\`, \`contradicts\`, \`depends_on\`, \`applies_to\`, \`mitigates\`, \`causes\`, \`supersedes\`, \`refines\`,
\`example_of\`, \`related\`, \`informs\`, \`informed_by\`, \`cites\`, \`covers\`

## Синонимы

| Канон | Алиасы |
| --- | --- |
| retry | повтор, ретрай, повторная попытка |
| idempotency | идемпотентность, идемпотентный |
| timeout | таймаут, тайм-аут, ограничение времени |
| concurrency | конкурентность, параллельность, гонка |
| observability | наблюдаемость, логирование, телеметрия |
| compatibility | совместимость, обратная совместимость, breaking change |
| duplication | дублирование, дубль, копипаст |
| scalability | масштабируемость, второй экземпляр |
| race condition | гонка, состояние гонки, race |
| source of truth | источник истины, владелец данных |
`;
