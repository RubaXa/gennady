// @file: Deterministic index build, search, graph traversal and compact briefs for review-research.
// @consumers: research CLI, inbox-research writer/validator, agent-inbox research gate
// @tasks: N/A

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  initResearchVault,
  listResearchMarkdownFiles,
  parseResearchNodeContent,
  readResearchText,
  readTaxonomySynonyms,
  vaultAbsPath,
  writeResearchText,
} from './review-research-vault.ts';
import {
  estimateTokens,
  normalizeResearchKey,
  parseResearchQuery,
  researchTokensOf,
  tokenizeResearchText,
  trigramSimilarity,
} from './review-research-text.ts';
import { assessNoteFreshness } from './review-research-freshness.ts';
import type { ReviewResearchFreshness } from './review-research-freshness.ts';
import type {
  ReviewResearchBrief,
  ReviewResearchCluster,
  ReviewResearchEdge,
  ReviewResearchIndex,
  ReviewResearchLinksIndex,
  ReviewResearchManifest,
  ReviewResearchNeighbor,
  ReviewResearchSearchHit,
  ReviewResearchSearchOptions,
  ReviewResearchSearchResult,
  ReviewResearchStats,
  ReviewResearchTermPosting,
  ReviewResearchTermsIndex,
} from './types/review-research-index.type.ts';
import type {
  ReviewResearchNodeType,
  ReviewResearchNote,
} from './types/review-research-node.type.ts';

/** @purpose Node types that represent depersonalized reusable knowledge (not precedents/sources). */
export const KNOWLEDGE_NODE_TYPES: ReadonlySet<ReviewResearchNodeType> = new Set([
  'concept',
  'pattern',
  'pitfall',
  'practice',
  'decision',
]);

/**
 * @purpose Check whether a node type belongs to the depersonalized knowledge layer.
 * @param type Node type.
 * @returns True for concept/pattern/pitfall/practice/decision.
 */
export function isKnowledgeNodeType(type: string): boolean {
  return KNOWLEDGE_NODE_TYPES.has(type as ReviewResearchNodeType);
}

const INDEX_SCHEMA_VERSION = 1;
const FIELD_WEIGHTS: Record<keyof ReviewResearchTermPosting['f'], number> = {
  title: 4,
  aliases: 3,
  tags: 3,
  summary: 2,
  body: 1,
};

/**
 * @purpose Compute normalized content hash for freshness/dedup.
 * @param content Raw markdown content.
 * @returns SHA-256 hex digest of normalized content.
 */
export function researchContentHash(content: string): string {
  return createHash('sha256').update(content.replace(/\r\n/g, '\n')).digest('hex');
}

function sourceHashOf(root: string): {
  files: Record<string, string>;
  sourceHash: string;
} {
  const files = listResearchMarkdownFiles(root);
  const hashes: Record<string, string> = {};
  for (const rel of files) hashes[rel] = researchContentHash(readResearchText(root, rel));
  const sorted: Record<string, string> = {};
  for (const key of Object.keys(hashes).sort()) sorted[key] = hashes[key]!;
  const sourceHash = createHash('sha256').update(JSON.stringify(sorted)).digest('hex');
  return { files: sorted, sourceHash };
}

/**
 * @purpose Build/rebuild the derived `.index/` from markdown files deterministically.
 * @param root Research vault root.
 * @param [opts] Incremental caching and generation controls.
 * @returns Fully built index snapshot.
 * @sideEffect Writes `.index/*` and generated `index.md`.
 */
export function buildResearchIndex(
  root: string,
  opts: { incremental?: boolean; now?: string } = {}
): ReviewResearchIndex {
  initResearchVault(root);
  const previous = opts.incremental ? loadResearchIndex(root) : null;
  const previousByPath = new Map<string, ReviewResearchNote>();
  if (previous)
    for (const note of Object.values(previous.notes)) previousByPath.set(note.path, note);

  const { files: fileHashes, sourceHash } = sourceHashOf(root);
  const notesById: Record<string, ReviewResearchNote> = {};
  for (const relPath of Object.keys(fileHashes).sort()) {
    const content = readResearchText(root, relPath);
    const hash = fileHashes[relPath]!;
    const cached = previousByPath.get(relPath);
    const note =
      cached && cached.contentHash === hash ? cached : parseResearchNodeContent(content, relPath);
    if (note.id && !notesById[note.id]) notesById[note.id] = note;
  }

  const termsRaw: Record<string, Record<string, ReviewResearchTermPosting>> = {};
  const addPosting = (
    term: string,
    id: string,
    field: keyof ReviewResearchTermPosting['f']
  ): void => {
    if (!termsRaw[term]) termsRaw[term] = {};
    if (!termsRaw[term]![id]) {
      termsRaw[term]![id] = { f: { title: 0, aliases: 0, tags: 0, summary: 0, body: 0 } };
    }
    termsRaw[term]![id]!.f[field]++;
  };

  const sortedNotes = Object.keys(notesById)
    .sort()
    .map((id) => notesById[id]!);
  for (const note of sortedNotes) {
    const fields: Array<[keyof ReviewResearchTermPosting['f'], string]> = [
      ['title', note.title],
      ['aliases', note.aliases.join(' ')],
      ['tags', note.tags.join(' ')],
      ['summary', note.summary],
      ['body', note.body],
    ];
    for (const [field, text] of fields) {
      for (const token of tokenizeResearchText(text)) addPosting(token, note.id, field);
    }
  }
  const terms = sortTermIndex(termsRaw);

  const links = buildLinksIndex(sortedNotes, notesById);
  const byTag: Record<string, string[]> = {};
  const byType: Record<string, string[]> = {};
  for (const note of sortedNotes) {
    for (const tag of note.tags) {
      if (!byTag[tag]) byTag[tag] = [];
      byTag[tag]!.push(note.id);
    }
    if (!byType[note.type]) byType[note.type] = [];
    byType[note.type]!.push(note.id);
  }
  const sortStringMap = (map: Record<string, string[]>): Record<string, string[]> => {
    const out: Record<string, string[]> = {};
    for (const key of Object.keys(map).sort()) out[key] = [...new Set(map[key]!)].sort();
    return out;
  };
  const sortedByTag = sortStringMap(byTag);
  const sortedByType = sortStringMap(byType);
  const clusters = buildDynamicClusters(root, sortedNotes, notesById);

  const edgesCount = Object.values(links.forward).reduce((sum, list) => sum + list.length, 0);
  const stats: ReviewResearchStats = {
    files: Object.keys(fileHashes).length,
    nodes: sortedNotes.length,
    terms: Object.keys(terms).length,
    edges: edgesCount,
    needsReview: sortedNotes.filter((n) => n.status === 'needs-review').length,
    deprecated: sortedNotes.filter((n) => n.status === 'deprecated').length,
    withoutProvenance: sortedNotes.filter(
      (n) => n.sources.length === 0 && Object.values(n.origin).every((v) => !v)
    ).length,
    brokenLinks: links.unresolved.length,
  };
  const manifest: ReviewResearchManifest = {
    schemaVersion: INDEX_SCHEMA_VERSION,
    generatedAt: opts.now ?? new Date().toISOString(),
    sourceHash,
    files: fileHashes,
    counts: {
      files: stats.files,
      nodes: stats.nodes,
      terms: stats.terms,
      edges: stats.edges,
    },
  };
  const index: ReviewResearchIndex = {
    manifest,
    notes: notesById,
    terms,
    links,
    byTag: sortedByTag,
    byType: sortedByType,
    clusters,
    stats,
  };
  writeResearchIndex(root, index);
  return index;
}

function sortTermIndex(
  raw: Record<string, Record<string, ReviewResearchTermPosting>>
): ReviewResearchTermsIndex {
  const out: ReviewResearchTermsIndex = {};
  for (const term of Object.keys(raw).sort()) {
    const postings = raw[term]!;
    const sortedPostings: Record<string, ReviewResearchTermPosting> = {};
    for (const id of Object.keys(postings).sort()) sortedPostings[id] = postings[id]!;
    out[term] = sortedPostings;
  }
  return out;
}

function buildLinksIndex(
  notes: ReviewResearchNote[],
  notesById: Record<string, ReviewResearchNote>
): ReviewResearchLinksIndex {
  const edges: ReviewResearchEdge[] = [];
  const seen = new Set<string>();
  const addEdge = (edge: ReviewResearchEdge): void => {
    const key = `${edge.from}\u0000${edge.rel}\u0000${edge.to}\u0000${edge.kind}`;
    if (seen.has(key)) return;
    seen.add(key);
    edges.push(edge);
  };
  for (const note of notes) {
    for (const relation of note.relations) {
      addEdge({
        from: note.id,
        to: relation.to,
        rel: relation.rel,
        kind: 'relation',
      });
    }
    const mentionBody = note.body.replace(/^## Связи\s*$[\s\S]*?(?=^## |\Z)/m, '');
    const mentionRe = /\[\[([A-Z]{3,4}-\d{4})(?:\|[^\]]+)?\]\]/g;
    let m: RegExpExecArray | null;
    while ((m = mentionRe.exec(mentionBody)) !== null) {
      addEdge({ from: note.id, to: m[1]!, rel: 'mentions', kind: 'mention' });
    }
  }
  edges.sort((a, b) =>
    a.from === b.from
      ? a.to === b.to
        ? a.rel === b.rel
          ? a.kind.localeCompare(b.kind)
          : a.rel.localeCompare(b.rel)
        : a.to.localeCompare(b.to)
      : a.from.localeCompare(b.from)
  );
  const forward: Record<string, ReviewResearchEdge[]> = {};
  const backlinks: Record<string, ReviewResearchEdge[]> = {};
  const unresolved: ReviewResearchEdge[] = [];
  for (const edge of edges) {
    if (!forward[edge.from]) forward[edge.from] = [];
    forward[edge.from]!.push(edge);
    if (!backlinks[edge.to]) backlinks[edge.to] = [];
    backlinks[edge.to]!.push(edge);
    if (!notesById[edge.to]) unresolved.push(edge);
  }
  return {
    forward: sortEdgeMap(forward),
    backlinks: sortEdgeMap(backlinks),
    unresolved,
  };
}

function sortEdgeMap(
  map: Record<string, ReviewResearchEdge[]>
): Record<string, ReviewResearchEdge[]> {
  const out: Record<string, ReviewResearchEdge[]> = {};
  for (const key of Object.keys(map).sort()) out[key] = map[key]!;
  return out;
}

const CLUSTER_STOP_WORDS = new Set([
  'research',
  'source',
  'precedent',
  'imported',
  'mr',
  'зависит',
  'зачем',
  'нашли',
  'находка',
  'делает',
  'после',
  'через',
  'только',
  'также',
  'можно',
  'нужно',
  'есть',
  'было',
  'были',
  'будет',
  'или',
  'как',
  'что',
  'это',
  'при',
  'без',
  'для',
  'над',
  'под',
  'при',
  'про',
  'vs',
  'ts',
  'https',
  'http',
  'github',
  'com',
  'org',
  'www',
  'html',
  'dev',
  'src',
  'supported',
  'supportedby',
  'na',
  'users',
  'lebedev',
  'gennady',
  'report',
  'worktree',
]);

function clusterTokensOf(text: string): string[] {
  return tokenizeResearchText(text).filter(
    (token) => !CLUSTER_STOP_WORDS.has(token) && !/^\d+$/.test(token) && token.length >= 2
  );
}

function buildDynamicClusters(
  root: string,
  notes: ReviewResearchNote[],
  notesById: Record<string, ReviewResearchNote>
): ReviewResearchCluster[] {
  const knowledge = notes.filter((n) => isKnowledgeNodeType(n.type));
  if (knowledge.length === 0) return [];
  const synonyms = readTaxonomySynonyms(root);
  const docCounts = knowledge.map((note) => {
    const counts = new Map<string, number>();
    const add = (text: string, weight: number): void => {
      for (const token of clusterTokensOf(text)) {
        counts.set(token, (counts.get(token) ?? 0) + weight);
        for (const synonym of synonyms.get(token) ?? []) {
          for (const synToken of clusterTokensOf(synonym)) {
            counts.set(synToken, (counts.get(synToken) ?? 0) + weight * 0.5);
          }
        }
      }
    };
    add(note.title, 5);
    add(note.aliases.join(' '), 3);
    add(note.tags.join(' '), 3);
    add(note.summary, 2);
    return { id: note.id, note, counts };
  });
  const df = new Map<string, number>();
  for (const doc of docCounts) {
    for (const token of doc.counts.keys()) df.set(token, (df.get(token) ?? 0) + 1);
  }
  const idf = (token: string): number => Math.log(1 + knowledge.length / (df.get(token) ?? 1)) + 1;
  const topLimit = 40;
  const docs = docCounts.map((doc) => {
    const top = [...doc.counts.entries()]
      .map(([token, count]) => ({ token, score: count * idf(token) }))
      .sort((a, b) => b.score - a.score || a.token.localeCompare(b.token))
      .slice(0, topLimit);
    const tokens = new Set(top.map((entry) => entry.token));
    const weight = top.reduce((sum, entry) => sum + idf(entry.token), 0) || 1;
    return { id: doc.id, note: doc.note, tokens, weight };
  });
  const parent = new Map<string, string>(docs.map((d) => [d.id, d.id]));
  const find = (id: string): string => {
    let current = id;
    while (parent.get(current) !== current) current = parent.get(current)!;
    return current;
  };
  const union = (a: string, b: string): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    if (ra < rb) parent.set(rb, ra);
    else parent.set(ra, rb);
  };
  for (let i = 0; i < docs.length; i++) {
    for (let j = i + 1; j < docs.length; j++) {
      const a = docs[i]!;
      const b = docs[j]!;
      const shared = [...a.tokens].filter(
        (token) => b.tokens.has(token) && (df.get(token) ?? 0) >= 2
      );
      if (shared.length === 0) continue;
      const sharedWeight = shared.reduce((sum, token) => sum + idf(token), 0);
      const overlap = sharedWeight / Math.min(a.weight, b.weight);
      if (shared.length >= 2 && overlap >= 0.12) union(a.id, b.id);
    }
  }
  const groups = new Map<string, typeof docs>();
  for (const doc of docs) {
    const rootId = find(doc.id);
    if (!groups.has(rootId)) groups.set(rootId, []);
    groups.get(rootId)!.push(doc);
  }
  const urlToSource = new Map<string, string>();
  const sourceNotes = notes.filter((n) => n.type === 'source');
  for (const source of sourceNotes) {
    for (const s of source.sources) if (s.url) urlToSource.set(s.url, source.id);
    for (const alias of source.aliases) urlToSource.set(alias, source.id);
  }
  const clusters: ReviewResearchCluster[] = [];
  for (const group of groups.values()) {
    const memberIds = group.map((d) => d.id).sort();
    const memberSet = new Set(memberIds);
    const termCounts = new Map<string, number>();
    const allTerms = new Set<string>();
    for (const doc of group) {
      for (const token of doc.tokens) {
        if ((df.get(token) ?? 0) >= 2) {
          termCounts.set(token, (termCounts.get(token) ?? 0) + 1);
        }
        allTerms.add(token);
      }
    }
    const terms = [...termCounts.entries()]
      .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length || a[0].localeCompare(b[0]))
      .map(([term]) => term)
      .slice(0, 5);
    if (terms.length === 0) {
      for (const token of [...allTerms].sort((a, b) => b.length - a.length || a.localeCompare(b))) {
        terms.push(token);
        if (terms.length >= 3) break;
      }
    }
    const precedentNotes = notes.filter(
      (n) => n.type === 'case' && n.relations.some((r) => memberSet.has(r.to))
    );
    const precedentIds = precedentNotes.map((n) => n.id).sort();
    const sourceIds = new Set<string>();
    for (const doc of group) {
      for (const relation of doc.note.relations) {
        if (notesById[relation.to]?.type === 'source') sourceIds.add(relation.to);
      }
      for (const source of doc.note.sources) {
        if (source.url && urlToSource.has(source.url)) sourceIds.add(urlToSource.get(source.url)!);
      }
    }
    for (const precedent of precedentNotes) {
      for (const relation of precedent.relations) {
        if (notesById[relation.to]?.type === 'source') sourceIds.add(relation.to);
      }
    }
    const label = terms.slice(0, 3).join(' · ') || group[0]!.note.title.slice(0, 60);
    const hash = createHash('sha1').update(memberIds.join('|')).digest('hex').slice(0, 8);
    clusters.push({
      id: `CL-${hash}`,
      label,
      terms,
      knowledgeIds: memberIds,
      precedentIds,
      sourceIds: [...sourceIds].sort(),
    });
  }
  return clusters.sort(
    (a, b) =>
      b.knowledgeIds.length - a.knowledgeIds.length ||
      a.label.localeCompare(b.label) ||
      a.id.localeCompare(b.id)
  );
}

function writeResearchIndex(root: string, index: ReviewResearchIndex): void {
  const idxDir = join(root, '.index');
  const writeJson = (name: string, value: unknown): void => {
    writeFileSync(join(idxDir, name), `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  };
  const noteLines = Object.keys(index.notes)
    .sort()
    .map((id) => JSON.stringify(index.notes[id]))
    .join('\n');
  writeFileSync(join(idxDir, 'notes.jsonl'), noteLines ? `${noteLines}\n` : '', 'utf8');
  writeJson('manifest.json', index.manifest);
  writeJson('terms.json', index.terms);
  writeJson('links.json', index.links);
  writeJson('by-tag.json', index.byTag);
  writeJson('by-type.json', index.byType);
  writeJson('clusters.json', index.clusters);
  writeJson('stats.json', index.stats);
  writeResearchText(root, 'index.md', renderIndexMoc(root, index));
}

function renderIndexMoc(root: string, index: ReviewResearchIndex): string {
  const maps = Object.values(index.notes)
    .filter((n) => n.type === 'map')
    .sort((a, b) => a.id.localeCompare(b.id));
  const tags = Object.entries(index.byTag)
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .slice(0, 30);
  const types = Object.keys(index.byType).sort();
  const lines = [
    '# Review Research Index',
    '',
    `Vault: \`${root}\``,
    `Generated: ${index.manifest.generatedAt}`,
    `Nodes: ${index.stats.nodes} · Terms: ${index.stats.terms} · Edges: ${index.stats.edges} · Sources: ${index.stats.files}`,
    '',
    '## Dynamic clusters',
    ...(index.clusters.length > 0
      ? index.clusters
          .slice(0, 20)
          .map(
            (c) =>
              `- ${c.id} — ${c.label} (${c.knowledgeIds.length} knowledge, ${c.precedentIds.length} precedents)`
          )
      : ['- n/a — кластеров пока нет.']),
    '',
    '## Maps',
    ...(maps.length > 0
      ? maps.map((m) => `- [[${m.id}]] — ${m.title} (\`${m.path}\`)`)
      : ['- n/a — maps пока нет.']),
    '',
    '## Types',
    ...types.map(
      (t) => `- **${t}**: ${index.byType[t]!.length} — ${index.byType[t]!.slice(0, 8).join(', ')}`
    ),
    '',
    '## Top tags',
    ...(tags.length > 0
      ? tags.map(([tag, ids]) => `- \`${tag}\`: ${ids.length} — ${ids.slice(0, 8).join(', ')}`)
      : ['- n/a — тегов пока нет.']),
    '',
    '## Nodes',
    ...Object.keys(index.notes)
      .sort()
      .map((id) => {
        const n = index.notes[id]!;
        return `- [[${n.id}]] — ${n.title} (\`${n.path}\`, ${n.type}, ${n.status})`;
      }),
    '',
  ];
  return lines.join('\n');
}

/**
 * @purpose Load existing derived index from disk; null when missing/corrupt.
 * @param root Research vault root.
 * @returns Parsed index snapshot or null.
 */
export function loadResearchIndex(root: string): ReviewResearchIndex | null {
  try {
    const idx = join(root, '.index');
    const manifest = JSON.parse(
      readFileSync(join(idx, 'manifest.json'), 'utf8')
    ) as ReviewResearchManifest;
    const terms = JSON.parse(
      readFileSync(join(idx, 'terms.json'), 'utf8')
    ) as ReviewResearchTermsIndex;
    const links = JSON.parse(
      readFileSync(join(idx, 'links.json'), 'utf8')
    ) as ReviewResearchLinksIndex;
    const byTag = JSON.parse(readFileSync(join(idx, 'by-tag.json'), 'utf8')) as Record<
      string,
      string[]
    >;
    const byType = JSON.parse(readFileSync(join(idx, 'by-type.json'), 'utf8')) as Record<
      string,
      string[]
    >;
    let clusters: ReviewResearchCluster[] = [];
    if (existsSync(join(idx, 'clusters.json'))) {
      clusters = JSON.parse(
        readFileSync(join(idx, 'clusters.json'), 'utf8')
      ) as ReviewResearchCluster[];
    }
    const stats = JSON.parse(readFileSync(join(idx, 'stats.json'), 'utf8')) as ReviewResearchStats;
    const notes: Record<string, ReviewResearchNote> = {};
    const notesPath = join(idx, 'notes.jsonl');
    if (existsSync(notesPath)) {
      for (const line of readFileSync(notesPath, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        const note = JSON.parse(line) as ReviewResearchNote;
        if (note.id) notes[note.id] = note;
      }
    }
    return { manifest, notes, terms, links, byTag, byType, clusters, stats };
  } catch {
    return null;
  }
}

/**
 * @purpose Check whether `.index` exists and matches current markdown files.
 * @param root Research vault root.
 * @returns True when index manifest matches current file tree.
 */
export function isResearchIndexFresh(root: string): boolean {
  if (!existsSync(root)) return false;
  const existing = loadResearchIndex(root);
  if (!existing) return false;
  try {
    return sourceHashOf(root).sourceHash === existing.manifest.sourceHash;
  } catch {
    return false;
  }
}

/**
 * @purpose Load index if fresh, otherwise rebuild incrementally.
 * @param root Research vault root.
 * @returns Fresh index snapshot.
 */
export function ensureResearchIndex(root: string): ReviewResearchIndex {
  if (!existsSync(root)) initResearchVault(root);
  const existing = loadResearchIndex(root);
  if (existing) {
    const current = sourceHashOf(root);
    if (current.sourceHash === existing.manifest.sourceHash) return existing;
  }
  return buildResearchIndex(root, { incremental: true });
}

/**
 * @purpose Read taxonomy synonyms and expand query terms.
 * @param root Research vault root.
 * @param terms Normalized query terms.
 * @returns Map query term -> sorted lexical variants including taxonomy synonyms.
 */
function expandedTermsFor(root: string, terms: string[]): Record<string, string[]> {
  const synonyms = readTaxonomySynonyms(root);
  const expanded: Record<string, string[]> = {};
  for (const term of terms) {
    const variants = new Set<string>([term]);
    for (const syn of synonyms.get(term) ?? []) {
      for (const token of researchTokensOf(syn)) variants.add(token);
    }
    expanded[term] = [...variants].sort();
  }
  return expanded;
}

function matchesFilters(
  note: ReviewResearchNote,
  filters: ReturnType<typeof parseResearchQuery>['filters']
): boolean {
  if (filters.tags.some((tag) => !note.tags.includes(tag))) return false;
  if (filters.types.length > 0 && !filters.types.includes(normalizeResearchKey(note.type)))
    return false;
  if (filters.statuses.length > 0 && !filters.statuses.includes(normalizeResearchKey(note.status)))
    return false;
  if (
    filters.confidences.length > 0 &&
    !filters.confidences.includes(normalizeResearchKey(note.confidence))
  )
    return false;
  if (
    filters.relations.length > 0 &&
    !note.relations.some((r) => filters.relations.includes(normalizeResearchKey(r.rel)))
  )
    return false;
  return true;
}

function matchesScope(
  note: ReviewResearchNote,
  scope: ReviewResearchSearchOptions['scope']
): boolean {
  if (!scope || scope === 'all') return true;
  if (scope === 'knowledge') return isKnowledgeNodeType(note.type);
  if (scope === 'precedents') return note.type === 'case';
  return note.type === 'source';
}

function matchNote(
  index: ReviewResearchIndex,
  note: ReviewResearchNote,
  variantMap: Record<string, string[]>,
  parsed: ReturnType<typeof parseResearchQuery>,
  queryTermOrigin: Map<string, string>,
  requireAllTerms = true,
  scope: ReviewResearchSearchOptions['scope'] = 'knowledge'
): {
  score: number;
  matchedTerms: string[];
  matchedFields: string[];
} | null {
  if (!matchesScope(note, scope)) return null;
  const matchedTerms = new Set<string>();
  const matchedFields = new Set<string>();
  let score = 0;

  for (const excluded of parsed.excludeTerms) {
    if (index.terms[excluded]?.[note.id]) return null;
  }
  if (!matchesFilters(note, parsed.filters)) return null;

  for (const term of parsed.terms) {
    const variants = variantMap[term] ?? [term];
    let groupMatched = false;
    for (const variant of variants) {
      const posting = index.terms[variant]?.[note.id];
      if (!posting) continue;
      groupMatched = true;
      matchedTerms.add(queryTermOrigin.get(variant) ?? term);
      for (const [field, count] of Object.entries(posting.f) as Array<
        [keyof ReviewResearchTermPosting['f'], number]
      >) {
        if (count <= 0) continue;
        score += FIELD_WEIGHTS[field] * (1 + Math.log(count));
        matchedFields.add(field);
      }
    }
    if (!groupMatched) {
      if (requireAllTerms) return null;
      continue;
    }
  }

  if (parsed.phraseGroups.length > 0) {
    const textTokens = tokenizeResearchText(
      [note.title, note.aliases.join(' '), note.tags.join(' '), note.summary, note.body].join(' ')
    );
    for (const group of parsed.phraseGroups) {
      if (!containsSequence(textTokens, group)) return null;
    }
    score += 6 * parsed.phraseGroups.length;
    for (const phrase of parsed.phrases) matchedTerms.add(phrase);
  }

  const hasFilters =
    parsed.filters.tags.length > 0 ||
    parsed.filters.types.length > 0 ||
    parsed.filters.statuses.length > 0 ||
    parsed.filters.confidences.length > 0 ||
    parsed.filters.relations.length > 0;
  if (parsed.terms.length === 0 && parsed.phraseTokens.length === 0) {
    if (!hasFilters) return null;
    return { score: 1, matchedTerms: ['filter'], matchedFields: ['filter'] };
  }
  if (matchedTerms.size === 0 && parsed.phraseTokens.length === 0) return null;
  return {
    score,
    matchedTerms: [...matchedTerms].sort(),
    matchedFields: [...matchedFields].sort(),
  };
}

function containsSequence(tokens: string[], sequence: string[]): boolean {
  if (sequence.length === 0) return true;
  for (let i = 0; i <= tokens.length - sequence.length; i++) {
    let ok = true;
    for (let j = 0; j < sequence.length; j++) {
      if (tokens[i + j] !== sequence[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

function fuzzyExpansion(
  index: ReviewResearchIndex,
  parsed: ReturnType<typeof parseResearchQuery>
): { map: Record<string, string[]>; origins: Map<string, string> } {
  const map: Record<string, string[]> = {};
  const origins = new Map<string, string>();
  const allTerms = Object.keys(index.terms);
  for (const term of parsed.terms) {
    const variants = new Set<string>([term]);
    origins.set(term, term);
    const scored = allTerms
      .filter((t) => t !== term && t.length >= 3 && Math.abs(t.length - term.length) <= 3)
      .map((t) => ({ term: t, sim: trigramSimilarity(term, t) }))
      .filter((x) => x.sim >= 0.45)
      .sort((a, b) => b.sim - a.sim || a.term.localeCompare(b.term))
      .slice(0, 4);
    for (const s of scored) {
      variants.add(s.term);
      origins.set(s.term, term);
    }
    map[term] = [...variants].sort();
  }
  return { map, origins };
}

function runSearch(
  index: ReviewResearchIndex,
  variantMap: Record<string, string[]>,
  origins: Map<string, string>,
  parsed: ReturnType<typeof parseResearchQuery>,
  requireAllTerms = true,
  scope: ReviewResearchSearchOptions['scope'] = 'knowledge'
): Array<ReviewResearchSearchHit & { neighbors?: ReviewResearchNeighbor[] }> {
  const hits: Array<ReviewResearchSearchHit & { neighbors?: ReviewResearchNeighbor[] }> = [];
  for (const id of Object.keys(index.notes).sort()) {
    const note = index.notes[id]!;
    const match = matchNote(index, note, variantMap, parsed, origins, requireAllTerms, scope);
    if (!match) continue;
    hits.push({
      id: note.id,
      type: note.type,
      title: note.title,
      status: note.status,
      confidence: note.confidence,
      score: Number(match.score.toFixed(3)),
      path: note.path,
      gist: note.summary || note.title,
      tags: note.tags,
      aliases: note.aliases,
      matchedTerms: match.matchedTerms,
      matchedFields: match.matchedFields,
      why: `matched ${match.matchedTerms.join(', ') || parsed.phrase || 'filter'} in ${match.matchedFields.join(', ') || 'fields'}`,
      sourcesCount: note.sources.length,
      ...(note.researched ? { researched: note.researched } : {}),
      ...(note.verified ? { verified: note.verified } : {}),
    });
  }
  hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return hits;
}

/**
 * @purpose Deterministic search over the derived index.
 * @param index Loaded/built index.
 * @param root Research vault root (for taxonomy synonyms).
 * @param query Raw query.
 * @param [opts] Limit/filter/neighbors options.
 * @returns Hits, expanded terms, missing terms and diagnostics.
 */
export function searchResearchIndex(
  index: ReviewResearchIndex,
  root: string,
  query: string,
  opts: ReviewResearchSearchOptions = {}
): ReviewResearchSearchResult {
  const parsed = parseResearchQuery(query);
  if (opts.tags?.length) {
    parsed.filters.tags.push(...opts.tags.map((tag) => normalizeResearchKey(tag)));
  }
  if (opts.types?.length) {
    parsed.filters.types.push(...opts.types.map((type) => normalizeResearchKey(type)));
  }
  if (opts.statuses?.length) {
    parsed.filters.statuses.push(...opts.statuses.map((status) => normalizeResearchKey(status)));
  }
  if (opts.confidences?.length) {
    parsed.filters.confidences.push(
      ...opts.confidences.map((confidence) => normalizeResearchKey(confidence))
    );
  }
  if (opts.relation) {
    parsed.filters.relations.push(normalizeResearchKey(opts.relation));
  }
  const requestedScope = opts.scope ?? 'knowledge';
  const effectiveScope: ReviewResearchSearchOptions['scope'] =
    requestedScope === 'knowledge' && parsed.filters.types.length > 0 ? 'all' : requestedScope;
  const expanded = expandedTermsFor(root, parsed.terms);
  const origins = new Map<string, string>();
  for (const term of parsed.terms) origins.set(term, term);
  for (const term of parsed.terms)
    for (const variant of expanded[term]!) origins.set(variant, term);

  const isFilterOnly = parsed.terms.length === 0 && parsed.phraseTokens.length === 0;
  let hits = isFilterOnly
    ? runSearch(index, expanded, origins, parsed, false, effectiveScope)
    : runSearch(index, expanded, origins, parsed, true, effectiveScope);
  let fuzzy = false;
  let mode: ReviewResearchSearchResult['mode'] = isFilterOnly ? 'filter' : 'all';
  let usedExpanded = expanded;
  if (hits.length === 0 && parsed.terms.length > 1 && parsed.phraseTokens.length === 0) {
    const partialHits = runSearch(index, expanded, origins, parsed, false, effectiveScope);
    if (partialHits.length > 0) {
      hits = partialHits;
      mode = 'any';
    }
  }
  if (hits.length === 0 && parsed.terms.length > 0) {
    const fuzzyData = fuzzyExpansion(index, parsed);
    const fuzzyHits = runSearch(
      index,
      fuzzyData.map,
      fuzzyData.origins,
      parsed,
      true,
      effectiveScope
    );
    if (fuzzyHits.length > 0) {
      hits = fuzzyHits;
      fuzzy = true;
      mode = 'fuzzy';
      usedExpanded = { ...expanded, ...fuzzyData.map };
    }
  }

  const missingTerms = parsed.terms.filter((term) => {
    const variants = usedExpanded[term] ?? [term];
    return !variants.some((v) => Object.keys(index.terms[v] ?? {}).length > 0);
  });
  const total = hits.length;
  const limit = Math.max(1, opts.limit ?? 8);
  const limited = hits.slice(0, limit).map((hit) => {
    if (!opts.neighbors) return hit;
    return { ...hit, neighbors: neighborsOf(index, hit.id, 1) };
  });

  return {
    query,
    terms: parsed.terms,
    expandedTerms: usedExpanded,
    phrase: parsed.phrase,
    mode,
    scope: effectiveScope,
    total,
    hits: limited,
    missingTerms,
    fuzzy,
  };
}

/**
 * @purpose Search the research base with automatic index freshness.
 * @param root Research vault root.
 * @param query Raw query.
 * @param [opts] Search options.
 * @returns Deterministic search result.
 */
export function searchResearch(
  root: string,
  query: string,
  opts: ReviewResearchSearchOptions = {}
): ReviewResearchSearchResult {
  const index = ensureResearchIndex(root);
  return searchResearchIndex(index, root, query, opts);
}

/**
 * @purpose Traverse graph neighbors around a node deterministically.
 * @param index Derived index.
 * @param id Starting node ID.
 * @param [depth] Max BFS depth (default 1).
 * @param [rel] Optional relation predicate filter.
 * @returns Sorted neighbors with direction/depth.
 */
export function neighborsOf(
  index: ReviewResearchIndex,
  id: string,
  depth = 1,
  rel?: string
): ReviewResearchNeighbor[] {
  if (!index.notes[id]) return [];
  const visited = new Set<string>([id]);
  const out: ReviewResearchNeighbor[] = [];
  let frontier: Array<{ id: string; depth: number }> = [{ id, depth: 0 }];
  while (frontier.length > 0 && depth > 0) {
    const next: Array<{ id: string; depth: number }> = [];
    for (const current of frontier) {
      if (current.depth >= depth) continue;
      const edges: Array<{ edge: ReviewResearchEdge; direction: 'outgoing' | 'incoming' }> = [
        ...(index.links.forward[current.id] ?? []).map((edge) => ({
          edge,
          direction: 'outgoing' as const,
        })),
        ...(index.links.backlinks[current.id] ?? []).map((edge) => ({
          edge,
          direction: 'incoming' as const,
        })),
      ];
      for (const { edge, direction } of edges) {
        if (rel && edge.rel !== rel) continue;
        const otherId = direction === 'outgoing' ? edge.to : edge.from;
        if (visited.has(otherId)) continue;
        const other = index.notes[otherId];
        if (!other) continue;
        visited.add(otherId);
        out.push({
          id: otherId,
          title: other.title,
          type: other.type,
          rel: edge.rel,
          direction,
          depth: current.depth + 1,
        });
        next.push({ id: otherId, depth: current.depth + 1 });
      }
    }
    frontier = next;
  }
  return out.sort(
    (a, b) =>
      a.depth - b.depth ||
      a.id.localeCompare(b.id) ||
      a.direction.localeCompare(b.direction) ||
      a.rel.localeCompare(b.rel)
  );
}

const FRESHNESS_LABEL: Record<string, string> = {
  fresh: 'свежо',
  verify: 'проверить',
  stale: 'устарело',
  unknown: 'нет даты',
};

/**
 * @purpose Build a compact bounded brief for the orchestrator.
 * @param root Research vault root.
 * @param query Question/keywords.
 * @param [opts] Budget/limit/filter options.
 * @returns Compact summary, coverage gaps and exact retrieval commands.
 */
export function briefResearch(
  root: string,
  query: string,
  opts: ReviewResearchSearchOptions & {
    budget?: number;
    now?: string;
    checkRepo?: boolean;
  } = {}
): ReviewResearchBrief {
  const index = ensureResearchIndex(root);
  const budget = Math.max(250, opts.budget ?? 1500);
  const search = searchResearchIndex(index, root, query, {
    ...opts,
    scope: opts.scope ?? 'knowledge',
    limit: Math.max(opts.limit ?? 12, 12),
    neighbors: false,
  });
  const maxChars = budget * 4;
  const summary: ReviewResearchBrief['summary'] = [];
  let chars = 0;
  for (const hit of search.hits) {
    const claim = hit.gist.length > 260 ? `${hit.gist.slice(0, 259).trimEnd()}…` : hit.gist;
    const entryChars = hit.id.length + hit.title.length + claim.length + 150;
    if (summary.length > 0 && chars + entryChars > maxChars * 0.72) break;
    const note = index.notes[hit.id];
    const freshness = note
      ? assessNoteFreshness(note, { now: opts.now, checkRepo: opts.checkRepo })
      : undefined;
    summary.push({
      id: hit.id,
      title: hit.title,
      type: hit.type,
      claim,
      confidence: hit.confidence,
      status: hit.status,
      sources: hit.sourcesCount,
      score: hit.score,
      path: hit.path,
      ...(hit.researched ? { researched: hit.researched } : {}),
      ...(freshness
        ? {
            freshness: freshness.state,
            ageDays: freshness.ageDays,
            freshnessReasons: freshness.reasons,
          }
        : {}),
    });
    chars += entryChars;
  }
  const matched = search.total;
  const top = summary[0];
  const confidence: ReviewResearchBrief['confidence'] =
    matched === 0 ? 'low' : top && top.sources > 0 && matched >= 2 ? 'high' : 'medium';
  const neighborsMap = new Map<string, ReviewResearchNeighbor>();
  const summaryIds = new Set(summary.map((s) => s.id));
  for (const entry of summary.slice(0, 3)) {
    for (const n of neighborsOf(index, entry.id, 1)) {
      if (summaryIds.has(n.id)) continue;
      const neighborNote = index.notes[n.id];
      if (!neighborNote || !isKnowledgeNodeType(neighborNote.type)) continue;
      if (!neighborsMap.has(n.id)) neighborsMap.set(n.id, n);
    }
  }
  const neighbors = [...neighborsMap.values()].slice(0, 12);
  const touchedClusters = index.clusters.filter((cluster) =>
    cluster.knowledgeIds.some((id) => summaryIds.has(id))
  );
  const clusters = touchedClusters.slice(0, 5);
  const precedentCounts = new Map<string, number>();
  for (const entry of summary.slice(0, 3)) {
    for (const edge of index.links.backlinks[entry.id] ?? []) {
      const from = index.notes[edge.from];
      if (from?.type === 'case') {
        precedentCounts.set(from.id, (precedentCounts.get(from.id) ?? 0) + 1);
      }
    }
  }
  const precedents = [...precedentCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 8)
    .map(([id]) => {
      const note = index.notes[id]!;
      return {
        id,
        title: note.title,
        ref: note.origin.mr,
        topic: note.origin.topic,
        path: note.path,
      };
    });
  const staleIds = summary
    .filter((x) => x.status === 'needs-review' || x.confidence === 'low')
    .map((x) => x.id);
  const suggested: string[] = [];
  if (search.missingTerms.length > 0) {
    suggested.push(`Честный ресерч по непокрытым терминам: ${search.missingTerms.join(', ')}`);
  }
  if (matched === 0) {
    suggested.push(`В базе нет релевантных знаний — нужен честный ресерч по запросу: ${query}`);
  } else {
    suggested.push(
      `Углубить существующие узлы: ${summary
        .slice(0, 3)
        .map((s) => `${s.id} ${s.title}`)
        .join('; ')}`
    );
  }
  if (staleIds.length > 0) suggested.push(`Перепроверить/обогатить узлы: ${staleIds.join(', ')}`);
  const actuality = summary.filter(
    (entry) => entry.freshness === 'verify' || entry.freshness === 'stale'
  );
  if (actuality.length > 0) {
    suggested.push(
      `Проверить актуальность перед использованием (не блокер): ${actuality
        .map(
          (entry) =>
            `${entry.id} (${entry.freshness}, ресерч ${entry.researched?.slice(0, 10) ?? 'n/a'})`
        )
        .join('; ')}`
    );
  }

  const prefix = 'npx tsx ~/Developer/gennady/cli/gennady.ts research';
  const howToGet: ReviewResearchBrief['howToGet'] = [
    {
      what: 'поиск по знаниям',
      cmd: `${prefix} search "${query.replace(/"/g, '\\"')}" --json`,
    },
    { what: 'динамические кластеры', cmd: `${prefix} clusters --json` },
    { what: 'актуальность базы', cmd: `${prefix} freshness --json` },
  ];
  for (const item of summary.slice(0, 3)) {
    howToGet.push({
      what: `полный узел ${item.id}`,
      cmd: `${prefix} show ${item.id} --json`,
      path: vaultAbsPath(root, item.path),
    });
    howToGet.push({
      what: `граф вокруг ${item.id}`,
      cmd: `${prefix} links ${item.id} --depth 2 --json`,
    });
  }
  if (precedents.length > 0) {
    howToGet.push({
      what: `прецеденты (${precedents.length}): ${precedents
        .slice(0, 3)
        .map((p) => p.id)
        .join(', ')}`,
      cmd: `${prefix} show ${precedents[0]!.id} --json`,
    });
  }
  const summaryLines = [
    '## База знаний',
    `Запрос: ${query} · найдено: ${matched} · уверенность: ${confidence} · узлов в базе: ${index.stats.nodes}`,
    ...(clusters.length > 0
      ? [`Кластеры: ${clusters.map((c) => `${c.label} [${c.id}]`).join('; ')}`]
      : []),
    ...(summary.length > 0
      ? summary.map(
          (s) =>
            `- [${s.id}] ${s.title} — ${s.claim} (${s.confidence}, ${s.status}, источников: ${s.sources}${
              s.freshness
                ? `, ресерч: ${s.researched?.slice(0, 10) ?? 'n/a'} (${FRESHNESS_LABEL[s.freshness] ?? s.freshness})`
                : ''
            })`
        )
      : ['- В базе нет релевантных знаний.']),
    ...(precedents.length > 0
      ? [
          `Прецеденты: ${precedents.length} (${precedents
            .slice(0, 4)
            .map((p) => p.id)
            .join(', ')})`,
        ]
      : []),
    ...(search.missingTerms.length > 0 ? [`Пробелы: ${search.missingTerms.join(', ')}`] : []),
    ...(suggested.length > 0 ? [`Темы: ${suggested.join(' · ')}`] : []),
    'Как получить детали:',
    ...howToGet.slice(0, 8).map((h) => `- ${h.what}: \`${h.cmd ?? h.path}\``),
  ];
  let summaryText = summaryLines.join('\n');
  if (estimateTokens(summaryText) > budget) {
    const compact = [
      '## База знаний',
      `Найдено: ${matched} · уверенность: ${confidence}`,
      ...(summary.length > 0
        ? [`- ${summary[0]!.id}: ${summary[0]!.title} — ${summary[0]!.claim}`]
        : ['- совпадений нет']),
      ...(summary[0]?.freshness
        ? [
            `Актуальность: ${summary[0]!.freshness}, ресерч: ${summary[0]!.researched?.slice(0, 10) ?? 'n/a'}`,
          ]
        : []),
      `Детали: \`${prefix} show ${summary[0]?.id ?? '<ID>'} --json\``,
    ];
    summaryText = compact.join('\n');
  }
  return {
    query,
    normalizedTerms: search.terms,
    matched,
    confidence,
    coverage: {
      coveredTerms: search.terms.filter((t) => !search.missingTerms.includes(t)),
      missingTerms: search.missingTerms,
      staleIds,
      totalNodes: index.stats.nodes,
    },
    summary,
    neighbors,
    clusters,
    precedents,
    suggestedResearchTopics: suggested,
    howToGet,
    truncatedCount: Math.max(0, search.total - summary.length),
    estimatedTokens: estimateTokens(summaryText),
    summaryText,
  };
}

/**
 * @purpose Return one note with full body and neighbors from a fresh index.
 * @param root Research vault root.
 * @param id Stable node ID.
 * @returns Note payload with markdown, absolute path and neighbors.
 */
export function showResearchNote(
  root: string,
  id: string
): {
  ok: boolean;
  note?: ReviewResearchNote;
  freshness?: ReviewResearchFreshness;
  markdown?: string;
  absPath?: string;
  neighbors?: ReviewResearchNeighbor[];
} {
  const index = ensureResearchIndex(root);
  const note = index.notes[id];
  if (!note) return { ok: false };
  const absPath = vaultAbsPath(root, note.path);
  return {
    ok: true,
    note,
    freshness: assessNoteFreshness(note),
    markdown: existsSync(absPath) ? readFileSync(absPath, 'utf8') : undefined,
    absPath,
    neighbors: neighborsOf(index, id, 1),
  };
}
