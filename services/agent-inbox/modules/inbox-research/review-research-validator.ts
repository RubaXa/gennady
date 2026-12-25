// @file: Deterministic validation/lint and stats for the review-research markdown graph.
// @consumers: research CLI
// @tasks: N/A

import { existsSync } from 'node:fs';
import {
  RESEARCH_NODE_DIRS,
  listResearchMarkdownFiles,
  parseResearchFrontmatter,
  parseResearchNodeAt,
  readResearchText,
  researchSection,
  researchTypeOfId,
} from './review-research-vault.ts';
import {
  isPlaceholderResearchValue,
  normalizeResearchKey,
  tokenizeResearchText,
} from './review-research-text.ts';
import type {
  ReviewResearchIssue,
  ReviewResearchStats,
  ReviewResearchValidationResult,
} from './types/review-research-index.type.ts';
import type {
  ReviewResearchNote,
  ReviewResearchNodeType,
} from './types/review-research-node.type.ts';

const NODE_TYPES: ReviewResearchNodeType[] = [
  'concept',
  'pattern',
  'pitfall',
  'practice',
  'source',
  'case',
  'decision',
  'map',
];
const STATUSES = new Set(['active', 'needs-review', 'deprecated']);
const CONFIDENCES = new Set(['high', 'medium', 'low']);
const RELATION_TYPES = new Set([
  'supports',
  'supported_by',
  'contradicts',
  'depends_on',
  'applies_to',
  'mitigates',
  'causes',
  'supersedes',
  'refines',
  'example_of',
  'related',
  'informs',
  'informed_by',
  'cites',
  'covers',
]);
const ID_RE = /^[A-Z]{3,4}-\d{4}$/;
const WIKILINK_RE = /\[\[([A-Z]{3,4}-\d{4})(?:\|[^\]]+)?\]\]/g;
const PLACEHOLDER_MARKER_RE = /(?:<!--\s*(?:FILL|TODO)\b|\bFILL:\s*research worker\b)/i;

function noteSections(body: string): Array<{ heading: string; text: string }> {
  const out: Array<{ heading: string; text: string }> = [];
  for (const match of body.matchAll(/^##\s+(.+)$/gm)) {
    const heading = match[1]!.trim();
    const start = (match.index ?? 0) + match[0].length;
    const rest = body.slice(start);
    const next = rest.search(/^##\s+/m);
    out.push({ heading, text: (next === -1 ? rest : rest.slice(0, next)).trim() });
  }
  return out;
}

/**
 * @purpose Validate schema, links, provenance and duplicates in the research vault.
 * @param root Research vault root.
 * @param [opts] `lint` adds orphan/structural warnings.
 * @returns Errors/warnings and stats; `ok` is false when any error exists.
 */
export function validateResearchVault(
  root: string,
  opts: { lint?: boolean } = {}
): ReviewResearchValidationResult {
  const issues: ReviewResearchIssue[] = [];
  if (!existsSync(root)) {
    return {
      ok: false,
      issues: [
        {
          severity: 'error',
          code: 'VAULT_MISSING',
          path: root,
          message: `research vault not found: ${root}`,
        },
      ],
      errors: 1,
      warnings: 0,
    };
  }
  const files = listResearchMarkdownFiles(root);
  const notes: ReviewResearchNote[] = [];
  const seenIds = new Map<string, string>();
  const seenAliases = new Map<string, { id: string; path: string }>();

  for (const relPath of files) {
    const content = readResearchText(root, relPath);
    const { data } = parseResearchFrontmatter(content);
    const note = parseResearchNodeAt(root, relPath);
    notes.push(note);
    const rawType = String(data.type ?? '').trim();
    if (!NODE_TYPES.includes(rawType as ReviewResearchNodeType)) {
      issues.push({
        severity: 'error',
        code: 'INVALID_TYPE',
        path: relPath,
        message: `invalid type: ${rawType || 'missing'}`,
      });
    }
    if (!note.id || !ID_RE.test(note.id)) {
      issues.push({
        severity: 'error',
        code: 'INVALID_ID',
        path: relPath,
        message: `invalid ID: ${note.id || 'missing'} (expected PREFIX-NNNN)`,
      });
    }
    const idType = note.id ? researchTypeOfId(note.id) : undefined;
    if (idType && rawType && idType !== rawType) {
      issues.push({
        severity: 'error',
        code: 'TYPE_PREFIX_MISMATCH',
        path: relPath,
        message: `ID ${note.id} implies type ${idType}, frontmatter says ${rawType}`,
      });
    }
    if (note.id) {
      if (seenIds.has(note.id)) {
        issues.push({
          severity: 'error',
          code: 'DUPLICATE_ID',
          path: relPath,
          message: `duplicate ID ${note.id} (already in ${seenIds.get(note.id)})`,
        });
      } else {
        seenIds.set(note.id, relPath);
      }
    }
    if (!note.title) {
      issues.push({
        severity: 'error',
        code: 'MISSING_TITLE',
        path: relPath,
        message: 'title is required',
      });
    }
    const rawStatus = String(data.status ?? '').trim();
    if (!STATUSES.has(rawStatus)) {
      issues.push({
        severity: 'error',
        code: 'INVALID_STATUS',
        path: relPath,
        message: `invalid status: ${rawStatus || 'missing'} (active|needs-review|deprecated)`,
      });
    }
    const rawConfidence = String(data.confidence ?? '').trim();
    if (rawConfidence && !CONFIDENCES.has(rawConfidence)) {
      issues.push({
        severity: 'error',
        code: 'INVALID_CONFIDENCE',
        path: relPath,
        message: `invalid confidence: ${rawConfidence} (high|medium|low)`,
      });
    }
    const expectedDir = `${note.type === 'map' ? '' : 'nodes/'}${RESEARCH_NODE_DIRS[note.type]}/`;
    if (relPath.startsWith('nodes/') && !relPath.startsWith(expectedDir) && note.type !== 'map') {
      issues.push({
        severity: 'warning',
        code: 'WRONG_DIRECTORY',
        path: relPath,
        message: `node type ${note.type} should live under ${expectedDir}`,
      });
    }
    if (!note.body.includes('## Суть')) {
      issues.push({
        severity: 'error',
        code: 'MISSING_SUMMARY_SECTION',
        path: relPath,
        message: 'required section ## Суть is missing',
      });
    }
    if (!note.summary) {
      issues.push({
        severity: 'error',
        code: 'EMPTY_SUMMARY',
        path: relPath,
        message: '## Суть is empty',
      });
    }
    if (PLACEHOLDER_MARKER_RE.test(note.body)) {
      issues.push({
        severity: 'error',
        code: 'PLACEHOLDER_CONTENT',
        path: relPath,
        message: 'node contains FILL/TODO scaffold placeholders',
      });
    }
    if (isPlaceholderResearchValue(researchSection(note.body, 'Суть'))) {
      issues.push({
        severity: 'error',
        code: 'PLACEHOLDER_SECTION',
        path: relPath,
        message: '## Суть is empty or a placeholder',
      });
    }
    if (note.status === 'active' && note.type !== 'map') {
      if (!note.researched || note.researched.trim() === '') {
        issues.push({
          severity: 'error',
          code: 'MISSING_RESEARCH_DATE',
          path: relPath,
          message: 'active research node must have frontmatter researched date',
        });
      } else if (!Number.isFinite(Date.parse(note.researched))) {
        issues.push({
          severity: 'error',
          code: 'INVALID_RESEARCH_DATE',
          path: relPath,
          message: `invalid researched date: ${note.researched}`,
        });
      }
    }
    if (note.verified && !Number.isFinite(Date.parse(note.verified))) {
      issues.push({
        severity: 'error',
        code: 'INVALID_VERIFY_DATE',
        path: relPath,
        message: `invalid verified date: ${note.verified}`,
      });
    }
    const sectionBodies = new Map<string, string>();
    for (const section of noteSections(note.body)) {
      const normalized = section.text.replace(/\s+/g, ' ').trim();
      if (isPlaceholderResearchValue(normalized) || normalized.length < 80) continue;
      const previous = sectionBodies.get(normalized);
      if (previous) {
        issues.push({
          severity: 'error',
          code: 'DUPLICATE_SECTION_CONTENT',
          path: relPath,
          message: `## ${section.heading} duplicates ## ${previous}`,
        });
      } else {
        sectionBodies.set(normalized, section.heading);
      }
    }
    if (opts.lint) {
      for (const heading of [
        'Границы применимости',
        'Признаки',
        'Как проверить',
        'Связи',
        'Источники и происхождение',
        'Открытые вопросы',
      ]) {
        if (!note.body.includes(`## ${heading}`)) {
          issues.push({
            severity: 'warning',
            code: 'MISSING_SECTION',
            path: relPath,
            message: `recommended section ## ${heading} is missing`,
          });
        }
      }
    }
    if (note.type === 'source' && note.sources.every((s) => !s.url)) {
      issues.push({
        severity: 'error',
        code: 'SOURCE_NO_URL',
        path: relPath,
        message: 'source node must carry at least one source URL',
      });
    }
    if (note.type !== 'map' && note.type !== 'source' && note.status === 'active') {
      if (note.sources.length === 0 && Object.values(note.origin).every((v) => !v)) {
        issues.push({
          severity: 'warning',
          code: 'MISSING_PROVENANCE',
          path: relPath,
          message: 'active node has neither sources nor origin provenance',
        });
      }
    }
    const identityKeys = new Set<string>();
    if (note.title && note.type !== 'case') identityKeys.add(normalizeResearchKey(note.title));
    if (note.type !== 'case') {
      for (const alias of note.aliases) identityKeys.add(normalizeResearchKey(alias));
    }
    for (const key of identityKeys) {
      if (!key) continue;
      const prev = seenAliases.get(key);
      if (prev && prev.id !== note.id) {
        issues.push({
          severity: 'error',
          code: 'DUPLICATE_ALIAS',
          path: relPath,
          message: `normalized alias/title "${key}" duplicates ${prev.id} (${prev.path})`,
        });
      } else if (!prev) {
        seenAliases.set(key, { id: note.id, path: relPath });
      }
    }
  }

  for (const note of notes) {
    for (const relation of note.relations) {
      if (!RELATION_TYPES.has(relation.rel)) {
        issues.push({
          severity: 'error',
          code: 'UNKNOWN_RELATION',
          path: note.path,
          message: `relation type ${relation.rel} is not in taxonomy.md`,
        });
      }
      if (!seenIds.has(relation.to)) {
        issues.push({
          severity: 'error',
          code: 'BROKEN_RELATION',
          path: note.path,
          message: `relation ${relation.rel} targets missing node ${relation.to}`,
        });
      }
    }
    let m: RegExpExecArray | null;
    const re = new RegExp(WIKILINK_RE.source, 'g');
    while ((m = re.exec(note.body)) !== null) {
      if (!seenIds.has(m[1]!)) {
        issues.push({
          severity: 'error',
          code: 'BROKEN_WIKILINK',
          path: note.path,
          message: `wikilink target ${m[1]} not found`,
        });
      }
    }
  }

  if (opts.lint) {
    const degree = new Map<string, number>();
    for (const note of notes) {
      if (!degree.has(note.id)) degree.set(note.id, 0);
      for (const rel of note.relations) {
        degree.set(note.id, (degree.get(note.id) ?? 0) + 1);
        degree.set(rel.to, (degree.get(rel.to) ?? 0) + 1);
      }
    }
    for (const note of notes) {
      if (note.type !== 'map' && (degree.get(note.id) ?? 0) === 0) {
        issues.push({
          severity: 'warning',
          code: 'ORPHAN_NODE',
          path: note.path,
          message: `node ${note.id} has no graph relations`,
        });
      }
    }
  }

  const stats = statsFromNotes(notes);
  return {
    ok: !issues.some((i) => i.severity === 'error'),
    issues,
    errors: issues.filter((i) => i.severity === 'error').length,
    warnings: issues.filter((i) => i.severity === 'warning').length,
    stats,
  };
}

function statsFromNotes(notes: ReviewResearchNote[]): ReviewResearchStats {
  const terms = new Set<string>();
  let edges = 0;
  for (const note of notes) {
    edges += note.relations.length;
    for (const text of [note.title, ...note.aliases, ...note.tags, note.summary, note.body]) {
      for (const t of tokenizeResearchText(text)) terms.add(t);
    }
  }
  return {
    files: notes.length,
    nodes: notes.length,
    terms: terms.size,
    edges,
    needsReview: notes.filter((n) => n.status === 'needs-review').length,
    deprecated: notes.filter((n) => n.status === 'deprecated').length,
    withoutProvenance: notes.filter(
      (n) => n.sources.length === 0 && Object.values(n.origin).every((v) => !v)
    ).length,
    brokenLinks: notes.reduce(
      (sum, n) => sum + n.relations.filter((r) => !notes.some((x) => x.id === r.to)).length,
      0
    ),
  };
}
