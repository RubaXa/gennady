// @file: Project-wide declared-deletion claims and history-aware `Deleted Files` baselines.
// @spec: SHARED
// @consumers: coverage-repository, audit-group, phase-context, rules-resolve, sdd-check
//
// D-2: a later approved ticket may delete files that an earlier completed phase still lists as
// Target Files. Re-verifying the earlier phase must not require those files to exist, while an
// undeclared disappearance stays an error. A declared deletion is legitimate only when a ticket
// actually lists the exact path under `Deleted Files`, and the path has a tracked Git baseline
// (current HEAD, or — after the deletion commit — the newest commit in HEAD history where the
// path still existed, i.e. the parent/ancestor of the deletion commit).

import { execFileSync } from 'node:child_process';
import { isAbsolute, relative as pathRelative, resolve, sep } from 'node:path';
import { readHeadContent } from '../common/changed-files.ts';
import { inspectRepoPath } from '../common/repo-path.ts';
import { extractSection } from './section.ts';
import { parseMetaInfo, parsePhaseDetail, parsePhasesOverview } from './ticket.ts';
import { collectTicketCorpus } from './ticket-resolve.ts';

/** @purpose One exact path declared under `Deleted Files` of one phase of one V2 ticket. */
export type DeclaredDeletionClaim = {
  /** @purpose Normalized repo-relative exact path. */
  readonly path: string;
  /** @purpose Repo-relative ticket path that declared the deletion. */
  readonly ticket: string;
  /** @purpose Declared Meta Task-ID, when readable. */
  readonly taskId: string | null;
  /** @purpose Phase id whose `Deleted Files` list holds the declaration. */
  readonly phase: string;
  /** @purpose True when the declaring ticket's Meta Status is `[x] DONE`. */
  readonly ticketDone: boolean;
};

/** @purpose Tracked baseline evidence for one deleted path. */
export type DeletedBaseline =
  | {
      /** @purpose Baseline found in HEAD or in a commit reachable from HEAD. */
      readonly status: 'ok';
      /** @purpose File bytes at the baseline commit. */
      readonly content: string;
      /** @purpose `HEAD` or exact commit SHA where the path still existed. */
      readonly commit: string;
    }
  | { readonly status: 'missing' }
  | { readonly status: 'error'; readonly detail: string };

const V2_TICKET_FILE_NAME = /^.+\.task\.[^/\\]+\.md$/;

function slash(value: string): string {
  return value.split('\\').join('/');
}

function repoRelative(root: string, file: string): string | null {
  const absolute = isAbsolute(file) ? file : resolve(root, file);
  const rel = pathRelative(resolve(root), absolute);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return slash(rel);
}

/**
 * @purpose Normalize a declared path through the same literal, containment-proven path rules used by coverage.
 * @param root Canonical project root.
 * @param raw Raw `Deleted Files` entry.
 * @returns Normalized repo-relative path, or null when the declaration is unsafe/inexact.
 */
function exactDeclaredPath(root: string, raw: string): string | null {
  const inspected = inspectRepoPath(root, raw, 'potential', 'literal-brackets');
  return inspected.ok ? inspected.relative : null;
}

/**
 * @purpose Extract every valid `Deleted Files` claim from one already-read ticket; malformed tickets authorize nothing.
 * @param root Canonical project root used for containment proofs.
 * @param ticket Repo-relative ticket path.
 * @param content Full ticket markdown.
 * @returns Claims, or null when the ticket's declaration structure is malformed/unreadable (fail closed).
 */
export function ticketDeletionClaims(
  root: string,
  ticket: string,
  content: string
): DeclaredDeletionClaim[] | null {
  if (!V2_TICKET_FILE_NAME.test(ticket.split('/').pop() ?? '')) return null;
  const meta = extractSection(content, 'META');
  const overview = extractSection(content, 'PHASES_OVERVIEW');
  if (meta.status !== 'ok' || overview.status !== 'ok') return null;
  const parsedMeta = parseMetaInfo(meta.content);
  if (!parsedMeta.taskId || !parsedMeta.status) return null;
  const phases = parsePhasesOverview(overview.content);
  if (phases.length === 0) return null;
  const ids = phases.map((phase) => phase.id);
  if (new Set(ids).size !== ids.length || ids.some((id) => !/^P[1-9][0-9]*$/.test(id))) return null;
  const claims: DeclaredDeletionClaim[] = [];
  for (const phase of phases) {
    const section = extractSection(content, `PHASE_${phase.id}`);
    if (section.status !== 'ok') return null;
    const detail = parsePhaseDetail(section.content);
    if (detail.pathIssues?.length) return null;
    for (const raw of detail.deletedFiles) {
      const normalized = exactDeclaredPath(root, raw);
      if (normalized === null) return null;
      claims.push({
        path: normalized,
        ticket,
        taskId: parsedMeta.taskId,
        phase: phase.id,
        ticketDone: parsedMeta.status.includes('[x]'),
      });
    }
  }
  return claims;
}

/**
 * @purpose Scan the project's V2 ticket corpus for declared deletions.
 * @param root Canonical project root.
 * @returns Every claim from structurally valid tickets; an unreadable corpus yields no claims (fail closed).
 */
export function collectDeclaredDeletionClaims(root: string): DeclaredDeletionClaim[] {
  const corpus = collectTicketCorpus(root);
  if (!corpus.ok) return [];
  const claims: DeclaredDeletionClaim[] = [];
  for (const ref of corpus.refs) {
    const relative = repoRelative(root, ref.file);
    if (relative === null) continue;
    const parsed = ticketDeletionClaims(root, relative, ref.content);
    if (parsed !== null) claims.push(...parsed);
  }
  return claims;
}

/**
 * @purpose Read the tracked baseline of a deleted path: HEAD first, then the newest reachable commit where it existed.
 * @invariant After a deletion commit HEAD no longer contains the file; the parent (or nearest ancestor that
 *   touched the path) still does. A path that never existed in tracked history has no baseline.
 * @param root Canonical project root.
 * @param relPath Normalized repo-relative path.
 * @returns Baseline bytes and commit, or `missing`/`error` without masking failures.
 */
export function readDeletedBaseline(root: string, relPath: string): DeletedBaseline {
  const head = readHeadContent(root, relPath);
  if (head.status === 'ok') return { status: 'ok', content: head.content, commit: 'HEAD' };
  if (head.status === 'error') {
    // Outside a Git worktree there is simply no tracked history; only a real Git failure is an error.
    let insideWorkTree = false;
    try {
      insideWorkTree =
        execFileSync('git', ['-C', root, 'rev-parse', '--is-inside-work-tree'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }).trim() === 'true';
    } catch {
      insideWorkTree = false;
    }
    if (!insideWorkTree) return { status: 'missing' };
    return {
      status: 'error',
      detail: `HEAD baseline read failed (${head.operation}, exit ${head.exitCode ?? 'spawn'})`,
    };
  }
  if (head.status === 'no-head') return { status: 'missing' };
  let history: string;
  try {
    history = execFileSync(
      'git',
      ['--literal-pathspecs', '-C', root, 'rev-list', 'HEAD', '--', relPath],
      { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }
    ).trim();
  } catch {
    return { status: 'error', detail: 'history baseline read failed (rev-list)' };
  }
  // Newest first: the deletion commit itself lacks the path; the next commit that touched it has it.
  for (const commit of history.split('\n').filter(Boolean).slice(0, 64)) {
    try {
      const content = execFileSync('git', ['-C', root, 'show', `${commit}:${relPath}`], {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return { status: 'ok', content, commit };
    } catch {
      // The path is absent at this commit (e.g. the deletion commit itself); keep walking history.
    }
  }
  return { status: 'missing' };
}

/**
 * @purpose True when the path is declared deleted by a ticket and was actually tracked at some baseline.
 * @param root Canonical project root.
 * @param relPath Normalized repo-relative path.
 * @param [claims] Pre-collected claims to avoid rescanning the corpus.
 * @returns True only for a declared deletion with a provable tracked history.
 */
export function declaredDeletionBaseline(
  root: string,
  relPath: string,
  claims?: readonly DeclaredDeletionClaim[]
): boolean {
  const declared = (claims ?? collectDeclaredDeletionClaims(root)).some(
    (claim) => claim.path === relPath
  );
  return declared && readDeletedBaseline(root, relPath).status === 'ok';
}

/**
 * @purpose Paths that a ticket's `Deleted Files` may legitimately explain as absent in the current phase.
 * @invariant A claim from the selected ticket's own current phase cannot excuse its own missing target;
 *   every claim still requires a tracked baseline so an undeclared or fabricated disappearance is not hidden.
 * @param root Canonical project root.
 * @param selectedTicket Repo-relative ticket under validation (or null when unknown).
 * @param selectedPhases Phases whose own declarations are the active phase, not a foreign deletion.
 * @param [claims] Pre-collected claims.
 * @returns Set of paths whose absence a foreign/later declaration explains.
 */
export function legitimateForeignDeletions(
  root: string,
  selectedTicket: string | null,
  selectedPhases: ReadonlySet<string>,
  claims?: readonly DeclaredDeletionClaim[]
): ReadonlySet<string> {
  const all = claims ?? collectDeclaredDeletionClaims(root);
  const candidates = new Set<string>();
  for (const claim of all) {
    if (
      selectedTicket !== null &&
      claim.ticket === selectedTicket &&
      selectedPhases.has(claim.phase)
    )
      continue;
    candidates.add(claim.path);
  }
  const legitimate = new Set<string>();
  for (const path of candidates)
    if (readDeletedBaseline(root, path).status === 'ok') legitimate.add(path);
  return legitimate;
}
