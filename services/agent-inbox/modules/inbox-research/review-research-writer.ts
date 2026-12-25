// @file: Mutations for review-research: add/upsert nodes, typed links, research.md ingest and import.
// @consumers: research CLI
// @tasks: N/A

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import { buildResearchIndex, isKnowledgeNodeType } from './review-research-indexer.ts';
import {
  extractResearchSummary,
  initResearchVault,
  listResearchMarkdownFiles,
  parseResearchNodeAt,
  renderResearchNodeBody,
  replaceResearchSection,
  researchIdPrefix,
  researchNodePath,
  researchSection,
  researchTypeOfId,
  serializeResearchNode,
  sortedUnique,
  writeResearchText,
} from './review-research-vault.ts';
import {
  deriveResearchTags,
  isPlaceholderResearchValue,
  normalizeResearchKey,
  stripResearchHtmlComments,
} from './review-research-text.ts';
import { repoMetadataFromReport, resolveGitRepoRoot } from './review-research-freshness.ts';
import type { ReviewResearchMutationResult } from './types/review-research-index.type.ts';
import type {
  ReviewResearchConfidence,
  ReviewResearchNodeInput,
  ReviewResearchNodeType,
  ReviewResearchNote,
  ReviewResearchOrigin,
  ReviewResearchRelation,
  ReviewResearchSource,
  ReviewResearchStatus,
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
const STATUSES: ReviewResearchStatus[] = ['active', 'needs-review', 'deprecated'];
const CONFIDENCES: ReviewResearchConfidence[] = ['high', 'medium', 'low'];

function isNodeType(value: string): value is ReviewResearchNodeType {
  return (NODE_TYPES as string[]).includes(value);
}
function isStatus(value: string): value is ReviewResearchStatus {
  return (STATUSES as string[]).includes(value);
}
function isConfidence(value: string): value is ReviewResearchConfidence {
  return (CONFIDENCES as string[]).includes(value);
}

function allNotes(root: string): ReviewResearchNote[] {
  return listResearchMarkdownFiles(root).map((rel) => parseResearchNodeAt(root, rel));
}

function nextId(root: string, type: ReviewResearchNodeType): string {
  const prefix = researchIdPrefix(type);
  let max = 0;
  for (const note of allNotes(root)) {
    if (!note.id.startsWith(`${prefix}-`)) continue;
    const num = Number(note.id.slice(prefix.length + 1));
    if (Number.isFinite(num) && num > max) max = num;
  }
  return `${prefix}-${String(max + 1).padStart(4, '0')}`;
}

function normalizeInput(input: ReviewResearchNodeInput): {
  type: ReviewResearchNodeType;
  status: ReviewResearchStatus;
  title: string;
  aliases: string[];
  tags: string[];
  confidence: ReviewResearchConfidence;
  relations: ReviewResearchRelation[];
  sources: ReviewResearchSource[];
  origin: ReviewResearchOrigin;
  researched?: string;
  verified?: string;
  summary: string;
  sections: Record<string, string>;
  body?: string;
} {
  const type = String(input.type ?? 'concept').trim();
  if (!isNodeType(type)) throw new Error(`invalid node type: ${type}`);
  const status = String(input.status ?? 'active') as ReviewResearchStatus;
  if (!isStatus(status)) throw new Error(`invalid status: ${status}`);
  const confidence = String(input.confidence ?? 'medium') as ReviewResearchConfidence;
  if (!isConfidence(confidence)) throw new Error(`invalid confidence: ${confidence}`);
  const title = String(input.title ?? '').trim();
  if (!title) throw new Error('title is required');
  const aliases = sortedUnique((input.aliases ?? []).map((a) => String(a).trim()).filter(Boolean));
  const tags = sortedUnique(
    (input.tags ?? []).map((t) => normalizeResearchKey(String(t))).filter(Boolean)
  );
  const relations = uniqueRelations(input.relations ?? []);
  const sources = uniqueSources(input.sources ?? []);
  const origin: ReviewResearchOrigin = {};
  for (const key of ['mr', 'report', 'topic', 'run', 'worker', 'repo', 'commit'] as const) {
    const value = input.origin?.[key];
    if (value) origin[key] = String(value);
  }
  const sections: Record<string, string> = {};
  for (const [key, value] of Object.entries(input.sections ?? {})) {
    sections[key] = String(value ?? '');
  }
  return {
    type,
    status,
    title,
    aliases,
    tags,
    confidence,
    relations,
    sources,
    origin,
    researched: input.researched ? String(input.researched).trim() : undefined,
    verified: input.verified ? String(input.verified).trim() : undefined,
    summary: String(input.summary ?? '').trim(),
    sections,
    body: input.body,
  };
}

function uniqueRelations(relations: ReviewResearchRelation[]): ReviewResearchRelation[] {
  const map = new Map<string, ReviewResearchRelation>();
  for (const raw of relations) {
    const rel = String(raw.rel ?? '').trim();
    const to = String(raw.to ?? '').trim();
    if (!rel || !to) continue;
    map.set(`${rel}\u0000${to}`, { rel, to });
  }
  return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => value);
}

function uniqueSources(sources: ReviewResearchSource[]): ReviewResearchSource[] {
  const map = new Map<string, ReviewResearchSource>();
  for (const raw of sources) {
    const source: ReviewResearchSource = {};
    if (raw.url) source.url = String(raw.url).trim();
    if (raw.title) source.title = String(raw.title).trim();
    if (raw.date) source.date = String(raw.date).trim();
    if (raw.note) source.note = String(raw.note).trim();
    if (Object.keys(source).length === 0) continue;
    const key =
      source.url ?? `${source.title ?? ''}\u0000${source.date ?? ''}\u0000${source.note ?? ''}`;
    map.set(key, source);
  }
  return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => value);
}

function mergeOrigin(
  existing: ReviewResearchOrigin,
  input: ReviewResearchOrigin
): ReviewResearchOrigin {
  const merged: ReviewResearchOrigin = { ...existing };
  for (const key of ['mr', 'report', 'topic', 'run', 'worker', 'repo', 'commit'] as const) {
    if (!merged[key] && input[key]) merged[key] = input[key];
  }
  return merged;
}

function mergeNote(
  existing: ReviewResearchNote,
  input: ReturnType<typeof normalizeInput>
): ReviewResearchNote {
  const now = new Date().toISOString();
  const merged: ReviewResearchNote = {
    schema: existing.schema ?? 1,
    id: existing.id,
    type: input.type,
    status: input.status || existing.status,
    title: input.title || existing.title,
    aliases: sortedUnique([...existing.aliases, ...input.aliases]),
    tags: sortedUnique([...existing.tags, ...input.tags]),
    confidence: input.confidence,
    relations: uniqueRelations([...existing.relations, ...input.relations]),
    sources: uniqueSources([...existing.sources, ...input.sources]),
    origin: mergeOrigin(existing.origin, input.origin),
    summary: input.summary || existing.summary,
    created: existing.created ?? now,
    updated: now,
    researched: input.researched || existing.researched || existing.created || now,
    verified: input.verified ?? existing.verified,
    path: existing.path,
    body: existing.body,
    contentHash: '',
    headings: existing.headings,
  };
  if (input.body !== undefined) {
    merged.body = input.body.trim();
  } else {
    let body = existing.body;
    const sectionNames = [
      'Суть',
      'Границы применимости',
      'Признаки',
      'Как проверить',
      'Практика / решение',
      'Риски и компромиссы',
      'Связи',
      'Источники и происхождение',
      'Открытые вопросы',
    ];
    const provided: Record<string, string> = { ...input.sections };
    if (input.summary && !provided['Суть']) provided['Суть'] = input.summary;
    for (const name of sectionNames) {
      if (provided[name] !== undefined) body = replaceResearchSection(body, name, provided[name]!);
    }
    if (merged.title !== existing.title) {
      body = body.replace(/^#\s+.*$/m, `# ${merged.title}`);
    }
    if (input.relations.length > 0 && provided['Связи'] === undefined) {
      const relationLines =
        merged.relations.length > 0
          ? merged.relations.map((r) => `- \`${r.rel}\` → [[${r.to}]]`).join('\n')
          : 'n/a — связей пока нет.';
      body = replaceResearchSection(body, 'Связи', relationLines);
    }
    if (input.sources.length > 0 && provided['Источники и происхождение'] === undefined) {
      const sourceLines = merged.sources
        .map((s) =>
          s.url
            ? `- ${s.url}${s.title ? ` — ${s.title}` : ''}${s.date ? ` (${s.date})` : ''}`
            : `- ${s.title ?? s.note ?? 'источник без URL'}`
        )
        .join('\n');
      const originLine = Object.entries(merged.origin)
        .filter(([, v]) => v)
        .map(([k, v]) => `${k}: ${v}`)
        .join('; ');
      body = replaceResearchSection(
        body,
        'Источники и происхождение',
        `${sourceLines || 'n/a — внешние источники не указаны.'}${originLine ? `\n\nПроисхождение: ${originLine}` : ''}`
      );
    }
    merged.body = body;
  }
  merged.summary = extractResearchSummary(merged.body) || researchSummaryOf(merged);
  merged.contentHash = '';
  return merged;
}

function researchSummaryOf(note: ReviewResearchNote): string {
  if (note.summary) return note.summary;
  const section = researchSection(note.body, 'Суть').trim();
  return section ? section.replace(/\s+/g, ' ').slice(0, 320) : '';
}

function findExisting(
  root: string,
  input: ReviewResearchNodeInput,
  normalized?: ReturnType<typeof normalizeInput>
): { note: ReviewResearchNote; by: string } | null {
  const notes = allNotes(root);
  if (input.id) {
    const hit = notes.find((n) => n.id === input.id);
    return hit ? { note: hit, by: 'id' } : null;
  }
  if (input.type === 'case' || normalized?.type === 'case') return null;
  const urls = new Set((input.sources ?? []).map((s) => s.url).filter(Boolean));
  if ((input.type === 'source' || normalized?.type === 'source') && urls.size > 0) {
    const byUrl = notes.find(
      (n) => n.type === 'source' && n.sources.some((s) => s.url && urls.has(s.url))
    );
    return byUrl ? { note: byUrl, by: 'source-url' } : null;
  }
  const titleKey = normalizeKey(input.title ?? '');
  if (titleKey) {
    const byAlias = notes.find((n) => {
      if (input.type && n.type !== input.type) {
        const bothKnowledge = isKnowledgeNodeType(input.type) && isKnowledgeNodeType(n.type);
        if (!bothKnowledge) return false;
      }
      return (
        normalizeKey(n.title) === titleKey || n.aliases.some((a) => normalizeKey(a) === titleKey)
      );
    });
    if (byAlias) return { note: byAlias, by: 'title/alias' };
  }
  return null;
}

function normalizeKey(value: string): string {
  return normalizeResearchKey(value);
}

function comparableNote(note: ReviewResearchNote): string {
  return JSON.stringify({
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
    origin: Object.fromEntries(
      Object.entries(note.origin)
        .filter(([, value]) => value)
        .sort(([a], [b]) => a.localeCompare(b))
    ),
    summary: note.summary,
    created: note.created,
    researched: note.researched,
    verified: note.verified,
    path: note.path,
    body: note.body,
    headings: note.headings,
  });
}

function writeNode(root: string, note: ReviewResearchNote): string {
  writeResearchText(root, note.path, serializeResearchNode(note));
  return note.path;
}

function buildCreatedNote(
  root: string,
  input: ReviewResearchNodeInput,
  normalized: ReturnType<typeof normalizeInput>
): ReviewResearchNote {
  let id = String(input.id ?? '').trim();
  if (!id) id = nextId(root, normalized.type);
  const idType = researchTypeOfId(id);
  if (!idType) throw new Error(`invalid ID prefix: ${id}`);
  if (idType !== normalized.type) {
    throw new Error(`ID ${id} prefix does not match type ${normalized.type}`);
  }
  const existing = allNotes(root).find((n) => n.id === id);
  if (existing) throw new Error(`node ${id} already exists (use upsert or pick another ID)`);
  const now = new Date().toISOString();
  const body =
    input.body !== undefined
      ? input.body.trim()
      : renderResearchNodeBody(
          {
            title: normalized.title,
            type: normalized.type,
            summary: normalized.summary,
            relations: normalized.relations,
            sources: normalized.sources,
            origin: normalized.origin,
            tags: normalized.tags,
          },
          {
            ...(normalized.summary ? { Суть: normalized.summary } : {}),
            ...normalized.sections,
          }
        );
  const path = researchNodePath(normalized.type, id, normalized.title);
  const summary = normalized.summary || researchSection(body, 'Суть').trim().slice(0, 320);
  return {
    schema: 1,
    id,
    type: normalized.type,
    status: normalized.status,
    title: normalized.title,
    aliases: normalized.aliases,
    tags: normalized.tags,
    confidence: normalized.confidence,
    relations: normalized.relations,
    sources: normalized.sources,
    origin: normalized.origin,
    created: now,
    updated: now,
    researched: normalized.researched ?? now,
    verified: normalized.verified,
    path,
    body,
    contentHash: '',
    summary,
    headings: [],
  };
}

function finalizeResult(
  root: string,
  action: ReviewResearchMutationResult['action'],
  ids: string[],
  paths: string[],
  extra: Partial<ReviewResearchMutationResult> = {},
  refresh = true
): ReviewResearchMutationResult {
  if (refresh) buildResearchIndex(root, { incremental: true });
  return {
    ok: true,
    action,
    ids,
    paths,
    howToGet: ids.map(
      (id) => `npx tsx ~/Developer/gennady/cli/gennady.ts research show ${id} --json`
    ),
    ...extra,
  };
}

/**
 * @purpose Add a new node to the markdown graph and refresh the derived index.
 * @param root Research vault root.
 * @param input Node fields.
 * @returns Mutation result with stable ID/path and retrieval command.
 */
export function addResearchNode(
  root: string,
  input: ReviewResearchNodeInput
): ReviewResearchMutationResult {
  initResearchVault(root);
  const normalized = normalizeInput(input);
  const note = buildCreatedNote(root, input, normalized);
  writeNode(root, note);
  return finalizeResult(root, 'created', [note.id], [note.path], {
    nodes: [{ id: note.id, action: 'created', title: note.title, path: note.path }],
  });
}

/**
 * @purpose Create or update a node, deduplicating by ID/title/alias/source URL.
 * @param root Research vault root.
 * @param input Node fields.
 * @returns Mutation result showing created/updated action and dedup source.
 */
export function upsertResearchNode(
  root: string,
  input: ReviewResearchNodeInput
): ReviewResearchMutationResult {
  initResearchVault(root);
  let effective = input;
  if (input.id !== undefined && String(input.id).trim() !== '') {
    const id = String(input.id).trim();
    if (!researchTypeOfId(id)) throw new Error(`invalid ID: ${id}`);
    const existingById = allNotes(root).find((n) => n.id === id);
    if (existingById) {
      if (input.type !== undefined && input.type !== existingById.type) {
        throw new Error(`ID ${id} prefix does not match type ${input.type}`);
      }
      effective = {
        ...input,
        id,
        title: input.title ?? existingById.title,
        type: input.type ?? existingById.type,
      };
    } else {
      effective = { ...input, id };
    }
  }
  const normalized = normalizeInput(effective);
  const existing = findExisting(root, effective, normalized);
  if (existing) {
    if (input.status === undefined) normalized.status = existing.note.status;
    if (input.type === undefined || isKnowledgeNodeType(existing.note.type)) {
      normalized.type = existing.note.type;
    }
    if (input.title === undefined) normalized.title = existing.note.title;
    if (input.confidence === undefined) normalized.confidence = existing.note.confidence;
    const merged = mergeNote(existing.note, normalized);
    if (comparableNote(merged) === comparableNote(existing.note)) {
      return finalizeResult(
        root,
        'unchanged',
        [existing.note.id],
        [existing.note.path],
        {
          deduplicatedBy: existing.by,
          nodes: [
            {
              id: existing.note.id,
              action: 'unchanged',
              title: existing.note.title,
              path: existing.note.path,
            },
          ],
        },
        false
      );
    }
    writeNode(root, merged);
    return finalizeResult(root, 'updated', [merged.id], [merged.path], {
      deduplicatedBy: existing.by,
      nodes: [{ id: merged.id, action: 'updated', title: merged.title, path: merged.path }],
    });
  }
  const note = buildCreatedNote(root, effective, normalized);
  writeNode(root, note);
  return finalizeResult(root, 'created', [note.id], [note.path], {
    nodes: [{ id: note.id, action: 'created', title: note.title, path: note.path }],
  });
}

/**
 * @purpose Add a typed relation between two existing nodes.
 * @param root Research vault root.
 * @param from Source node ID.
 * @param rel Relation predicate.
 * @param to Target node ID.
 * @returns Mutation result.
 */
export function linkResearchNodes(
  root: string,
  from: string,
  rel: string,
  to: string
): ReviewResearchMutationResult {
  initResearchVault(root);
  const notes = allNotes(root);
  const source = notes.find((n) => n.id === from);
  if (!source) throw new Error(`source node ${from} not found`);
  if (!notes.some((n) => n.id === to)) throw new Error(`target node ${to} not found`);
  const relation = String(rel ?? '').trim();
  if (!relation) throw new Error('relation is required');
  const merged = mergeNote(source, {
    ...normalizeInput({
      type: source.type,
      status: source.status,
      title: source.title,
      confidence: source.confidence,
      relations: [{ rel: relation, to }],
    }),
    aliases: [],
    tags: [],
    sources: [],
    origin: {},
    summary: '',
  });
  if (comparableNote(merged) === comparableNote(source)) {
    return finalizeResult(
      root,
      'unchanged',
      [from, to],
      [source.path],
      {
        nodes: [{ id: from, action: 'unchanged', title: source.title, path: source.path }],
      },
      false
    );
  }
  writeNode(root, merged);
  return finalizeResult(root, 'linked', [from, to], [merged.path], {
    nodes: [{ id: from, action: 'linked', title: source.title, path: merged.path }],
  });
}

type TopicRow = { id: string; title: string; decision: string };

function parseResearchTopics(markdown: string): Map<string, TopicRow> {
  const out = new Map<string, TopicRow>();
  const section = researchSection(markdown, 'Темы ресерча');
  const rows = section
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('|') && !/^\|\s*-/.test(l));
  for (const row of rows.slice(1)) {
    const cells = row
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells.length < 2) continue;
    const topic = cells[0]!.replace(/`/g, '').trim();
    const m = /^(T-\d+)\b[\s—–:.-]*(.*)$/i.exec(topic);
    if (!m) continue;
    const id = m[1]!.toUpperCase();
    out.set(id, {
      id,
      title: (m[2] || topic).trim(),
      decision: (cells[cells.length - 1] ?? '').replace(/`/g, '').trim().toLowerCase(),
    });
  }
  return out;
}

function parseResultBlocks(markdown: string): Array<{ id: string; title: string; body: string }> {
  const section = researchSection(markdown, 'Результаты');
  if (section && !/^n\/a\b/i.test(section) && !/^<!--\s*FILL:/.test(section)) {
    const blocks = parseBlocks(section, /^###\s+(T-\d+)\b[\s—–:.-]*(.*)$/i, false);
    if (blocks.length > 0) return blocks;
  }
  return parseBlocks(markdown, /^##\s+(T-\d+)\b[\s—–:.-]*(.*)$/i, true);
}

function parseBlocks(
  text: string,
  headingRe: RegExp,
  stopAtOtherH2: boolean
): Array<{ id: string; title: string; body: string }> {
  const lines = text.split('\n');
  const blocks: Array<{ id: string; title: string; body: string }> = [];
  let current: { id: string; title: string; lines: string[] } | null = null;
  const flush = (): void => {
    if (!current) return;
    blocks.push({
      id: current.id,
      title: current.title,
      body: current.lines.join('\n').trim(),
    });
    current = null;
  };
  for (const line of lines) {
    const trimmed = line.trim();
    const m = headingRe.exec(trimmed);
    if (m) {
      flush();
      current = { id: m[1]!.toUpperCase(), title: (m[2] ?? '').trim(), lines: [] };
    } else if (stopAtOtherH2 && /^##\s+/.test(trimmed)) {
      flush();
    } else if (current) {
      current.lines.push(line);
    }
  }
  flush();
  return blocks.filter((b) => b.body.length > 0);
}

function anchoredLabel(label: RegExp): RegExp {
  return new RegExp(`^(?:\\*\\*)?\\s*(?:${label.source})`, label.flags.replace(/g/g, ''));
}

function bulletValue(body: string, label: RegExp): string {
  const anchored = anchoredLabel(label);
  for (const line of body.split('\n')) {
    const bullet = /^[-*]\s+(.*)$/.exec(line.trim());
    if (!bullet) continue;
    const content = bullet[1]!;
    const m = anchored.exec(content);
    if (!m) continue;
    const value = content
      .slice(m.index + m[0].length)
      .replace(/^[\s:—–.-]*\**[\s:—–.-]*/, '')
      .trim();
    if (value) return value;
  }
  return '';
}

function extractLabelledBlock(body: string, label: RegExp): string {
  const anchored = anchoredLabel(label);
  const lines = body.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const bullet = /^[-*]\s+(.*)$/.exec(line.trim());
    if (!bullet || /^\s+/.test(line)) continue;
    const content = bullet[1]!;
    const m = anchored.exec(content);
    if (!m) continue;
    const inline = content
      .slice(m.index + m[0].length)
      .replace(/^[\s:—–.-]*\**[\s:—–.-]*/, '')
      .trim();
    const chunk: string[] = inline ? [inline] : [];
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j]!;
      if (/^\s*[-*]\s+/.test(next) && !/^\s+/.test(next)) break;
      if (/^#{1,4}\s+/.test(next.trim())) break;
      chunk.push(next);
    }
    const value = chunk.join('\n').trim();
    if (value) return value;
  }
  return '';
}

function extractHeadingBlock(body: string, heading: RegExp): string {
  const lines = body.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^(#{3,4})\s+(.+)$/.exec(lines[i]!.trim());
    if (!m || !heading.test(m[2]!)) continue;
    const level = m[1]!.length;
    const chunk: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j]!.trim();
      const hm = /^(#{1,4})\s+/.exec(next);
      if (hm && hm[1]!.length <= level) break;
      chunk.push(lines[j]!);
    }
    const value = chunk.join('\n').trim();
    if (value) return value;
  }
  return '';
}

function extractUrls(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s)\]"'>,]+/g) ?? [];
  return sortedUnique(matches.map((u) => u.replace(/[.,;]+$/, '')));
}

function baseIdsFromResearch(markdown: string): string[] {
  const section = researchSection(markdown, 'База знаний');
  const ids = section.match(/\b[A-Z]{3,4}-\d{4}\b/g) ?? [];
  return sortedUnique(ids);
}

type TopicFields = {
  what: string;
  why: string;
  applicability: string;
  boundaries: string;
  risks: string;
  open: string;
  signs: string;
  howToCheck: string;
  practice: string;
};

function extractTopicField(body: string, label: RegExp, heading?: RegExp): string {
  return (
    extractLabelledBlock(body, label) ||
    extractHeadingBlock(body, heading ?? label) ||
    bulletValue(body, label) ||
    ''
  );
}

function parseTopicFields(body: string): TopicFields {
  const whatLabel = /что\s+нашли(?:\s*\([^)]*\))?/i;
  return {
    what: extractTopicField(body, whatLabel) || body.trim(),
    why: extractTopicField(body, /зачем(?:\s*\([^)]*\))?/i),
    applicability: extractTopicField(body, /применимость(?:\s+к\s+MR)?/i),
    boundaries: extractTopicField(body, /границы\s+применимости/i),
    risks: extractTopicField(body, /альтернативы(?:\s+и\s+риски)?/i),
    open: extractTopicField(body, /открытые\s+вопросы/i),
    signs: extractTopicField(body, /признаки/i),
    howToCheck: extractTopicField(body, /как\s+проверить/i),
    practice: extractTopicField(body, /(?:практика\s*\/\s*решение|решение)/i),
  };
}

function isPlaceholderTopic(fields: TopicFields): boolean {
  return isPlaceholderResearchValue(fields.what);
}

function fieldOrNa(value: string, fallback: string): string {
  return value && !isPlaceholderResearchValue(value) ? value : fallback;
}

function topicSections(body: string): Record<string, string> {
  const fields = parseTopicFields(body);
  return {
    Суть: fieldOrNa(fields.what, 'n/a — результаты не содержат описания.'),
    'Границы применимости': fieldOrNa(fields.boundaries, 'n/a — границы не указаны.'),
    Признаки: fieldOrNa(fields.signs, 'n/a — признаки не указаны.'),
    'Как проверить': fieldOrNa(fields.howToCheck, 'n/a — проверки не указаны.'),
    'Практика / решение': fieldOrNa(
      fields.practice,
      'n/a — отдельное решение не сформулировано (см. ## Суть).'
    ),
    'Риски и компромиссы': fieldOrNa(fields.risks, 'n/a — риски не указаны.'),
    'Открытые вопросы': fieldOrNa(fields.open, 'n/a — открытых вопросов нет.'),
  };
}

function caseContextSection(fields: TopicFields): string {
  const parts: string[] = [];
  if (fields.applicability && !isPlaceholderResearchValue(fields.applicability)) {
    parts.push(fields.applicability);
  }
  if (fields.why && !isPlaceholderResearchValue(fields.why)) {
    parts.push(`Зачем (что в MR зависит): ${fields.why}`);
  }
  return parts.join('\n\n');
}

function sanitizeKnowledgeText(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\(\/[^)]*\)/g, '$1')
    .replace(/\/Users\/[^\s)`"']+/g, '[local-path]')
    .replace(/\s+/g, ' ')
    .trim();
}

function guessKnowledgeType(title: string, body: string): ReviewResearchNodeType {
  const titleText = title.toLowerCase();
  const lead = stripResearchHtmlComments(body).slice(0, 900).toLowerCase();
  const both = `${titleText}\n${lead}`;
  if (
    /(?:^|\b)(?:дефект|баг|ловушк|подводн|утечк[аи]|гонк[аи]|race condition|deadlock|memory leak|регресс|сбой|не работает|ломает|антипаттерн|анти-паттерн)(?:\b|$)/i.test(
      both
    )
  ) {
    return 'pitfall';
  }
  if (
    /(паттерн|pattern|singleflight|coalesc|очеред|пул|кэш|стратег|фасад|архитектур|контракт|инвариант|модел[ьи]|реестр|registry|конвейер|pipeline|lifecycle|жизненный цикл|механизм)/i.test(
      titleText
    )
  ) {
    return 'pattern';
  }
  if (
    /(практик|рекомендац|стандарт|guideline|best practice|чеклист|checklist|правил[оа])/i.test(
      titleText
    )
  ) {
    return 'practice';
  }
  if (/(выбор|решение|decision|trade-?off|компромисс)/i.test(titleText)) {
    return 'decision';
  }
  return 'concept';
}

function depersonalizeTitle(title: string): string {
  return title
    .replace(/^Research\s+[^—–-]+[—–-]\s*/i, '')
    .replace(/^Прецедент:\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @purpose Ingest selected topics/results from an MR `research.md` into graph nodes.
 * @invariant Skips placeholder/scaffold topic blocks and separates cited base IDs from topic knowledge.
 * @param root Research vault root.
 * @param researchMdPath Path to research.md.
 * @param [opts] Provenance options and optional legacy source-node materialization.
 * @returns Mutation result with created/updated case/knowledge/source nodes.
 */
export function ingestResearchFile(
  root: string,
  researchMdPath: string,
  opts: {
    ref?: string;
    reportDir?: string;
    createSources?: boolean;
    repo?: string;
    commit?: string;
    researched?: string;
  } = {}
): ReviewResearchMutationResult {
  initResearchVault(root);
  const absResearch = resolve(researchMdPath);
  if (!existsSync(absResearch)) throw new Error(`research.md not found: ${absResearch}`);
  const markdown = readFileSync(absResearch, 'utf8');
  const topics = parseResearchTopics(markdown);
  const blocks = parseResultBlocks(markdown);
  if (blocks.length === 0) {
    return {
      ok: true,
      action: 'unchanged',
      ids: [],
      paths: [],
      nodes: [],
      sources: 0,
      skippedTopics: [],
      howToGet: [],
    };
  }
  const ref = opts.ref ?? '';
  const report = opts.reportDir ? resolve(opts.reportDir) : resolve(absResearch, '..');
  const createSources = opts.createSources === true;
  const researchDate = (() => {
    const explicit = opts.researched ? Date.parse(opts.researched) : NaN;
    if (Number.isFinite(explicit)) return new Date(explicit).toISOString();
    try {
      return statSync(absResearch).mtime.toISOString();
    } catch {
      return new Date().toISOString();
    }
  })();
  const contextMeta = repoMetadataFromReport(report);
  const repoRoot = opts.repo
    ? (resolveGitRepoRoot(opts.repo) ?? resolve(opts.repo))
    : contextMeta.repo;
  const repoCommit = opts.commit ?? contextMeta.commit;
  const existingNotes = allNotes(root);
  const sourceOrigins = new Map<string, ReviewResearchOrigin>();
  if (createSources) {
    for (const note of existingNotes) {
      if (note.type !== 'source') continue;
      for (const source of note.sources) {
        if (source.url) sourceOrigins.set(source.url, note.origin);
      }
    }
  }
  const baseIds = baseIdsFromResearch(markdown).filter((id) =>
    existingNotes.some((n) => n.id === id && isKnowledgeNodeType(n.type))
  );
  const created: Array<{ id: string; action: string; title: string; path: string }> = [];
  const allIds: string[] = [];
  const paths: string[] = [];
  const skippedTopics: string[] = [];
  let sourceCount = 0;

  for (const block of blocks) {
    const fields = parseTopicFields(block.body);
    if (isPlaceholderTopic(fields)) {
      skippedTopics.push(block.id);
      continue;
    }
    const topic = topics.get(block.id);
    const topicTitle = topic?.title?.trim() ?? '';
    const blockTitle = block.title?.trim() ?? '';
    const genericTopic =
      !topicTitle || /^T-\d+$/i.test(topicTitle) || /^что\s+нашли$/i.test(topicTitle);
    const title = genericTopic && blockTitle ? blockTitle : topicTitle || blockTitle || block.id;
    const knowledgeTitle = depersonalizeTitle(title);
    const urls = extractUrls(block.body);
    const existingCase = existingNotes.find(
      (n) => n.type === 'case' && n.origin.mr === (ref || undefined) && n.origin.topic === block.id
    );
    const now = new Date().toISOString();
    const caseOrigin: ReviewResearchOrigin = {
      mr: ref || undefined,
      report,
      topic: block.id,
      run: existingCase?.origin.run ?? now,
      ...(repoRoot ? { repo: repoRoot } : {}),
      ...(repoCommit ? { commit: repoCommit } : {}),
    };
    const createdSourceIds = new Set<string>();
    const sourceResults: ReviewResearchMutationResult[] = [];
    if (createSources) {
      for (const url of urls) {
        const host = (() => {
          try {
            return new URL(url).hostname;
          } catch {
            return 'source';
          }
        })();
        const sourceTitle = `${host} — ${url}`;
        const existingSource = existingNotes.find(
          (n) =>
            n.type === 'source' &&
            (normalizeKey(n.title) === normalizeKey(sourceTitle) ||
              n.sources.some((s) => s.url === url) ||
              n.aliases.some((a) => normalizeKey(a) === normalizeKey(url)))
        );
        const sourceOrigin = sourceOrigins.get(url) ?? existingSource?.origin ?? caseOrigin;
        const sourceResult = upsertResearchNode(root, {
          ...(existingSource ? { id: existingSource.id } : {}),
          type: 'source',
          title: sourceTitle,
          tags: ['research', 'source'],
          aliases: [url],
          confidence: 'medium',
          sources: [{ url, title: host }],
          origin: sourceOrigin,
          researched: researchDate,
          summary: `Внешний источник: ${url}.`,
          sections: {
            Суть: `Внешний источник: ${url}.`,
            'Источники и происхождение': `- ${url}`,
            'Практика / решение':
              'n/a — выводы и результаты хранятся в связанном knowledge-узле (см. ## Связи).',
          },
        });
        sourceOrigins.set(url, sourceOrigin);
        const sourceId = sourceResult.ids[0]!;
        createdSourceIds.add(sourceId);
        if (!allIds.includes(sourceId)) allIds.push(sourceId);
        paths.push(...sourceResult.paths);
        if (sourceResult.nodes?.[0]) created.push(sourceResult.nodes[0]);
        sourceResults.push(sourceResult);
      }
    }
    sourceCount += urls.length;
    const summaryText = sanitizeKnowledgeText(fields.what).slice(0, 320);
    const knowledgeSections: Record<string, string> = {};
    for (const [name, value] of Object.entries(topicSections(block.body))) {
      knowledgeSections[name] = sanitizeKnowledgeText(value);
    }
    const knowledgeOrigin: ReviewResearchOrigin = {
      ...(ref ? { mr: ref } : {}),
      report,
      topic: block.id,
      run: existingCase?.origin.run ?? now,
      worker: 'research-ingest',
      ...(repoRoot ? { repo: repoRoot } : {}),
      ...(repoCommit ? { commit: repoCommit } : {}),
    };
    const existingByOrigin = existingNotes.find(
      (n) =>
        isKnowledgeNodeType(n.type) &&
        Boolean(ref) &&
        n.origin.mr === ref &&
        n.origin.topic === block.id
    );
    const titleKey = normalizeKey(knowledgeTitle);
    const existingByTitle = existingNotes.find(
      (n) =>
        isKnowledgeNodeType(n.type) &&
        (normalizeKey(n.title) === titleKey ||
          n.aliases.some((alias) => normalizeKey(alias) === titleKey))
    );
    const existingKnowledge = existingByOrigin ?? existingByTitle;
    const reuseSharedKnowledge = Boolean(
      existingKnowledge &&
      !existingByOrigin &&
      existingKnowledge.origin.mr &&
      ref &&
      existingKnowledge.origin.mr !== ref
    );
    let knowledgeIds: string[];
    if (existingKnowledge) {
      knowledgeIds = [existingKnowledge.id];
      if (!reuseSharedKnowledge) {
        const knowledgeResult = upsertResearchNode(root, {
          id: existingKnowledge.id,
          type: existingKnowledge.type,
          title: existingKnowledge.title,
          tags: sortedUnique(['research', ...deriveResearchTags(knowledgeTitle)]),
          confidence:
            urls.length >= 2 || existingKnowledge.confidence === 'high' ? 'high' : 'medium',
          sources: urls.map((url) => ({ url })),
          origin: knowledgeOrigin,
          researched: researchDate,
          summary: summaryText,
          sections: knowledgeSections,
          ...(createSources && createdSourceIds.size > 0
            ? {
                relations: [...createdSourceIds]
                  .sort()
                  .map((id) => ({ rel: 'supported_by', to: id })),
              }
            : {}),
        });
        created.push({ ...knowledgeResult.nodes![0]! });
        paths.push(...knowledgeResult.paths);
      }
    } else {
      const knowledgeType = guessKnowledgeType(knowledgeTitle, block.body);
      const knowledgeResult = upsertResearchNode(root, {
        type: knowledgeType,
        title: knowledgeTitle,
        tags: sortedUnique(['research', ...deriveResearchTags(knowledgeTitle)]),
        confidence: urls.length >= 2 ? 'high' : 'medium',
        sources: urls.map((url) => ({ url })),
        origin: knowledgeOrigin,
        researched: researchDate,
        summary: summaryText,
        sections: knowledgeSections,
        relations: [...createdSourceIds].sort().map((id) => ({ rel: 'supported_by', to: id })),
      });
      knowledgeIds = [knowledgeResult.ids[0]!];
      created.push({ ...knowledgeResult.nodes![0]! });
      paths.push(...knowledgeResult.paths);
    }
    for (const id of knowledgeIds) {
      if (!allIds.includes(id)) allIds.push(id);
      const linkedNote = existingNotes.find((note) => note.id === id);
      if (linkedNote && !paths.includes(linkedNote.path)) paths.push(linkedNote.path);
    }
    const caseKnowledgeIds = sortedUnique([
      ...knowledgeIds,
      ...baseIds.filter((id) => id !== existingCase?.id && !createdSourceIds.has(id)),
    ]);
    const caseInput: ReviewResearchNodeInput = {
      type: 'case',
      title: `Прецедент: ${knowledgeTitle}`,
      tags: sortedUnique(['precedent', ...deriveResearchTags(knowledgeTitle)]),
      aliases: [block.id, ...(ref ? [ref, `${ref} ${block.id}`] : []), knowledgeTitle],
      confidence: 'medium',
      sources: urls.map((url) => ({ url })),
      origin: caseOrigin,
      researched: researchDate,
      summary: summaryText,
      sections: {
        Суть: summaryText || `Прецедент исследования по теме «${knowledgeTitle}».`,
        'Границы применимости':
          sanitizeKnowledgeText(caseContextSection(fields)) || 'n/a — применимость не указана.',
        'Открытые вопросы': knowledgeSections['Открытые вопросы'] || 'n/a — открытых вопросов нет.',
        'Практика / решение':
          'n/a — знание вынесено в depersonalized knowledge-узлы (см. ## Связи); полный отчёт — origin.report.',
        'Источники и происхождение':
          urls.length > 0
            ? `${urls.map((u) => `- ${u}`).join('\n')}\n\nПроисхождение: ${ref || report} · ${block.id}`
            : `n/a — внешние источники не указаны.\n\nПроисхождение: ${ref || report} · ${block.id}`,
      },
      relations: [
        ...caseKnowledgeIds.map((id) => ({ rel: 'informed_by', to: id })),
        ...(createSources
          ? [...createdSourceIds].sort().map((id) => ({ rel: 'cites', to: id }))
          : []),
      ],
    };
    const caseResult = existingCase
      ? upsertResearchNode(root, { ...caseInput, id: existingCase.id })
      : upsertResearchNode(root, caseInput);
    created.push({ ...caseResult.nodes![0]! });
    allIds.push(caseResult.ids[0]!);
    paths.push(...caseResult.paths);
    for (const sourceResult of sourceResults) {
      const sourceId = sourceResult.ids[0]!;
      linkResearchNodes(root, sourceId, 'informs', caseResult.ids[0]!);
      linkResearchNodes(root, caseResult.ids[0]!, 'cites', sourceId);
    }
  }
  const uniqueIds = sortedUnique(allIds);
  const uniquePaths = sortedUnique(paths);
  const changed = created.some((n) => n.action !== 'unchanged');
  const action = uniqueIds.length === 0 ? 'unchanged' : 'ingested';
  return finalizeResult(
    root,
    action,
    uniqueIds,
    uniquePaths,
    {
      nodes: created,
      sources: sourceCount,
      skippedTopics,
    },
    changed
  );
}

/**
 * @purpose Record a manual actuality verification timestamp on an existing node.
 * @param root Research vault root.
 * @param id Stable node ID.
 * @param [opts] Optional explicit verification date (defaults to now).
 * @returns Mutation result with updated node/path and freshness metadata.
 */
export function verifyResearchNode(
  root: string,
  id: string,
  opts: { date?: string } = {}
): ReviewResearchMutationResult & { verified: string } {
  initResearchVault(root);
  const notes = allNotes(root);
  const note = notes.find((n) => n.id === id);
  if (!note) throw new Error(`node not found: ${id}`);
  const rawDate = opts.date ?? new Date().toISOString();
  const parsed = Date.parse(rawDate);
  if (!Number.isFinite(parsed)) throw new Error(`invalid verification date: ${rawDate}`);
  const verified = new Date(parsed).toISOString();
  if (note.verified === verified) {
    return {
      ...finalizeResult(
        root,
        'unchanged',
        [id],
        [note.path],
        {
          nodes: [{ id, action: 'unchanged', title: note.title, path: note.path }],
        },
        false
      ),
      verified,
    };
  }
  const merged: ReviewResearchNote = {
    ...note,
    verified,
    updated: new Date().toISOString(),
    contentHash: '',
  };
  writeNode(root, merged);
  return {
    ...finalizeResult(root, 'updated', [id], [note.path], {
      nodes: [{ id, action: 'verified', title: note.title, path: note.path }],
    }),
    verified,
  };
}

/**
 * @purpose Import existing markdown research artifacts into the base as case nodes.
 * @param root Research vault root.
 * @param targetPath File or directory with markdown research artifacts.
 * @param [opts] Optional ref/provenance label.
 * @returns Mutation result with imported nodes.
 */
export function importResearchPath(
  root: string,
  targetPath: string,
  opts: { ref?: string } = {}
): ReviewResearchMutationResult {
  initResearchVault(root);
  const abs = resolve(targetPath);
  if (!existsSync(abs)) throw new Error(`import path not found: ${abs}`);
  const st = statSync(abs);
  const files: string[] = [];
  if (st.isFile()) {
    if (abs.endsWith('.md')) files.push(abs);
  } else {
    const visit = (dir: string): void => {
      for (const name of readdirSync(dir).sort()) {
        if (name.startsWith('.')) continue;
        const full = join(dir, name);
        const s = statSync(full);
        if (s.isDirectory()) visit(full);
        else if (s.isFile() && name.endsWith('.md')) files.push(full);
      }
    };
    visit(abs);
  }
  const nodes: Array<{ id: string; action: string; title: string; path: string }> = [];
  const ids: string[] = [];
  const paths: string[] = [];
  let sourceCount = 0;
  let changed = false;
  for (const file of files.sort()) {
    const content = readFileSync(file, 'utf8').trim();
    if (!content) continue;
    const firstHeading = /^#\s+(.+)$/m.exec(content)?.[1]?.trim();
    const title = firstHeading || basename(file, '.md').replace(/[-_]+/g, ' ');
    const summary = content
      .replace(/^---[\s\S]*?---\s*/m, '')
      .replace(/^#.*$/m, '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 320);
    const urls = extractUrls(content);
    const relReport = relative(process.cwd(), file).split(sep).join('/');
    const existing = allNotes(root).find((n) => n.type === 'case' && n.origin.report === relReport);
    const tags = sortedUnique(['imported', ...deriveResearchTags(title)]);
    const sources = urls.map((url) => ({ url }));
    const origin = { report: relReport, mr: opts.ref || undefined, topic: 'import' };
    const sections = {
      Суть: summary || title,
      'Практика / решение': content,
      'Источники и происхождение':
        urls.length > 0
          ? `${urls.map((u) => `- ${u}`).join('\n')}\n\nИмпортировано из: ${relReport}`
          : `Импортировано из: ${relReport}`,
    };
    const body = renderResearchNodeBody(
      {
        title,
        type: 'case',
        summary: summary || title,
        relations: [],
        sources,
        origin,
        tags,
      },
      sections
    );
    const result = upsertResearchNode(root, {
      ...(existing ? { id: existing.id } : {}),
      type: 'case',
      title,
      tags,
      aliases: [basename(file, '.md')],
      confidence: 'medium',
      sources,
      origin,
      researched: new Date(statSync(file).mtime).toISOString(),
      summary: summary || title,
      body,
    });
    for (const node of result.nodes ?? []) {
      nodes.push(node);
      if (node.action !== 'unchanged') changed = true;
      if (!ids.includes(node.id)) ids.push(node.id);
    }
    paths.push(...result.paths);
    sourceCount += urls.length;
  }
  return finalizeResult(
    root,
    'imported',
    sortedUnique(ids),
    sortedUnique(paths),
    {
      nodes,
      sources: sourceCount,
    },
    changed
  );
}
