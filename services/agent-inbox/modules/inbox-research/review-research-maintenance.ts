// @file: Deterministic clean-up/repair maintenance for the review-research vault.
// @consumers: research CLI, maintenance scripts/benchmarks
// @tasks: N/A

import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import {
  buildResearchIndex,
  isKnowledgeNodeType,
  isResearchIndexFresh,
} from './review-research-indexer.ts';
import { isMeaningfulResearchTag, isPlaceholderResearchValue } from './review-research-text.ts';
import { repoMetadataFromReport, resolveRepoFromMrRef } from './review-research-freshness.ts';
import {
  listResearchMarkdownFiles,
  parseResearchNodeAt,
  replaceResearchSection,
  serializeResearchNode,
  vaultAbsPath,
  writeResearchText,
} from './review-research-vault.ts';
import type {
  ReviewResearchNodeType,
  ReviewResearchNote,
  ReviewResearchOrigin,
  ReviewResearchRelation,
} from './types/review-research-node.type.ts';

/** @purpose Selective cleanup options for the research vault repair pass. */
export type ReviewResearchRepairOptions = {
  /** @purpose Archive 1:1 external-source stub nodes (default true). */
  archiveStubSources?: boolean;
  /** @purpose Archive legacy imported orphan case documents (default true). */
  archiveLegacyImports?: boolean;
  /** @purpose Archive nodes that still contain placeholder scaffold content (default true). */
  archivePlaceholders?: boolean;
  /** @purpose Compute the repair plan without writing files (default false). */
  dryRun?: boolean;
};

/** @purpose One archived node entry. */
export type ReviewResearchArchivedEntry = {
  /** @purpose Stable ID of the archived node. */
  id: string;
  /** @purpose Node type before archiving. */
  type: ReviewResearchNodeType;
  /** @purpose Why the node was archived. */
  reason: 'stub-source' | 'placeholder' | 'legacy-import';
  /** @purpose Original vault-relative active path. */
  from: string;
  /** @purpose New vault-relative archive path. */
  to: string;
};

/** @purpose Summary of a repair pass. */
export type ReviewResearchRepairResult = {
  /** @purpose Always true for a completed repair/plan. */
  ok: true;
  /** @purpose Absolute vault root that was repaired. */
  root: string;
  /** @purpose True when only a plan was computed. */
  dryRun: boolean;
  /** @purpose Nodes archived (or planned for archive in dry-run). */
  archived: ReviewResearchArchivedEntry[];
  /** @purpose Active nodes updated with change tags. */
  updated: Array<{ id: string; changes: string[] }>;
  /** @purpose Aggregate counters for the repair pass. */
  counts: {
    /** @purpose Archived 1:1 source stubs. */
    archivedSources: number;
    /** @purpose Archived placeholder nodes. */
    archivedPlaceholders: number;
    /** @purpose Archived legacy import cases. */
    archivedLegacy: number;
    /** @purpose Active nodes changed by the repair pass. */
    updatedNodes: number;
    /** @purpose Relations removed because their target was archived/missing. */
    removedRelations: number;
    /** @purpose Duplicate section bodies replaced with n/a pointers. */
    dedupedSections: number;
    /** @purpose Non-meaningful tags removed. */
    cleanedTags: number;
    /** @purpose Active nodes that received a researched date backfill. */
    datedNodes: number;
    /** @purpose Active nodes that received origin.repo/commit backfill from report context. */
    repoBackfilled: number;
  };
};

type SectionSpan = { heading: string; text: string };

const PLACEHOLDER_MARKER_RE = /(?:<!--\s*(?:FILL|TODO)\b|\bFILL:\s*research worker\b)/i;

function sectionsOf(body: string): SectionSpan[] {
  const out: SectionSpan[] = [];
  for (const match of body.matchAll(/^##\s+(.+)$/gm)) {
    const heading = match[1]!.trim();
    const start = (match.index ?? 0) + match[0].length;
    const rest = body.slice(start);
    const next = rest.search(/^##\s+/m);
    out.push({ heading, text: (next === -1 ? rest : rest.slice(0, next)).trim() });
  }
  return out;
}

function normalizeSectionText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function isStubSource(note: ReviewResearchNote): boolean {
  if (note.type !== 'source') return false;
  const summary = sectionsOf(note.body).find((s) => s.heading === 'Суть')?.text ?? '';
  return summary.includes('Внешний источник:');
}

function isLegacyImport(note: ReviewResearchNote): boolean {
  return (
    note.type === 'case' &&
    note.origin.topic === 'import' &&
    note.tags.includes('imported') &&
    note.relations.length === 0
  );
}

function isPlaceholderNode(note: ReviewResearchNote): boolean {
  if (PLACEHOLDER_MARKER_RE.test(note.body)) return true;
  const summary = sectionsOf(note.body).find((s) => s.heading === 'Суть')?.text ?? '';
  return isPlaceholderResearchValue(summary);
}

function dedupeSections(body: string): { body: string; fixed: number } {
  let next = body;
  let fixed = 0;
  const sections = sectionsOf(next);
  const byHeading = new Map(sections.map((s) => [s.heading, s.text]));
  const practice = byHeading.get('Практика / решение');
  const risks = byHeading.get('Риски и компромиссы');
  if (
    practice !== undefined &&
    risks !== undefined &&
    !isPlaceholderResearchValue(practice) &&
    normalizeSectionText(practice).length >= 80 &&
    normalizeSectionText(practice) === normalizeSectionText(risks)
  ) {
    next = replaceResearchSection(
      next,
      'Практика / решение',
      'n/a — отдельное решение не сформулировано (см. ## Суть и ## Риски и компромиссы).'
    );
    fixed++;
  }
  const seen = new Map<string, string>();
  for (const section of sectionsOf(next)) {
    const normalized = normalizeSectionText(section.text);
    if (isPlaceholderResearchValue(normalized) || normalized.length < 80) continue;
    const previous = seen.get(normalized);
    if (previous && previous !== section.heading) {
      next = replaceResearchSection(next, section.heading, `n/a — дублирует ## ${previous}.`);
      fixed++;
    } else if (!previous) {
      seen.set(normalized, section.heading);
    }
  }
  return { body: next, fixed };
}

function relationLines(relations: ReviewResearchRelation[]): string {
  return relations.length > 0
    ? relations.map((r) => `- \`${r.rel}\` → [[${r.to}]]`).join('\n')
    : 'n/a — связей пока нет.';
}

function archivePath(root: string, kind: string, relPath: string): string {
  const to = `.archive/${kind}/${basename(relPath)}`;
  const abs = vaultAbsPath(root, to);
  mkdirSync(dirname(abs), { recursive: true });
  return to;
}

/**
 * @purpose Repair the active research vault: archive junk nodes, prune dangling links, dedupe sections, clean tags.
 * @invariant Idempotent: a second pass over an already clean vault changes nothing.
 * @param root Research vault root.
 * @param [opts] Selective cleanup options.
 * @returns Structured summary of archived/updated nodes and counts.
 */
export function repairResearchVault(
  root: string,
  opts: ReviewResearchRepairOptions = {}
): ReviewResearchRepairResult {
  const archiveStubSources = opts.archiveStubSources ?? true;
  const archiveLegacyImports = opts.archiveLegacyImports ?? true;
  const archivePlaceholders = opts.archivePlaceholders ?? true;
  const dryRun = opts.dryRun === true;
  const relPaths = listResearchMarkdownFiles(root);
  const notes = relPaths.map((rel) => parseResearchNodeAt(root, rel));
  const activeIds = new Set(notes.map((n) => n.id));
  const archived: ReviewResearchArchivedEntry[] = [];
  const archivedIds = new Set<string>();

  for (const note of notes) {
    let reason: ReviewResearchArchivedEntry['reason'] | undefined;
    if (archiveStubSources && isStubSource(note)) reason = 'stub-source';
    else if (archivePlaceholders && isPlaceholderNode(note)) reason = 'placeholder';
    else if (archiveLegacyImports && isLegacyImport(note)) reason = 'legacy-import';
    if (!reason) continue;
    const kind =
      reason === 'stub-source' ? 'sources' : reason === 'placeholder' ? 'placeholders' : 'legacy';
    const to = archivePath(root, kind, note.path);
    archived.push({ id: note.id, type: note.type, reason, from: note.path, to });
    archivedIds.add(note.id);
  }

  for (const id of archivedIds) activeIds.delete(id);

  const updated: Array<{ id: string; changes: string[] }> = [];
  const counts = {
    archivedSources: archived.filter((a) => a.reason === 'stub-source').length,
    archivedPlaceholders: archived.filter((a) => a.reason === 'placeholder').length,
    archivedLegacy: archived.filter((a) => a.reason === 'legacy-import').length,
    updatedNodes: 0,
    removedRelations: 0,
    dedupedSections: 0,
    cleanedTags: 0,
    datedNodes: 0,
    repoBackfilled: 0,
  };
  const now = new Date().toISOString();

  const overrides = new Map<string, { body: string; changes: string[] }>();
  const addOverride = (note: ReviewResearchNote, body: string, change: string): void => {
    const prev = overrides.get(note.id);
    overrides.set(note.id, {
      body,
      changes: [...new Set([...(prev?.changes ?? []), change])],
    });
  };
  const originOverrides = new Map<string, ReviewResearchOrigin>();
  const activeNotes = notes.filter((note) => !archivedIds.has(note.id));
  const researchedOverrides = new Map<string, string>();
  for (const note of activeNotes) {
    const validDate = (value?: string): number | null => {
      if (!value) return null;
      const ms = Date.parse(value);
      return Number.isFinite(ms) ? ms : null;
    };
    if (!note.researched && note.type !== 'map') {
      const fallbackMs = validDate(note.origin.run) ?? validDate(note.created) ?? Date.now();
      researchedOverrides.set(note.id, new Date(fallbackMs).toISOString());
      addOverride(note, overrides.get(note.id)?.body ?? note.body, 'researched-filled');
      counts.datedNodes++;
    }
    if (note.origin.report || note.origin.mr) {
      const meta = note.origin.report ? repoMetadataFromReport(note.origin.report) : {};
      const repo = meta.repo ?? resolveRepoFromMrRef(note.origin.mr) ?? undefined;
      const current = originOverrides.get(note.id) ?? note.origin;
      const patch: ReviewResearchOrigin = { ...current };
      let changed = false;
      if (!current.repo && repo) {
        patch.repo = repo;
        changed = true;
      }
      if (!current.commit && meta.commit) {
        patch.commit = meta.commit;
        changed = true;
      }
      if (changed) {
        originOverrides.set(note.id, patch);
        addOverride(note, overrides.get(note.id)?.body ?? note.body, 'repo-provenance');
        counts.repoBackfilled++;
      }
    }
  }
  const casesByKnowledge = new Map<string, ReviewResearchNote[]>();
  for (const candidate of activeNotes) {
    if (candidate.type !== 'case') continue;
    for (const relation of candidate.relations) {
      if (relation.rel !== 'informed_by') continue;
      const list = casesByKnowledge.get(relation.to) ?? [];
      list.push(candidate);
      casesByKnowledge.set(relation.to, list);
    }
  }
  for (const note of activeNotes) {
    if (!isKnowledgeNodeType(note.type)) continue;
    const linkedCases = (casesByKnowledge.get(note.id) ?? [])
      .slice()
      .sort((a, b) => (a.created ?? '').localeCompare(b.created ?? '') || a.id.localeCompare(b.id));
    const targetCase = linkedCases[0];
    if (targetCase && (!note.origin.mr || !note.origin.topic || !note.origin.report)) {
      const filled: ReviewResearchOrigin = { ...note.origin };
      let filledAny = false;
      for (const key of ['mr', 'report', 'topic', 'run'] as const) {
        if (!filled[key] && targetCase.origin[key]) {
          filled[key] = targetCase.origin[key];
          filledAny = true;
        }
      }
      if (filledAny) {
        originOverrides.set(note.id, {
          ...(originOverrides.get(note.id) ?? note.origin),
          ...filled,
        });
        addOverride(note, overrides.get(note.id)?.body ?? note.body, 'provenance-filled');
      }
    }
    if (note.origin.worker !== 'research-ingest' || note.origin.topic || note.origin.report) {
      continue;
    }
    const legacySections = sectionsOf(note.body);
    const signs = legacySections.find((s) => s.heading === 'Признаки')?.text ?? '';
    const boundaries = legacySections.find((s) => s.heading === 'Границы применимости')?.text ?? '';
    const realSigns = signs && !isPlaceholderResearchValue(signs) ? signs : '';
    const realBoundaries = boundaries && !isPlaceholderResearchValue(boundaries) ? boundaries : '';
    if (!realSigns && !realBoundaries) continue;
    let nextKnowledgeBody = note.body;
    if (realSigns) {
      nextKnowledgeBody = replaceResearchSection(
        nextKnowledgeBody,
        'Признаки',
        'n/a — признаки не указаны.'
      );
    }
    if (realBoundaries) {
      nextKnowledgeBody = replaceResearchSection(
        nextKnowledgeBody,
        'Границы применимости',
        'n/a — границы не указаны.'
      );
    }
    addOverride(note, nextKnowledgeBody, 'legacy-fields-migrated');
    if (!targetCase) continue;
    const caseBody = overrides.get(targetCase.id)?.body ?? targetCase.body;
    const currentBoundaries =
      sectionsOf(caseBody).find((s) => s.heading === 'Границы применимости')?.text ?? '';
    const parts = [`Перенесено из knowledge-узла [[${note.id}]]:`];
    if (realBoundaries) parts.push(`Применимость к MR: ${realBoundaries}`);
    if (realSigns) parts.push(`Зачем (что в MR зависит): ${realSigns}`);
    const addition = parts.join('\n\n');
    const nextCaseBody = isPlaceholderResearchValue(currentBoundaries)
      ? replaceResearchSection(caseBody, 'Границы применимости', addition)
      : replaceResearchSection(
          caseBody,
          'Границы применимости',
          `${currentBoundaries}\n\n${addition}`
        );
    addOverride(targetCase, nextCaseBody, 'legacy-context-received');
  }

  for (const note of notes) {
    if (archivedIds.has(note.id)) continue;
    const changes: string[] = [...(overrides.get(note.id)?.changes ?? [])];
    const relations = note.relations.filter((relation) => activeIds.has(relation.to));
    const removedRelations = note.relations.length - relations.length;
    if (removedRelations > 0) {
      counts.removedRelations += removedRelations;
      changes.push(`relations-${removedRelations}`);
    }
    const deduped = dedupeSections(overrides.get(note.id)?.body ?? note.body);
    let body = deduped.body;
    if (deduped.fixed > 0) {
      counts.dedupedSections += deduped.fixed;
      changes.push(`sections-${deduped.fixed}`);
    }
    const nextRelationsBlock = relationLines(relations);
    const currentRelationsBlock =
      sectionsOf(body)
        .find((s) => s.heading === 'Связи')
        ?.text.trim() ?? '';
    if (normalizeSectionText(currentRelationsBlock) !== normalizeSectionText(nextRelationsBlock)) {
      body = replaceResearchSection(body, 'Связи', nextRelationsBlock);
      if (!changes.some((c) => c.startsWith('relations-'))) changes.push('relations-rendered');
    }
    const tags = note.tags.filter((tag) => isMeaningfulResearchTag(tag));
    const cleanedTags = note.tags.length - tags.length;
    if (cleanedTags > 0) {
      counts.cleanedTags += cleanedTags;
      changes.push(`tags-${cleanedTags}`);
    }
    const changed = changes.length > 0;
    if (!changed) continue;
    counts.updatedNodes++;
    updated.push({ id: note.id, changes });
    if (dryRun) continue;
    const serialized = serializeResearchNode({
      ...note,
      relations,
      tags,
      origin: originOverrides.get(note.id) ?? note.origin,
      researched: researchedOverrides.get(note.id) ?? note.researched ?? note.created ?? now,
      body: body.trim(),
      updated: now,
      contentHash: '',
    });
    writeResearchText(root, note.path, serialized);
  }

  if (!dryRun) {
    for (const entry of archived) {
      const fromAbs = vaultAbsPath(root, entry.from);
      const toAbs = vaultAbsPath(root, entry.to);
      if (existsSync(fromAbs)) {
        mkdirSync(dirname(toAbs), { recursive: true });
        renameSync(fromAbs, toAbs);
      }
    }
    if (archived.length > 0 || updated.length > 0 || !isResearchIndexFresh(root)) {
      buildResearchIndex(root);
    }
  }

  return {
    ok: true,
    root,
    dryRun,
    archived,
    updated,
    counts,
  };
}
