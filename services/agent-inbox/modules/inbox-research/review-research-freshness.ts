// @file: Deterministic research freshness/actuality assessment (age windows + repository anchor checks).
// @consumers: research CLI, review-research writer/indexer/maintenance
// @tasks: N/A

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { listResearchMarkdownFiles, parseResearchNodeAt } from './review-research-vault.ts';
import type { ReviewResearchNote } from './types/review-research-node.type.ts';

/** @purpose Default age (days) after which actuality verification is recommended. */
export const DEFAULT_VERIFY_AFTER_DAYS = 30;
/** @purpose Default age (days) after which research is considered stale without verification. */
export const DEFAULT_STALE_AFTER_DAYS = 90;
/** @purpose Freshness/actuality verdict for a research node. */
export type ReviewResearchFreshnessState = 'fresh' | 'verify' | 'stale' | 'unknown';
/** @purpose Repository availability/check status. */
export type ReviewResearchRepoStatus = 'not-applicable' | 'checked' | 'unavailable';

/** @purpose Repository-side freshness diagnostics for a node. */
export type ReviewResearchRepoFreshness = {
  /** @purpose Whether repository anchors were checked. */
  status: ReviewResearchRepoStatus;
  /** @purpose Resolved repository root used for git checks. */
  repo?: string;
  /** @purpose Commit SHA recorded when research was produced. */
  recordedCommit?: string;
  /** @purpose Current repository HEAD SHA. */
  currentCommit?: string;
  /** @purpose Whether recorded commit is an ancestor of current HEAD. */
  commitAncestor?: boolean;
  /** @purpose Date of current HEAD commit. */
  lastCommitDate?: string;
  /** @purpose Date of the latest commit touching extracted anchors. */
  lastAnchorCommitDate?: string;
  /** @purpose Anchor files changed after the research date. */
  changedAnchors: string[];
  /** @purpose Human-readable reason when repo check is unavailable. */
  reason?: string;
};

/** @purpose Freshness assessment of one research node. */
export type ReviewResearchFreshness = {
  /** @purpose Stable node ID. */
  id: string;
  /** @purpose Explicit research content date. */
  researched?: string;
  /** @purpose Last verification date, when present. */
  verified?: string;
  /** @purpose Effective date used for age calculation (max of researched/verified). */
  effectiveDate?: string;
  /** @purpose Age in whole days relative to assessment time. */
  ageDays: number | null;
  /** @purpose Non-aggressive freshness verdict. */
  state: ReviewResearchFreshnessState;
  /** @purpose Machine-readable reasons behind the verdict. */
  reasons: string[];
  /** @purpose Repository files referenced by the node body. */
  anchors: string[];
  /** @purpose Repository-side freshness diagnostics. */
  repo: ReviewResearchRepoFreshness;
};

/** @purpose Options controlling freshness assessment. */
export type ReviewResearchFreshnessOptions = {
  /** @purpose Assessment time ISO string (defaults to now). */
  now?: string;
  /** @purpose Days after which state becomes verify (default 30). */
  verifyAfterDays?: number;
  /** @purpose Days after which state becomes stale (default 90). */
  staleAfterDays?: number;
  /** @purpose Disable repository git checks when false. */
  checkRepo?: boolean;
};

/** @purpose Aggregate freshness report over a vault. */
export type ReviewResearchFreshnessReport = {
  /** @purpose Always true for a completed report. */
  ok: true;
  /** @purpose Research vault root. */
  root: string;
  /** @purpose Assessment time ISO string. */
  generatedAt: string;
  /** @purpose Effective thresholds used. */
  thresholds: {
    /** @purpose Verify-after age threshold in days. */
    verifyAfterDays: number;
    /** @purpose Stale-after age threshold in days. */
    staleAfterDays: number;
  };
  /** @purpose Item counts grouped by freshness state. */
  counts: Record<ReviewResearchFreshnessState, number>;
  /** @purpose Freshness assessments ordered by urgency. */
  items: ReviewResearchFreshness[];
};

/** @purpose Options for report assembly. */
export type ReviewResearchFreshnessReportOptions = ReviewResearchFreshnessOptions & {
  /** @purpose Node scope to assess (default knowledge). */
  scope?: 'knowledge' | 'all' | 'precedents' | 'sources';
};

const KNOWLEDGE_TYPES = new Set(['concept', 'pattern', 'pitfall', 'practice', 'decision']);
const DAY_MS = 24 * 60 * 60 * 1000;
const ANCHOR_RE =
  /(?<![\w./:@-])((?:[\w.@-]+\/)*[\w.@-]+\.(?:ts|tsx|js|jsx|mjs|cjs|svelte|md|mdx|json|ya?ml|css|scss|html|vue|py|go|rs|java|kt|kts|swift|c|cc|cpp|h|hpp|m|mm|sql|sh))(?::\d+(?:[-–,]\s*\d+)*)?/gi;

function parseDateMs(value?: string): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function gitOutput(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', ['-C', cwd, ...args], {
      encoding: 'utf8',
      timeout: 2500,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

/**
 * @purpose Extract repository file anchors mentioned in markdown text.
 * @invariant Deduplicated and sorted; URL/domain paths are ignored.
 * @param text Markdown body.
 * @returns Sorted repo-relative file paths.
 */
export function extractResearchAnchors(text: string): string[] {
  const anchors = new Set<string>();
  let match: RegExpExecArray | null;
  const re = new RegExp(ANCHOR_RE.source, 'gi');
  while ((match = re.exec(text)) !== null) {
    const raw = match[1]!;
    const path = raw
      .replace(/:\d+(?:[-–,]\s*\d+)*$/, '')
      .replace(/^\.\//, '')
      .replace(/[.,;:]+$/, '');
    if (!path || path.startsWith('http') || path.includes('://')) continue;
    if (!path.includes('/') && !/^(?:README|CHANGELOG|package|tsconfig)\./i.test(path)) {
      continue;
    }
    anchors.add(path);
  }
  return [...anchors].sort();
}

/**
 * @purpose Resolve the main repository root behind a clone or linked worktree.
 * @param [candidate] Repo/worktree path.
 * @returns Absolute main repository root or null when not a git repo.
 */
export function resolveGitRepoRoot(candidate?: string): string | null {
  if (!candidate || !existsSync(candidate)) return null;
  const common = gitOutput(candidate, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (common) {
    const base = common.endsWith('/') ? common.slice(0, -1) : common;
    if (base.endsWith('.git')) return dirname(base);
    if (base.endsWith('/.git')) return dirname(base);
  }
  const top = gitOutput(candidate, ['rev-parse', '--show-toplevel']);
  return top && existsSync(top) ? top : null;
}

/**
 * @purpose Resolve a local repository for a research MR when only project ref is known.
 * @param [mr] MR ref such as `group/project!123`.
 * @returns Main repo root only when its origin URL matches the MR project.
 */
export function resolveRepoFromMrRef(mr?: string): string | null {
  if (!mr || !mr.includes('!')) return null;
  const project = mr.split('!')[0] ?? '';
  const slash = project.indexOf('/');
  if (slash === -1) return null;
  const group = project.slice(0, slash);
  const name = project.slice(slash + 1);
  const dev = join(homedir(), 'Developer');
  const candidates = [join(dev, name), join(dev, group, name), join(dev, `@${group}`, name)];
  for (const candidate of candidates) {
    const root = resolveGitRepoRoot(candidate);
    if (!root) continue;
    const remote = gitOutput(root, ['remote', 'get-url', 'origin']) ?? '';
    if (remote.includes(`${group}/${name}`)) return root;
  }
  return null;
}

/**
 * @purpose Read repository provenance from an MR report context.json.
 * @param reportDir Absolute MR report directory (contains research.md/context.json).
 * @returns Resolved repo root and recorded commit when available.
 */
export function repoMetadataFromReport(reportDir: string): {
  repo?: string;
  commit?: string;
} {
  const contextPath = join(reportDir, 'context.json');
  if (!existsSync(contextPath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(contextPath, 'utf8')) as {
      worktree?: {
        path?: string;
        diffRefs?: { head_sha?: string; base_sha?: string; start_sha?: string };
      };
    };
    const worktreePath = parsed.worktree?.path;
    const diffRefs = parsed.worktree?.diffRefs;
    const commit = diffRefs?.head_sha || diffRefs?.base_sha || diffRefs?.start_sha || undefined;
    const repo = resolveGitRepoRoot(worktreePath) ?? undefined;
    return {
      ...(repo ? { repo } : {}),
      ...(commit ? { commit } : {}),
    };
  } catch {
    return {};
  }
}

function resolveNoteRepo(note: ReviewResearchNote): string | null {
  if (note.origin.repo) {
    const root = resolveGitRepoRoot(note.origin.repo);
    if (root) return root;
  }
  if (note.origin.report) {
    const meta = repoMetadataFromReport(note.origin.report);
    if (meta.repo) return meta.repo;
  }
  return resolveRepoFromMrRef(note.origin.mr);
}

function assessRepo(
  note: ReviewResearchNote,
  anchors: string[],
  effectiveMs: number | null
): ReviewResearchRepoFreshness {
  const recordedCommit = note.origin.commit;
  const hasRepoSignal = Boolean(note.origin.repo || note.origin.report || note.origin.mr);
  if (!hasRepoSignal) {
    return { status: 'not-applicable', changedAnchors: [] };
  }
  const repo = resolveNoteRepo(note);
  if (!repo) {
    return {
      status: 'unavailable',
      recordedCommit,
      changedAnchors: [],
      reason: 'repo-path-unavailable',
    };
  }
  const currentCommit = gitOutput(repo, ['rev-parse', 'HEAD']) ?? undefined;
  const lastCommitDate = gitOutput(repo, ['log', '-1', '--format=%cI', 'HEAD']) ?? undefined;
  if (!currentCommit) {
    return {
      status: 'unavailable',
      repo,
      recordedCommit,
      changedAnchors: [],
      reason: 'git-command-failed',
    };
  }
  let commitAncestor: boolean | undefined;
  let recordedCommitExists = false;
  if (recordedCommit) {
    const check = gitOutput(repo, ['cat-file', '-e', `${recordedCommit}^{commit}`]);
    recordedCommitExists = check !== null;
    if (recordedCommitExists) {
      commitAncestor =
        gitOutput(repo, ['merge-base', '--is-ancestor', recordedCommit, 'HEAD']) !== null;
    }
  }
  const anchorSet = new Set(anchors);
  const changed = new Set<string>();
  if (anchors.length > 0) {
    if (recordedCommitExists && recordedCommit && commitAncestor) {
      if (currentCommit !== recordedCommit) {
        const diff = gitOutput(repo, [
          'diff',
          '--name-only',
          `${recordedCommit}..HEAD`,
          '--',
          ...anchors,
        ]);
        for (const line of (diff ?? '').split('\n')) {
          const path = line.trim();
          if (path) changed.add(path);
        }
      }
    } else if (effectiveMs !== null) {
      const since = new Date(effectiveMs + 1000).toISOString();
      const log = gitOutput(repo, [
        'log',
        `--since=${since}`,
        '--name-only',
        '--format=',
        'HEAD',
        '--',
        ...anchors,
      ]);
      for (const line of (log ?? '').split('\n')) {
        const path = line.trim();
        if (path && (anchorSet.has(path) || anchors.some((a) => path.endsWith(`/${a}`)))) {
          changed.add(path);
        }
      }
    }
  }
  const lastAnchorCommitDate =
    anchors.length > 0
      ? (gitOutput(repo, ['log', '-1', '--format=%cI', 'HEAD', '--', ...anchors]) ?? undefined)
      : undefined;
  return {
    status: 'checked',
    repo,
    recordedCommit,
    currentCommit,
    ...(commitAncestor !== undefined ? { commitAncestor } : {}),
    lastCommitDate,
    lastAnchorCommitDate,
    changedAnchors: [...changed].sort(),
  };
}

/**
 * @purpose Assess freshness/actuality of one node without mutating it.
 * @param note Parsed research node.
 * @param [opts] Assessment time, thresholds and repo-check toggle.
 * @returns Freshness verdict with reasons and repo diagnostics.
 */
export function assessNoteFreshness(
  note: ReviewResearchNote,
  opts: ReviewResearchFreshnessOptions = {}
): ReviewResearchFreshness {
  const nowMs = parseDateMs(opts.now) ?? Date.now();
  const verifyAfterDays = opts.verifyAfterDays ?? DEFAULT_VERIFY_AFTER_DAYS;
  const staleAfterDays = Math.max(verifyAfterDays, opts.staleAfterDays ?? DEFAULT_STALE_AFTER_DAYS);
  const researchedMs = parseDateMs(note.researched);
  const verifiedMs = parseDateMs(note.verified);
  const effectiveMs =
    researchedMs !== null && verifiedMs !== null
      ? Math.max(researchedMs, verifiedMs)
      : (researchedMs ?? verifiedMs);
  const effectiveDate = effectiveMs === null ? undefined : new Date(effectiveMs).toISOString();
  const ageDays =
    effectiveMs === null ? null : Math.max(0, Math.floor((nowMs - effectiveMs) / DAY_MS));
  const anchors = extractResearchAnchors(note.body);
  const repo =
    opts.checkRepo === false
      ? { status: 'not-applicable' as const, changedAnchors: [] }
      : assessRepo(note, anchors, effectiveMs);
  const reasons: string[] = [];
  let state: ReviewResearchFreshnessState;
  if (ageDays === null) {
    state = 'unknown';
    reasons.push('missing-researched-date');
  } else if (ageDays > staleAfterDays) {
    state = 'stale';
    reasons.push(`age>${staleAfterDays}d`);
  } else if (ageDays > verifyAfterDays) {
    state = 'verify';
    reasons.push(`age>${verifyAfterDays}d`);
  } else {
    state = 'fresh';
  }
  if (repo.status === 'unavailable' && repo.reason) reasons.push(`repo:${repo.reason}`);
  if (repo.changedAnchors.length > 0) {
    reasons.push('repo-anchors-changed');
    if (state === 'fresh') state = 'verify';
  }
  return {
    id: note.id,
    ...(note.researched ? { researched: note.researched } : {}),
    ...(note.verified ? { verified: note.verified } : {}),
    ...(effectiveDate ? { effectiveDate } : {}),
    ageDays,
    state,
    reasons,
    anchors,
    repo,
  };
}

const STATE_ORDER: Record<ReviewResearchFreshnessState, number> = {
  stale: 0,
  verify: 1,
  unknown: 2,
  fresh: 3,
};

/**
 * @purpose Build an aggregate freshness report across the research vault.
 * @param root Research vault root.
 * @param [opts] Scope, time and thresholds.
 * @returns Counts and per-node freshness assessments.
 */
export function buildResearchFreshnessReport(
  root: string,
  opts: ReviewResearchFreshnessReportOptions = {}
): ReviewResearchFreshnessReport {
  const now = opts.now ?? new Date().toISOString();
  const verifyAfterDays = opts.verifyAfterDays ?? DEFAULT_VERIFY_AFTER_DAYS;
  const staleAfterDays = Math.max(verifyAfterDays, opts.staleAfterDays ?? DEFAULT_STALE_AFTER_DAYS);
  const scope = opts.scope ?? 'knowledge';
  const notes = listResearchMarkdownFiles(root).map((rel) => parseResearchNodeAt(root, rel));
  const selected = notes.filter((note) => {
    if (scope === 'all') return note.type !== 'map';
    if (scope === 'precedents') return note.type === 'case';
    if (scope === 'sources') return note.type === 'source';
    return KNOWLEDGE_TYPES.has(note.type);
  });
  const items = selected
    .map((note) =>
      assessNoteFreshness(note, {
        now,
        verifyAfterDays,
        staleAfterDays,
        checkRepo: opts.checkRepo,
      })
    )
    .sort(
      (a, b) =>
        STATE_ORDER[a.state] - STATE_ORDER[b.state] ||
        (b.ageDays ?? -1) - (a.ageDays ?? -1) ||
        a.id.localeCompare(b.id)
    );
  const counts: Record<ReviewResearchFreshnessState, number> = {
    fresh: 0,
    verify: 0,
    stale: 0,
    unknown: 0,
  };
  for (const item of items) counts[item.state]++;
  return {
    ok: true,
    root,
    generatedAt: now,
    thresholds: { verifyAfterDays, staleAfterDays },
    counts,
    items,
  };
}
