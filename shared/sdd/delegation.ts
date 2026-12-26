// @file: Autonomous-mode delegation record + approval-marker validation (ARTIFACT_APPROVAL_MARKER).
// @spec: SHARED
// @consumers: sdd-check, sdd-state, sdd-task, sdd-verify
//
// Manual approvals (`Operator decision: approved`, plus legacy `утверждено оператором`) keep their
// existing meaning. A delegated decision (`Operator decision: delegated — <ID> (...)`) is a distinct
// representation: it is accepted only while a matching delegation record in `specs/DELEGATION.md`
// is active, names this project, covers the reviewed artifacts in its scope, has a current
// independent review, and the reviewed artifacts have not changed since their approval commit.
// Delegated approvals never disable independent review, audit, BDD, coverage, pre-commit or DoD.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { stagedReader } from './review-index.ts';
import { extractSection } from './section.ts';
import { nextMarkdownFence, type MarkdownFence } from './markdown-fence.ts';
import { isGroupReceipt } from './group-receipt.ts';
import { maskTrackerBookkeeping } from './tracker.ts';
import type { Finding } from './finding.ts';

/** @purpose Canonical project delegation record path. */
export const DELEGATION_FILE = 'specs/DELEGATION.md';

/** @purpose Parsed delegation record from `specs/DELEGATION.md`. */
export type DelegationRecord = {
  /** @purpose Delegation-ID token referenced by delegated approval markers. */
  readonly id: string;
  /** @purpose Canonical project root or the primary checkout that registered this linked worktree. */
  readonly project: string;
  /** @purpose Raw Status field value. */
  readonly statusRaw: string;
  /** @purpose Effective state after status/expiry/shape checks. */
  readonly state: 'active' | 'inactive' | 'invalid';
  /** @purpose Human-readable reason when the state is not active. */
  readonly stateDetail: string;
  /** @purpose Granted date, when recorded. */
  readonly granted: string | null;
  /** @purpose Optional expiry date; expired records are inactive. */
  readonly expires: string | null;
  /** @purpose Machine-readable scope tokens (backticked paths/scopes/globs) covering reviewed artifacts. */
  readonly scopeTokens: readonly string[];
  /** @purpose One-based line of the Delegation-ID field when known. */
  readonly line: number | null;
};

/** @purpose Loaded delegation record set and record-shape issues. */
export type DelegationState = {
  /** @purpose Whether `specs/DELEGATION.md` exists in the project. */
  readonly present: boolean;
  /** @purpose Repo-relative delegation file path. */
  readonly file: string;
  /** @purpose Parsed records, in document order. */
  readonly records: readonly DelegationRecord[];
  /** @purpose Record-shape issues (malformed or incomplete record fields). */
  readonly issues: readonly string[];
};

type ApprovalSection = {
  readonly kind: 1 | 2;
  readonly heading: string;
  readonly line: number;
  readonly fields: readonly {
    readonly name: string;
    readonly value: string;
    readonly line: number;
  }[];
};

type DelegatedDecision = {
  readonly id: string;
  readonly date: string | null;
  readonly basis: string;
  readonly artifacts: readonly string[];
  readonly commit: string | null;
  readonly snapshot: string | null;
  readonly raw: string;
};

type DecisionParse =
  | { readonly kind: 'pending' }
  | { readonly kind: 'approved'; readonly raw: string }
  | { readonly kind: 'delegated'; readonly decision: DelegatedDecision }
  | { readonly kind: 'invalid'; readonly detail: string };

type ApprovalOutcome = {
  readonly kind: 1 | 2;
  readonly line: number;
  readonly state: 'pending' | 'manual-approved' | 'delegated-approved' | 'invalid';
  readonly reasons: readonly string[];
  readonly delegationId: string | null;
};

function slash(value: string): string {
  return value.split('\\').join('/');
}

function repoRelative(root: string, file: string): string | null {
  const absolute = isAbsolute(file) ? file : resolve(root, file);
  const rel = relative(resolve(root), absolute);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return slash(rel);
}

function today(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function backticked(value: string): string[] {
  return [...value.matchAll(/`([^`]+)`/g)].map((match) => match[1]!.trim()).filter(Boolean);
}

/** @purpose Whether one scope token covers one repo-relative artifact path. */
function scopeTokenMatches(token: string, artifact: string): boolean {
  const t = token.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!t || /\s/.test(t)) return false;
  if (t === '*' || t === '**') return true;
  if (t.includes('*')) {
    const pattern = t
      .split('**')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*'))
      .join('.*');
    return new RegExp(`^${pattern}$`).test(artifact);
  }
  if (t.endsWith('/')) return artifact.startsWith(t);
  if (t.includes('/')) return artifact === t || artifact.startsWith(`${t}/`);
  return artifact
    .split('/')
    .some(
      (segment) =>
        segment === t || (t.includes('.') && (segment.endsWith(`.${t}`) || segment.endsWith(t)))
    );
}

function scopeCovers(record: DelegationRecord, artifact: string): boolean {
  return record.scopeTokens.some((token) => scopeTokenMatches(token, artifact));
}

function parseDelegationBlocks(content: string, now: Date): DelegationState {
  const issues: string[] = [];
  const records: DelegationRecord[] = [];
  const lines = content.split('\n');
  const starts: number[] = [];
  for (const [index, line] of lines.entries()) {
    if (/^\s*-\s+\*\*Delegation-ID:\*\*/i.test(line)) starts.push(index);
  }
  if (starts.length === 0) {
    return {
      present: true,
      file: DELEGATION_FILE,
      records,
      issues: ['delegation record has no `- **Delegation-ID:**` field'],
    };
  }
  for (let block = 0; block < starts.length; block++) {
    const from = starts[block]!;
    const to = block + 1 < starts.length ? starts[block + 1]! : lines.length;
    type Field = { name: string; value: string; line: number };
    const fields: Field[] = [];
    for (let i = from; i < to; i++) {
      const raw = lines[i]!;
      const match = /^\s*-\s+\*\*([^*]+?):\*\*\s*(.*)$/.exec(raw);
      if (match) {
        fields.push({ name: match[1]!.trim(), value: match[2]!.trim(), line: i + 1 });
      } else if (fields.length > 0 && raw.trim() !== '') {
        const last = fields[fields.length - 1]!;
        fields[fields.length - 1] = { ...last, value: `${last.value}\n${raw}` };
      }
    }
    const field = (pattern: RegExp): Field | undefined =>
      fields.find((entry) => pattern.test(entry.name));
    const idField = field(/^Delegation-ID$/i);
    const id = backticked(idField?.value ?? '')[0] ?? idField?.value.trim() ?? '';
    const idLine = idField?.line ?? null;
    const projectField = field(/^Project\b/i);
    const projectRaw = projectField?.value ?? '';
    const project = backticked(projectRaw)[0] ?? projectRaw.split(/\s+/)[0] ?? '';
    const statusField = field(/^Status\b/i);
    const statusRaw = statusField?.value.split('\n')[0]?.trim() ?? '';
    const grantedField = field(/^Granted\b/i);
    const expiresField = field(/^(?:Expires|Valid until|Until)\b/i);
    const expiresRaw = expiresField?.value.split('\n')[0]?.trim() ?? '';
    const expires = /^\d{4}-\d{2}-\d{2}$/.test(expiresRaw) ? expiresRaw : null;
    const scopeField = field(/^Scope\b/i);
    const scopeText = fields
      .filter((entry) => /^Scope\b/i.test(entry.name))
      .map((entry) => entry.value)
      .join('\n');
    const scopeTokens = [...new Set(backticked(scopeText))].filter((token) => !/\s/.test(token));
    const boundariesField = field(/^Boundaries\b/i);
    const evidenceField = field(/^Evidence\b/i);
    const blockIssues: string[] = [];
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(id))
      blockIssues.push('Delegation-ID is missing or malformed');
    if (!project) blockIssues.push('Project is missing');
    if (!statusRaw) blockIssues.push('Status is missing');
    if (scopeTokens.length === 0)
      blockIssues.push('Scope names no machine-readable backticked paths/scopes');
    if (!boundariesField?.value.trim()) blockIssues.push('Boundaries is missing');
    if (!evidenceField?.value.trim()) blockIssues.push('Evidence required is missing');
    let state: DelegationRecord['state'] = 'active';
    let stateDetail = 'active';
    const statusWord =
      statusRaw
        .toLowerCase()
        .replace(/[`*_]/g, '')
        .split(/[\s(,;]/)[0] ?? '';
    if (statusWord !== 'active') {
      state = 'inactive';
      stateDetail = `delegation status is "${statusWord || 'missing'}" (not active)`;
    } else if (expires !== null && today(now) > expires) {
      state = 'inactive';
      stateDetail = `delegation expired on ${expires}`;
    }
    if (blockIssues.length > 0) {
      state = 'invalid';
      stateDetail = blockIssues.join('; ');
    }
    records.push({
      id,
      project,
      statusRaw,
      state,
      stateDetail,
      granted: grantedField?.value.split('\n')[0]?.trim() ?? null,
      expires,
      scopeTokens,
      line: idLine,
    });
    for (const issue of blockIssues)
      issues.push(`${DELEGATION_FILE}: ${id || '(no id)'}: ${issue}`);
    if (!scopeField) issues.push(`${DELEGATION_FILE}: ${id || '(no id)'}: Scope is missing`);
  }
  const ids = records.map((record) => record.id);
  for (const id of ids) {
    if (ids.filter((value) => value === id).length > 1)
      issues.push(`${DELEGATION_FILE}: duplicate Delegation-ID ${id}`);
  }
  return { present: true, file: DELEGATION_FILE, records, issues };
}

/**
 * @purpose Load and validate the project's `specs/DELEGATION.md` record(s).
 * @param root Canonical project root.
 * @param [options] Clock for expiry checks and optional preloaded content.
 * @returns Records and record-shape issues; absent file is `present: false` without issues.
 */
export function loadDelegation(
  root: string,
  options: { readonly now?: Date; readonly content?: string } = {}
): DelegationState {
  const now = options.now ?? new Date();
  const file = resolve(root, DELEGATION_FILE);
  let content = options.content;
  if (content === undefined) {
    if (!existsSync(file))
      return { present: false, file: DELEGATION_FILE, records: [], issues: [] };
    try {
      content = readFileSync(file, 'utf8');
    } catch {
      return {
        present: true,
        file: DELEGATION_FILE,
        records: [],
        issues: [`${DELEGATION_FILE}: delegation record is unreadable`],
      };
    }
  }
  return parseDelegationBlocks(content, now);
}

/** @purpose All approval sections (`### Approval #1` / `## Approval #2`) with their fields, outside fences. */
function approvalSections(content: string): ApprovalSection[] {
  const lines = content.split('\n');
  const headings: { index: number; level: number; kind: 1 | 2; text: string }[] = [];
  let fence: MarkdownFence | null = null;
  for (const [index, raw] of lines.entries()) {
    const wasInFence = fence !== null;
    fence = nextMarkdownFence(raw, fence);
    if (wasInFence || fence !== null) continue;
    const match = /^(#{2,3})\s+Approval #([12])\b(.*)$/.exec(raw.trim());
    if (match) {
      headings.push({
        index,
        level: match[1]!.length,
        kind: Number(match[2]) as 1 | 2,
        text: raw.trim(),
      });
    }
  }
  const sections: ApprovalSection[] = [];
  for (const heading of headings) {
    let end = lines.length;
    for (const other of headings) {
      if (other.index > heading.index && other.level <= heading.level) {
        end = other.index;
        break;
      }
    }
    const fields: { name: string; value: string; line: number }[] = [];
    for (let i = heading.index + 1; i < end; i++) {
      const raw = lines[i]!;
      const match = /^\s*-\s+\*\*([^*]+?):\*\*\s*(.*)$/.exec(raw);
      if (match) {
        fields.push({ name: match[1]!.trim(), value: match[2]!.trim(), line: i + 1 });
      } else if (fields.length > 0 && raw.startsWith('  ') && raw.trim() !== '') {
        const last = fields[fields.length - 1]!;
        fields[fields.length - 1] = { ...last, value: `${last.value} ${raw.trim()}` };
      }
    }
    sections.push({ kind: heading.kind, heading: heading.text, line: heading.index + 1, fields });
  }
  return sections;
}

function fieldOf(
  section: ApprovalSection,
  pattern: RegExp
): { name: string; value: string; line: number } | undefined {
  return section.fields.find((entry) => pattern.test(entry.name));
}

function parseDelegatedDecision(
  value: string
): { ok: true; decision: DelegatedDecision } | { ok: false; detail: string } {
  const match = /^delegated\s*[—–-]+\s*([A-Za-z][A-Za-z0-9_-]*)\s*\(([\s\S]*)\)\s*$/.exec(
    value.trim()
  );
  if (!match)
    return {
      ok: false,
      detail:
        'delegated decision must read `Operator decision: delegated — <DELEGATION-ID> (<date>; basis: <review/checks>; artifacts: <paths>; [commit: <sha>])`',
    };
  const id = match[1]!;
  const body = match[2]!;
  const parts = body
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean);
  let date: string | null = null;
  let basis = '';
  let artifactsText = '';
  let commit: string | null = null;
  let snapshot: string | null = null;
  for (const part of parts) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(part)) {
      date = part;
      continue;
    }
    const kv = /^([^:]+):\s*([\s\S]*)$/.exec(part);
    if (!kv) continue;
    const key = kv[1]!.trim().toLowerCase();
    const rawValue = kv[2]!.trim();
    if (key === 'snapshot') {
      if (snapshot !== null || !/^(?:[0-9a-f]{64}|staged)$/.test(rawValue))
        return { ok: false, detail: 'invalid or duplicate delegated snapshot' };
      snapshot = rawValue;
    } else if (key === 'basis') basis = rawValue;
    else if (key === 'artifacts' || key === 'артефакты') artifactsText = rawValue;
    else if (key === 'commit') commit = /^[0-9a-f]{7,40}$/i.test(rawValue) ? rawValue : null;
  }
  const fromArtifacts = backticked(artifactsText);
  const artifacts =
    fromArtifacts.length > 0
      ? fromArtifacts
      : artifactsText
          .split(',')
          .map((item) => item.trim().replace(/^`|`$/g, ''))
          .filter(Boolean);
  if (commit === null) {
    const at =
      /@\s*([0-9a-f]{7,40})\b/.exec(body) ?? /\bcommit\s*[:=]\s*([0-9a-f]{7,40})\b/i.exec(body);
    commit = at?.[1] ?? null;
  }
  if (snapshot !== null && (commit !== null || parts.some((part) => /^commit\s*:/i.test(part))))
    return { ok: false, detail: 'use either a delegated snapshot or a commit, never both' };
  if (!basis)
    return {
      ok: false,
      detail:
        'delegated decision must state `basis: <current independent review + mechanical checks>`',
    };
  if (artifacts.length === 0)
    return {
      ok: false,
      detail: 'delegated decision must list the reviewed artifacts (`artifacts: `path`, ...`)',
    };
  return {
    ok: true,
    decision: { id, date, basis, artifacts, commit, snapshot, raw: value.trim() },
  };
}

function parseDecision(value: string | undefined): DecisionParse {
  if (value === undefined) return { kind: 'invalid', detail: 'Operator decision field is missing' };
  const trimmed = value.trim();
  if (trimmed === '') return { kind: 'invalid', detail: 'Operator decision is empty' };
  if (/^pending\b/i.test(trimmed)) return { kind: 'pending' };
  if (/^delegated\b/i.test(trimmed)) {
    const parsed = parseDelegatedDecision(trimmed);
    return parsed.ok
      ? { kind: 'delegated', decision: parsed.decision }
      : { kind: 'invalid', detail: parsed.detail };
  }
  if (/^(approved|утвержден|утверждён)/i.test(trimmed)) return { kind: 'approved', raw: trimmed };
  return {
    kind: 'invalid',
    detail:
      'Operator decision must be pending | approved | delegated — <DELEGATION-ID> (...); legacy `утверждено оператором` is accepted as manual approval',
  };
}

/** @purpose Whether a review field records a completed independent review (delegated mode requires explicit evidence). */
function reviewCompleteStrict(value: string | undefined): boolean {
  if (value === undefined) return false;
  const trimmed = value.trim();
  if (trimmed === '' || /^pending\b/i.test(trimmed)) return false;
  return /(^|\b)(clean|findings resolved|PASS(?:[_ ]WITH[_ ]FINDINGS)?|CLEAN|блокеров нет|замечания (?:закрыты|исправлены)|вердикт CLEAN)/i.test(
    trimmed
  );
}

/** @purpose Whether a review field is not an outstanding/pending review (manual/legacy tolerant). */
function reviewCompleteManual(value: string | undefined): boolean {
  if (value === undefined) return false;
  const trimmed = value.trim();
  if (trimmed === '' || /^pending\b/i.test(trimmed)) return false;
  if (/^(fail|blocked|reopened)\b/i.test(trimmed)) return false;
  return true;
}

/** @purpose Normalize mutable approval-marker fields so approval-only edits never look like semantic edits. */
function normalizedApprovalContainer(content: string): string {
  const lines = content.split('\n');
  const mutable = /^(Status|Independent review|Operator decision|Recorded)$/i;
  let inApproval = false;
  let approvalLevel = 0;
  const out: string[] = [];
  let fence: MarkdownFence | null = null;
  for (const raw of lines) {
    const wasInFence = fence !== null;
    fence = nextMarkdownFence(raw, fence);
    if (!wasInFence && fence === null) {
      const heading = /^(#{1,6})\s+/.exec(raw.trim());
      if (heading) {
        const isApproval = /^#{2,3}\s+Approval #(1|2)\b/.test(raw.trim());
        if (isApproval) {
          inApproval = true;
          approvalLevel = heading[1]!.length;
        } else if (inApproval && heading[1]!.length <= approvalLevel) {
          inApproval = false;
        }
      }
    }
    if (inApproval && !wasInFence) {
      const field = /^(\s*-\s+\*\*([^*]+?):\*\*)\s*.*$/.exec(raw);
      if (field && mutable.test(field[2]!.trim())) {
        out.push(`${field[1]} [?]`);
        continue;
      }
    }
    out.push(raw);
  }
  return out.join('\n');
}

/** @purpose Strip execution/runtime bookkeeping from a ticket so plan semantics can be compared across execution. */
function normalizedTicketPlan(content: string): string {
  const section = (source: string, name: string, replacement: string): string => {
    const open = `<!--SECTION:${name}-->`;
    const close = `<!--/SECTION:${name}-->`;
    const start = source.indexOf(open);
    const end = source.indexOf(close);
    if (start < 0 || end < start) return source;
    return `${source.slice(0, start + open.length)}\n${replacement}\n${source.slice(end)}`;
  };
  let source = content;
  // Attempt blocks + evidence lines are runner-owned.
  const lines = source.split('\n');
  const kept: string[] = [];
  let inAttempt = false;
  for (const line of lines) {
    if (/<!--SDD_VERIFY_ATTEMPT:[^>]*:BEGIN-->/i.test(line)) {
      inAttempt = true;
      continue;
    }
    if (inAttempt) {
      if (/<!--SDD_VERIFY_ATTEMPT:[^>]*:END-->/i.test(line)) inAttempt = false;
      continue;
    }
    if (/<!--SDD_VERIFY_EVIDENCE:[A-Za-z0-9_-]+-->/i.test(line)) continue;
    kept.push(line);
  }
  source = kept.join('\n');
  // Phase Handoff lines are runtime handoff records: closing a phase appends its outcome
  // (`Итог: …`) to the planned handoff. The reviewed plan (BDD, Target Files, Objective, Rules,
  // Exit, Inputs) stays identity-bearing; only the Handoff value is masked.
  source = source
    .split('\n')
    .map((line) => line.replace(/^(\s*-\s+\*\*Handoff:\*\*)\s*.*$/, '$1 <HANDOFF>'))
    .join('\n');
  source = section(source, 'EXECUTION_LOG', '<EXECUTION_LOG>');
  source = section(source, 'DECISION_LOG', '<DECISION_LOG>');
  // PHASES_OVERVIEW statuses and META status are runtime state.
  source = section(source, 'PHASES_OVERVIEW', '');
  const overview = extractSection(content, 'PHASES_OVERVIEW');
  if (overview.status === 'ok') {
    const normalized = overview.content
      .split('\n')
      .map((line) => (line.trimStart().startsWith('|') ? line.replace(/\[[ x~]\]/g, '[?]') : line))
      .join('\n');
    source = section(source, 'PHASES_OVERVIEW', normalized);
  }
  source = section(source, 'META', '');
  const meta = extractSection(content, 'META');
  if (meta.status === 'ok') {
    // Status and the causal `Reopens` counter are process state (`sdd-log round`/closure rewrite them);
    // the line is dropped so a reopen that adds/changes it normalizes like an absent one.
    const normalizedMeta = meta.content
      .replace(/(\*\*Status:\*\*\s*)\[[^\]]\]\s*[A-Z_]+/g, '$1[?] <STATE>')
      .split('\n')
      .filter((line) => !/^\s*-\s+\*{0,2}Reopens:\*{0,2}/.test(line))
      .join('\n');
    source = section(source, 'META', normalizedMeta);
  }
  // Audit/Review histories are append-only execution/review records.
  const withoutHistory = source
    .split('\n')
    .reduce<{ out: string[]; skip: number }>(
      (acc, raw) => {
        if (acc.skip > 0) {
          const heading = /^(#{1,6})\s+/.exec(raw.trim());
          if (heading && heading[1]!.length <= acc.skip) {
            acc.skip = 0;
          } else return acc;
        }
        const heading = /^(#{1,6})\s+/.exec(raw.trim());
        if (
          heading &&
          heading[1]!.length === 2 &&
          /^(Audit Rounds|Review Rounds)$/i.test(raw.trim().slice(3).trim())
        ) {
          acc.skip = 2;
          return acc;
        }
        acc.out.push(raw);
        return acc;
      },
      { out: [], skip: 0 }
    )
    .out.join('\n');
  return `${withoutHistory.replace(/\s*$/, '')}\n`;
}

function gitText(
  root: string,
  args: readonly string[]
): { ok: true; text: string } | { ok: false } {
  try {
    return {
      ok: true,
      text: execFileSync('git', ['-C', root, ...args], {
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    };
  } catch {
    return { ok: false };
  }
}

/** @purpose Resolve the commit that carries a delegated marker line, or `HEAD` for an uncommitted marker. */
function approvalCommitFor(root: string, artifact: string, line: number | null): string | null {
  if (line === null) return null;
  const blamed = gitText(root, [
    'blame',
    '--line-porcelain',
    '-L',
    `${line},${line}`,
    '--',
    artifact,
  ]);
  if (!blamed.ok) return 'HEAD';
  const sha = blamed.text.split(/\s+/)[0] ?? '';
  if (!/^[0-9a-f]{40}$/.test(sha) || /^0+$/.test(sha)) return 'HEAD';
  return sha;
}

/** @purpose Paired group-receipt blocks appended to an owning spec by `sdd-log … audit-receipt | review-receipt`. */
const GROUP_RECEIPT_BLOCK_RE =
  /^<!--(SDD_AUDIT_RECEIPT|SDD_REVIEW_RECEIPT)-->\n```json\n([\s\S]*?)\n```\n<!--\/\1-->\n?/gm;

/**
 * @purpose Normalize an owning spec for the approval-content comparison without touching its semantics.
 * @invariant Masks only closure bookkeeping: approval fields plus paired valid group-receipt blocks.
 *   Requirements, BDD, decisions, prose, and malformed/unpaired receipts stay identity-bearing.
 * @param content Full digest content (working tree or approved commit).
 * @returns Content that changes only when the specification's meaning changes.
 */
function normalizedSpecForApproval(content: string): string {
  // A malformed, tampered or unpaired receipt stays raw, so the approval is reported stale as well;
  // `sdd-check` still owns receipt validation and verdict grading.
  const normalized = normalizedApprovalContainer(content);
  const stripped = normalized.replace(
    GROUP_RECEIPT_BLOCK_RE,
    (block: string, marker: string, body: string) => {
      const kind = marker === 'SDD_AUDIT_RECEIPT' ? 'audit' : 'review';
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch {
        return block;
      }
      return isGroupReceipt(parsed, kind) ? '' : block;
    }
  );
  // `upsertGroupReceipt` strips/re-adds end-of-file whitespace around the appended block, so trailing
  // whitespace is canonical; any non-trailing change (including a malformed block) stays visible.
  return `${stripped.replace(/\s*$/, '')}\n`;
}

/**
 * @purpose Normalize a task index for the approval-content comparison without touching its semantics.
 * @invariant Masks only writer-owned closure bookkeeping: approval fields, tracker `Status`/`Reopens`
 *   cells, and resolved rollup `Tasks`/`Done` counts. Task-IDs, titles, modules, dependencies,
 *   test-plan/BDD tables and Decision Log text stay identity-bearing.
 * @param content Full digest content (working tree or approved commit).
 * @returns Content that changes only when the index's meaning changes.
 */
function normalizedIndexForApproval(content: string): string {
  // `Reopens` reasons remain in FIXED place: only the tracker count cell is masked, prose stays raw.
  return maskTrackerBookkeeping(normalizedApprovalContainer(content), () => [], { reopens: true });
}

/**
 * @purpose Normalize one reviewed artifact for the "edited after the reviewed commit" comparison.
 * @invariant Specs and task indexes normalize only approval fields plus closure bookkeeping; tickets
 *   normalize runtime/closure fields via `normalizedTicketPlan`; every other artifact stays byte-identical.
 */
function normalizedArtifact(path: string, content: string): string {
  if (/\.spec\.md$/.test(path)) return normalizedSpecForApproval(content);
  if (/(?:^|\/)(?:[^/]+\.)?3-tasks\.md$/.test(path)) return normalizedIndexForApproval(content);
  if (/(?:^|\/)[^/]+\.task\.[^/]+\.md$/.test(path)) return normalizedTicketPlan(content);
  return content;
}

// Share canonical rows only inside the supplied delegation snapshot. Always reopen the file,
// prove its path and compare exact bytes before reuse, including same-size and preserved-time edits.
const reviewedRows = new WeakMap<DelegationState, Map<string, { source: Buffer; row: string }>>();
/**
 * @purpose Reproduce the installed sdd-review-r1 binding over the grant, reviewed fields and exact artifact set.
 * @param context Live checkout and approved file.
 * @param section Approval with its ordered, original fields.
 * @param paths Reviewed paths after the normal scope and membership gates.
 * @returns Lower-case SHA-256. A placeholder alone can never authorize execution.
 */
function reviewSnapshot(
  context: ApprovalContext,
  section: ApprovalSection,
  paths: readonly string[]
): string {
  const folder = realpathSync(context.root);
  const rows =
    reviewedRows.get(context.delegation) ?? new Map<string, { source: Buffer; row: string }>();
  reviewedRows.set(context.delegation, rows);
  const fields = section.fields.map(({ name, value }) => [
    name,
    /^Operator decision$/i.test(name)
      ? value.replace(/snapshot: (?:staged|[a-f0-9]{64})(?=;|\))/, 'snapshot: staged')
      : value,
  ]);
  const hash = createHash('sha256').update(
    JSON.stringify(['sdd-review-r1', context.artifact, section.kind, fields])
  );
  for (const path of [...new Set([...paths, DELEGATION_FILE])].sort()) {
    const absolute = resolve(folder, path);
    if (
      !/^[a-zA-Z0-9_./-]+$/.test(path) ||
      path.split('/').some((segment) => segment.toLowerCase() === '.git') ||
      repoRelative(folder, path) !== path ||
      !lstatSync(absolute).isFile() ||
      realpathSync(absolute) !== absolute
    )
      throw new Error('unsafe snapshot path');
    const bytes = readFileSync(absolute);
    const current = rows.get(path);
    if (current?.source.equals(bytes)) {
      hash.update(current.row);
      continue;
    }
    const text = bytes.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(bytes))
      throw new Error('reviewed artifact is not valid UTF-8: ' + path);
    const row = JSON.stringify([path, normalizedArtifact(path, text)]);
    rows.set(path, { source: bytes, row });
    hash.update(row);
  }
  return hash.digest('hex');
}

function showAtCommit(root: string, commit: string, path: string): string | null {
  const shown = gitText(root, ['show', `${commit}:${path}`]);
  return shown.ok ? shown.text : null;
}

type ApprovalContext = {
  readonly root: string;
  readonly artifact: string;
  readonly content: string;
  readonly now: Date;
  readonly delegation: DelegationState;
  readonly onSnapshot?: (paths: readonly string[]) => void;
  readonly ticketCorpus?: () => readonly { file: string; content: string }[];
};

/**
 * @purpose Prove a linked checkout using Git's reciprocal worktree registration.
 * @param root Canonical execution checkout.
 * @param primary Canonical operator-declared primary checkout.
 * @returns True only for a live bidirectional registration under the primary Git directory.
 * @invariant The primary backlink must name this exact Git file. Copied pointers, matching
 *   remotes and inherited Git variables cannot establish registration.
 */
function registeredLinkedCheckout(root: string, primary: string): boolean {
  const common = resolve(primary, '.git');
  const pointer = resolve(root, '.git');
  if (!lstatSync(common).isDirectory() || !lstatSync(pointer).isFile()) return false;
  const gitdir = /^gitdir: ([^\0\r\n]+)\r?\n?$/.exec(readFileSync(pointer, 'utf8'))?.[1];
  if (!gitdir) return false;
  const admin = resolve(root, gitdir);
  if (
    !lstatSync(resolve(common, 'worktrees')).isDirectory() ||
    !lstatSync(resolve(admin, 'HEAD')).isFile()
  )
    return false;
  if (
    dirname(admin) !== resolve(common, 'worktrees') ||
    !lstatSync(admin).isDirectory() ||
    realpathSync(admin) !== admin
  )
    return false;
  const backlink = resolve(admin, 'gitdir');
  const shared = resolve(admin, 'commondir');
  if (!lstatSync(backlink).isFile() || !lstatSync(shared).isFile()) return false;
  const registered = readFileSync(backlink, 'utf8').replace(/\r?\n$/, '');
  const commonPath = readFileSync(shared, 'utf8').replace(/\r?\n$/, '');
  return (
    !!registered &&
    !!commonPath &&
    realpathSync(resolve(admin, registered)) === pointer &&
    realpathSync(resolve(admin, commonPath)) === common
  );
}

/**
 * @purpose Require an identical live grant in the primary project and the linked checkout.
 * @param root Executing checkout.
 * @param record Existing parsed grant.
 * @param now Clock used to evaluate both grants.
 * @returns A refusal or null if the delegation's project binding holds.
 */
function projectBindingIssue(root: string, record: DelegationRecord, now: Date): string | null {
  const mismatch = `delegation ${record.id} Project ${JSON.stringify(record.project)} does not match this repository root ${JSON.stringify(root)}`;
  try {
    const current = realpathSync(root);
    const project = realpathSync(resolve(root, record.project));
    if (current === project) {
      // Rewriting Project to the linked checkout itself cannot bypass the primary record.
      const dotGit = resolve(current, '.git');
      if (
        existsSync(dotGit) &&
        lstatSync(dotGit).isFile() &&
        /(?:^|[/\\])worktrees[/\\][^/\\\r\n]+\r?\n?$/.test(readFileSync(dotGit, 'utf8'))
      )
        return mismatch;
      return null;
    }
    if (!isAbsolute(record.project) || !registeredLinkedCheckout(current, project)) return mismatch;
    const localPath = resolve(current, DELEGATION_FILE);
    const mainPath = resolve(project, DELEGATION_FILE);
    const changed = `delegation ${record.id} is missing, revoked or changed in the primary checkout; the linked worktree cannot authorize it`;
    if (
      realpathSync(localPath) !== localPath ||
      realpathSync(mainPath) !== mainPath ||
      !lstatSync(localPath).isFile() ||
      !lstatSync(mainPath).isFile()
    )
      return changed;
    const local = readFileSync(localPath);
    if (!local.equals(readFileSync(mainPath))) return changed;
    const authority = parseDelegationBlocks(local.toString('utf8'), now);
    const matching = authority.records.filter((row) => row.id === record.id);
    const active = matching[0];
    if (
      authority.issues.length ||
      matching.length !== 1 ||
      active?.state !== 'active' ||
      JSON.stringify(active) !== JSON.stringify(record)
    )
      return changed;
    return null;
  } catch {
    return mismatch;
  }
}

function delegateErrors(
  context: ApprovalContext,
  result: DelegatedDecision,
  kind: 1 | 2,
  section: ApprovalSection,
  statusApproved: boolean,
  reviewStrict: boolean
): { errors: string[]; effective: boolean } {
  const errors: string[] = [];
  const { root, artifact, delegation } = context;
  const record = delegation.records.find((candidate) => candidate.id === result.id);
  if (!delegation.present || record === undefined) {
    errors.push(
      `delegated approval references unknown delegation ${JSON.stringify(result.id)}: no matching record in ${DELEGATION_FILE}`
    );
    return { errors, effective: false };
  }
  if (record.state !== 'active')
    errors.push(
      `delegated approval references inactive delegation ${record.id}: ${record.stateDetail}`
    );
  const bindingIssue = projectBindingIssue(root, record, context.now);
  if (bindingIssue) return { errors: [...errors, bindingIssue], effective: false };
  const self = artifact;
  const scopeDir = artifact.includes('/') ? artifact.slice(0, artifact.lastIndexOf('/')) : '';
  // Module specs may be named briefly in a Reviewed set (`facts`); resolve the exact path from the
  // scope directory so prose references still bind to real reviewed artifacts.
  const resolveReviewed = (raw: string): string => {
    const token = raw.trim();
    const rel = repoRelative(root, token);
    if (rel !== null && existsSync(resolve(root, rel))) return rel;
    if (!token.includes('/') && !token.includes('.') && artifact.endsWith('.spec.md') && scopeDir) {
      const candidate = `${scopeDir}/${token}/${token}.spec.md`;
      if (existsSync(resolve(root, candidate))) return candidate;
    }
    return rel ?? token;
  };
  const artifactsRaw = [...result.artifacts];
  const allReviewed = artifactsRaw.map(resolveReviewed);
  const reviewedSetRaw = backticked(fieldOf(section, /^Reviewed set$/i)?.value ?? '');
  const reviewedSet = reviewedSetRaw.map(resolveReviewed);
  const reviewedTicketsRaw =
    fieldOf(section, /^Reviewed tickets$/i)
      ?.value.split('\n')
      .flatMap((line) => backticked(line))
      .map((item) => item.trim())
      .filter(Boolean) ?? [];
  const reviewedTickets = reviewedTicketsRaw.map(resolveReviewed);
  if (!allReviewed.some((path) => path === self))
    errors.push(`delegated approval artifacts must include the approved artifact ${self}`);
  // Existence + scope for every declared reviewed artifact.
  for (const rel of [...allReviewed, ...reviewedSet, ...reviewedTickets]) {
    if (rel.startsWith('/') || rel === '..' || rel.startsWith('../')) {
      errors.push(`delegated approval names an unsafe artifact path ${JSON.stringify(rel)}`);
      continue;
    }
    if (!scopeCovers(record, rel))
      errors.push(`delegated approval artifact ${rel} is outside delegation ${record.id} scope`);
    if (!existsSync(resolve(root, rel)))
      errors.push(`delegated approval artifact ${rel} does not exist`);
  }
  if (kind === 1) {
    if (reviewedSet.length === 0)
      errors.push('Approval #1 delegated marker has no `Reviewed set` paths');
    if (!reviewedSet.some((path) => path === self))
      errors.push(`Approval #1 Reviewed set must include ${self}`);
    const uncovered = reviewedSet.filter((rel) => !allReviewed.includes(rel));
    if (uncovered.length > 0)
      errors.push(
        `delegated approval artifacts must cover the Reviewed set; missing: ${uncovered.join(', ')}`
      );
  } else {
    if (reviewedTickets.length === 0)
      errors.push('Approval #2 delegated marker has no `Reviewed tickets` paths');
    // Membership: the index's complete ticket set (tickets under the index's scope directory;
    // the project index `specs/3-tasks.md` owns every ticket) must be exactly the reviewed tickets.
    const ticketPrefix = artifact.includes('/')
      ? `${artifact.slice(0, artifact.lastIndexOf('/'))}/`
      : '';
    const tickets = (context.ticketCorpus?.() ?? [])
      .map((entry) => repoRelative(root, entry.file))
      .filter((rel): rel is string => rel !== null)
      .filter((rel) => /(?:^|\/)[^/]+\.task\.[^/]+\.md$/.test(rel))
      .filter((rel) => rel.startsWith(ticketPrefix))
      .sort();
    const listed = [...new Set(reviewedTickets)].sort();
    const missing = tickets.filter((ticket) => !listed.includes(ticket));
    const extra = listed.filter((ticket) => !tickets.includes(ticket));
    if (missing.length > 0 || extra.length > 0)
      errors.push(
        `Approval #2 Reviewed tickets do not match the index ticket set${missing.length ? `; missing: ${missing.join(', ')}` : ''}${extra.length ? `; extra: ${extra.join(', ')}` : ''}`
      );
  }
  const claiming = statusApproved || reviewStrict;
  if (!claiming) return { errors, effective: false };
  if (!reviewStrict)
    errors.push(
      'delegated approval requires a current independent review (`Independent review: clean|findings resolved|PASS…`)'
    );
  if (!statusApproved)
    errors.push(
      'delegated approval requires `Status: approved` (pending review is not an approval)'
    );
  if (statusApproved && reviewStrict && result.snapshot !== null) {
    if (errors.length === 0)
      context.onSnapshot?.([
        ...new Set([...allReviewed, ...reviewedSet, ...reviewedTickets, DELEGATION_FILE]),
      ]);
    if (result.snapshot === 'staged') {
      errors.push(
        'unbound delegated snapshot: return to the operator for independent review and binding'
      );
    } else if (errors.length === 0) {
      try {
        const actual = reviewSnapshot(context, section, [
          ...allReviewed,
          ...reviewedSet,
          ...reviewedTickets,
        ]);
        if (actual !== result.snapshot)
          errors.push(
            'delegated approval is stale: reviewed snapshot changed; re-review the affected set'
          );
      } catch {
        errors.push('delegated approval has an unreadable or unsafe reviewed snapshot');
      }
    }
  } else if (statusApproved && reviewStrict) {
    // Bind the reviewed artifacts to the commit whose content was reviewed. The approval-only field
    // edits are normalized away; any semantic edit after that commit invalidates the delegated decision.
    const commit =
      result.commit ??
      approvalCommitFor(root, artifact, fieldOf(section, /^Operator decision$/i)?.line ?? null);
    if (commit === null) {
      errors.push(
        'delegated approval has no approval commit; pass `commit: <sha>` or commit the marker line'
      );
    } else {
      const resolved = gitText(root, ['rev-parse', '--verify', `${commit}^{commit}`]);
      if (!resolved.ok) {
        errors.push(
          `delegated approval commit ${JSON.stringify(commit)} is not a reachable git commit`
        );
      } else {
        const sha = resolved.text.trim();
        const artifacts = [...new Set([...allReviewed, ...reviewedSet, ...reviewedTickets])];
        for (const rel of artifacts) {
          const approved = showAtCommit(root, sha, rel);
          if (approved === null) {
            errors.push(
              `delegated approval is not bound to ${sha}: ${rel} is absent from that commit (commit the reviewed content first, or pass commit: <sha>)`
            );
            continue;
          }
          const currentAbsent = !existsSync(resolve(root, rel));
          if (currentAbsent) {
            errors.push(`delegated approval artifact ${rel} no longer exists`);
            continue;
          }
          const current = readFileSync(resolve(root, rel), 'utf8');
          if (normalizedArtifact(rel, current) !== normalizedArtifact(rel, approved)) {
            errors.push(
              `delegated approval is stale: ${rel} was semantically edited after the reviewed commit ${sha.slice(0, 12)}; re-review and re-record the delegated marker`
            );
          }
        }
      }
    }
  }
  const effective = errors.length === 0 && statusApproved && reviewStrict;
  return { errors, effective };
}

function evaluateApprovalSection(
  context: ApprovalContext,
  section: ApprovalSection,
  artifactKind: 'spec' | 'index' | 'other'
): ApprovalOutcome {
  const errors: string[] = [];
  const expectedKind = artifactKind === 'spec' ? 1 : artifactKind === 'index' ? 2 : null;
  if (expectedKind !== null && expectedKind !== section.kind)
    errors.push(
      `Approval #${section.kind} is recorded in ${context.artifact}, which is not a ${section.kind === 1 ? 'specification' : 'task index'}; record Approval #1 in specs and Approval #2 in the owning task index`
    );
  const status = fieldOf(section, /^Status$/i);
  const review = fieldOf(section, /^Independent review$/i);
  const decisionField = fieldOf(section, /^Operator decision$/i);
  const recorded = fieldOf(section, /^Recorded$/i);
  for (const [label, entry] of [
    ['Status', status],
    ['Independent review', review],
    ['Operator decision', decisionField],
    ['Recorded', recorded],
  ] as const) {
    if (entry === undefined || entry.value.trim() === '')
      errors.push(`approval marker is missing \`${label}\``);
  }
  const statusApproved = status !== undefined && /^approved\b/i.test(status.value.trim());
  const decision = parseDecision(decisionField?.value);
  let state: ApprovalOutcome['state'] = 'pending';
  let delegationId: string | null = null;
  if (decision.kind === 'invalid') {
    errors.push(decision.detail);
    state = 'invalid';
  } else if (decision.kind === 'pending') {
    if (statusApproved) {
      errors.push(
        'Status is approved but Operator decision is pending — an approval needs an explicit operator or valid delegated decision'
      );
      state = 'invalid';
    } else if (!reviewCompleteManual(review?.value)) {
      state = 'pending';
    } else {
      state = 'pending';
    }
  } else if (decision.kind === 'approved') {
    const manualReview = reviewCompleteManual(review?.value);
    if (statusApproved && manualReview) {
      state = 'manual-approved';
    } else if (statusApproved && !manualReview) {
      errors.push(
        'Status is approved with `Operator decision: approved` but the independent review is pending/unfinished; a fake approval is not accepted'
      );
      state = 'invalid';
    } else if (!statusApproved && !manualReview) {
      // Documented feature/fix intermediate state: operator decision exists, review pending,
      // Status pending. Readers treat it as not approved.
      state = 'pending';
    } else {
      errors.push(
        'Operator decision is approved and the independent review is recorded, but Status is not approved — finish the marker or reset it to pending'
      );
      state = 'invalid';
    }
  } else {
    delegationId = decision.decision.id;
    const reviewStrict = reviewCompleteStrict(review?.value);
    const delegated = delegateErrors(
      context,
      decision.decision,
      section.kind,
      section,
      statusApproved,
      reviewStrict
    );
    errors.push(...delegated.errors);
    if (delegated.effective) state = 'delegated-approved';
    else if (statusApproved || reviewStrict) state = 'invalid';
    else state = 'pending';
  }
  if (state === 'invalid' && errors.length === 0) errors.push('approval marker is not effective');
  return {
    kind: section.kind,
    line: section.line,
    state,
    reasons: errors,
    delegationId,
  };
}

function artifactKindOf(artifact: string): 'spec' | 'index' | 'other' {
  if (artifact.endsWith('.spec.md')) return 'spec';
  if (/(?:^|\/)(?:[^/]+\.)?3-tasks\.md$/.test(artifact)) return 'index';
  return 'other';
}

function ticketCorpusFor(root: string): readonly { file: string; content: string }[] {
  // Lazy import keeps the pure delegation module usable by sdd-state without a corpus walk.
  const refs: { file: string; content: string }[] = [];
  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true }) as unknown as {
        name: string;
        isDirectory(): boolean;
        isSymbolicLink(): boolean;
      }[];
    } catch {
      return;
    }
    for (const entry of entries) {
      if (
        entry.name.startsWith('.') ||
        ['node_modules', 'dist', 'coverage', 'build', 'out'].includes(entry.name)
      )
        continue;
      const full = resolve(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.md') && /(?:^|\/)[^/]+\.task\.[^/]+\.md$/.test(slash(full))) {
        try {
          refs.push({ file: full, content: readFileSync(full, 'utf8') });
        } catch {
          /* unreadable tickets cannot be authorized */
        }
      }
    }
  };
  walk(resolve(root, 'specs'));
  return refs;
}

/**
 * @purpose Validate approval markers present in one spec or task index.
 * @param root Canonical project root.
 * @param artifact Repo-relative artifact path.
 * @param content Artifact markdown.
 * @param [options] Clock / preloaded delegation.
 * @returns Findings: errors for invalid/fake/stale/out-of-scope delegated claims; pending markers are clean.
 */
export function validateApprovalMarkers(
  root: string,
  artifact: string,
  content: string,
  options: { readonly now?: Date; readonly delegation?: DelegationState } = {}
): Finding[] {
  return evaluateMarkers(root, artifact, content, options).findings;
}

/**
 * @purpose Evaluate each marker exactly once for findings and the terminal dispatch gate.
 * @param root Executing checkout.
 * @param artifact Relative artifact name.
 * @param content Current markdown.
 * @param options Clock and preloaded grant.
 * @param [latestKind] Latest section kind needed for dispatch.
 * @returns Every finding and the last outcome of that kind.
 */
function evaluateMarkers(
  root: string,
  artifact: string,
  content: string,
  options: { readonly now?: Date; readonly delegation?: DelegationState },
  latestKind?: 1 | 2
): { findings: Finding[]; latest: ApprovalOutcome | null } {
  const sections = approvalSections(content);
  let latest: ApprovalOutcome | null = null;
  if (sections.length === 0) return { findings: [], latest };
  const now = options.now ?? new Date();
  const delegation = options.delegation ?? loadDelegation(root, { now });
  const kind = artifactKindOf(artifact);
  let corpus: readonly { file: string; content: string }[] | undefined;
  const context: ApprovalContext = {
    root,
    artifact,
    content,
    now,
    delegation,
    ticketCorpus: () => (corpus ??= ticketCorpusFor(root)),
  };
  const findings: Finding[] = [];
  for (const section of sections) {
    const outcome = evaluateApprovalSection(context, section, kind);
    if (section.kind === latestKind) latest = outcome;
    for (const reason of outcome.reasons) {
      findings.push({
        severity: 'error',
        code:
          outcome.delegationId !== null
            ? 'SDD_APPROVAL_DELEGATED_INVALID'
            : 'SDD_APPROVAL_MARKER_INVALID',
        file: artifact,
        line: section.line,
        message: `Approval #${section.kind} at line ${section.line}: ${reason}`,
      });
    }
  }
  return { findings, latest };
}

/**
 * @purpose Validate the `specs/DELEGATION.md` record shape itself.
 * @param root Canonical project root.
 * @param content Delegation file markdown.
 * @param [options] Clock for expiry checks.
 * @returns Findings for malformed records; a valid active/inactive record has none.
 */
export function validateDelegationRecord(
  root: string,
  content: string,
  options: { readonly now?: Date } = {}
): Finding[] {
  const state = loadDelegation(root, { now: options.now, content });
  return state.issues.map((issue) => ({
    severity: 'error' as const,
    code: 'SDD_DELEGATION_RECORD_INVALID',
    file: DELEGATION_FILE,
    message: issue,
  }));
}

/** @purpose Tracker indexes that may hold Approval #2 for a ticket: its scope/module indexes, narrowest first. */
function owningIndexes(root: string, ticketPath: string): string[] {
  const ticketRel = repoRelative(root, ticketPath);
  if (ticketRel === null) return [];
  const spec = resolve(root, ticketRel.replace(/\.task\.[^/]+\.md$/, '.spec.md'));
  const indexes: string[] = [];
  let dir = dirname(spec);
  const specsRoot = resolve(root, 'specs');
  while (dir === specsRoot || dir.startsWith(`${specsRoot}${sep}`)) {
    let entries: string[] = [];
    try {
      entries = readdirSync(dir) as unknown as string[];
    } catch {
      entries = [];
    }
    for (const name of entries.filter((entry) => /\.3-tasks\.md$/.test(entry)).sort()) {
      const rel = repoRelative(root, resolve(dir, name));
      if (rel !== null) indexes.push(rel);
    }
    if (dir === specsRoot) break;
    dir = dirname(dir);
  }
  return indexes;
}

/**
 * @purpose Whether a ticket may be executed under the project's approval markers.
 * @invariant Unmarked artifacts stay allowed. When an owning spec/index carries a marker, its latest
 *   Approval must be current manual or valid delegated; pending, fake, stale or out-of-scope claims refuse.
 * @param root Canonical project root.
 * @param ticketPath Ticket path (absolute or repo-relative).
 * @param [options] Clock.
 * @returns Actionable refusal, or null when execution is allowed.
 */
export function approvalExecutionIssue(
  root: string,
  ticketPath: string,
  options: { readonly now?: Date } = {}
): string | null {
  const now = options.now ?? new Date();
  const ticketRel = repoRelative(root, ticketPath);
  if (ticketRel === null) return null;
  const specRel = ticketRel.replace(/\.task\.[^/]+\.md$/, '.spec.md');
  const artifacts: { rel: string; kind: 1 | 2 }[] = [];
  if (specRel.endsWith('.spec.md') && existsSync(resolve(root, specRel))) {
    artifacts.push({ rel: specRel, kind: 1 });
  }
  for (const index of owningIndexes(root, ticketPath)) artifacts.push({ rel: index, kind: 2 });
  const delegation = loadDelegation(root, { now });
  for (const entry of artifacts) {
    let content: string;
    try {
      content = readFileSync(resolve(root, entry.rel), 'utf8');
    } catch {
      continue;
    }
    const { findings, latest } = evaluateMarkers(
      root,
      entry.rel,
      content,
      { now, delegation },
      entry.kind
    );
    if (findings.length > 0)
      return `approval is not valid for ${entry.rel}: ${findings.map((finding) => finding.message).join('; ')}`;
    if (latest === null) continue;
    if (latest.state !== 'manual-approved' && latest.state !== 'delegated-approved') {
      const reasons = latest.reasons.length > 0 ? ` (${latest.reasons.join('; ')})` : '';
      return `Approval #${entry.kind} in ${entry.rel} is not effective${reasons}; complete the independent review and operator/delegated approval, or return to the operator`;
    }
  }
  return null;
}

/** @purpose Resolve an artifact path relative to root for output. */
function displayPath(root: string, file: string): string {
  return repoRelative(root, file) ?? file;
}

/**
 * @purpose Report approval markers and their effective state for the governance artifacts of a ticket.
 * @param root Canonical project root.
 * @param ticketPath Ticket path.
 * @param [options] Clock.
 * @returns Findings for invalid markers in the owning spec/index (pending markers are not findings).
 */
export function approvalGovernanceFindings(
  root: string,
  ticketPath: string,
  options: { readonly now?: Date } = {}
): Finding[] {
  const now = options.now ?? new Date();
  const ticketRel = repoRelative(root, ticketPath);
  if (ticketRel === null) return [];
  const specRel = ticketRel.replace(/\.task\.[^/]+\.md$/, '.spec.md');
  const artifacts: { rel: string; kind: 1 | 2 }[] = [];
  if (specRel.endsWith('.spec.md') && existsSync(resolve(root, specRel)))
    artifacts.push({ rel: specRel, kind: 1 });
  for (const index of owningIndexes(root, ticketPath)) artifacts.push({ rel: index, kind: 2 });
  const delegation = loadDelegation(root, { now });
  const findings: Finding[] = [];
  for (const entry of artifacts) {
    let content: string;
    try {
      content = readFileSync(resolve(root, entry.rel), 'utf8');
    } catch {
      continue;
    }
    findings.push(...validateApprovalMarkers(root, entry.rel, content, { now, delegation }));
  }
  return findings;
}

/**
 * @purpose Compact `sdd-state` block: delegation records and approval-marker state for governance artifacts.
 * @param root Canonical project root.
 * @param [options] Clock.
 * @returns Human-readable lines, or null when neither delegation nor approval markers exist.
 */
export function formatDelegationState(
  root: string,
  options: { readonly now?: Date } = {}
): string | null {
  const now = options.now ?? new Date();
  const delegation = loadDelegation(root, { now });
  const lines: string[] = [];
  if (delegation.present) {
    if (delegation.records.length === 0)
      lines.push(`DELEGATION ${DELEGATION_FILE}: no valid record`);
    for (const record of delegation.records) {
      lines.push(
        `DELEGATION ${record.id}: state=${record.state}${record.state === 'active' ? '' : ` (${record.stateDetail})`}; project=${record.project}; scope=${record.scopeTokens.join(', ') || '<none>'}`
      );
    }
    for (const issue of delegation.issues) lines.push(`DELEGATION ISSUE: ${issue}`);
  }
  // Governance artifacts: specs with Approval #1 and task indexes with Approval #2.
  const artifacts: string[] = [];
  const walk = (dir: string): void => {
    let entries: { name: string; isDirectory(): boolean; isSymbolicLink(): boolean }[] = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true }) as unknown as typeof entries;
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const full = resolve(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.md')) artifacts.push(full);
    }
  };
  walk(resolve(root, 'specs'));
  for (const file of artifacts.sort()) {
    let content: string;
    try {
      content = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    if (!content.includes('Approval #')) continue;
    const rel = displayPath(root, file);
    for (const section of approvalSections(content)) {
      const outcome = evaluateApprovalSection(
        {
          root,
          artifact: rel,
          content,
          now,
          delegation,
          ticketCorpus: () => ticketCorpusFor(root),
        },
        section,
        artifactKindOf(rel)
      );
      const detail = outcome.reasons.length > 0 ? ` — ${outcome.reasons.join('; ')}` : '';
      lines.push(
        `APPROVAL ${rel} #${outcome.kind}: state=${outcome.state}${outcome.delegationId ? ` delegation=${outcome.delegationId}` : ''}${detail}`
      );
    }
  }
  return lines.length > 0 ? lines.join('\n') : null;
}

/**
 * @purpose Bind only an independently reviewed, explicitly delegated staged placeholder. Never set decision or status.
 * @param root Canonical checkout
 * @param names Selected staged approval documents
 * @returns Unified patch on stdout, applied by the caller
 */
export function stagedReviewPatch(root: string, names: string[]): string {
  const fail = (why: string): never => {
    throw new Error(why);
  };
  if (!names.length || names.length !== new Set(names).size)
    fail('Select distinct staged approval documents');
  const now = new Date(),
    delegation = loadDelegation(root, { now });
  if (delegation.issues.length) fail('Invalid delegation record');
  const staged = stagedReader(root);
  return names
    .map((path) => {
      const kind = artifactKindOf(path);
      if (kind === 'other' || !path.startsWith('specs/')) fail('Expected spec or task index');
      const content = staged(path);
      const previous = showAtCommit(root, 'HEAD', path) ?? '';
      if (content === previous) fail('Expected a newly staged marker');
      const sections = approvalSections(content);
      const section = sections.at(-1);
      if (!section) return fail('Missing approval');
      const field = fieldOf(section, /^Operator decision$/i);
      if (!field || !field.value.includes('snapshot: staged') || field.value.includes('\n'))
        return fail('Expected new snapshot: staged');
      const ctx = {
        root,
        artifact: path,
        content,
        now,
        delegation,
        ticketCorpus: () => ticketCorpusFor(root),
      };
      let paths: readonly string[] = [];
      const outcome = evaluateApprovalSection(
        {
          ...ctx,
          onSnapshot: (items) => {
            paths = items;
          },
        },
        section,
        kind
      );
      if (
        !paths.length ||
        outcome.reasons.length !== 1 ||
        !outcome.reasons[0]?.startsWith('unbound delegated snapshot')
      )
        fail(
          'Requires active delegation, complete independent review and explicit approved decision with full reviewed set'
        );
      for (const item of paths) staged(item);
      const hash = reviewSnapshot(ctx, section, paths);
      const lines = content.split('\n'),
        idx = field.line - 1;
      const before = lines[idx]!;
      if (!lines[idx + 1] || !idx || previous.split('\n').includes(before))
        fail('Expected a new decision with context lines');
      lines[idx] = before.replace('snapshot: staged', 'snapshot: ' + hash);
      const check = evaluateMarkers(
        root,
        path,
        lines.join('\n'),
        { now, delegation },
        section.kind
      );
      if (check.findings.length || check.latest?.state !== 'delegated-approved')
        fail('Result does not pass approval validation');
      return [
        'diff --git a/' + path + ' b/' + path,
        '--- a/' + path,
        '+++ b/' + path,
        '@@ -' + idx + ',3 +' + idx + ',3 @@',
        ' ' + lines[idx - 1],
        '-' + before,
        '+' + lines[idx],
        ' ' + lines[idx + 1],
        '',
      ].join('\n');
    })
    .join('');
}

/**
 * @purpose Explain all current project approval blockers, separately from execution admission.
 * @param root Canonical checkout
 * @returns Public paths for local guidance and bounded numeric telemetry
 */
export function approvalReport(root: string) {
  const now = new Date(),
    delegation = loadDelegation(root, { now });
  const list = gitText(root, [
    'ls-files',
    '--cached',
    '--others',
    '--exclude-standard',
    '-z',
    '--',
    'specs',
  ]);
  const delta = gitText(root, ['diff', '--no-renames', '--name-only', '-z', 'HEAD', '--']);
  if (!list.ok || !delta.ok) throw new Error('Git inventory unavailable');
  const changed = new Set(delta.text.split('\0'));
  const compared = new Map<string, boolean>();
  const semantic = (path: string) => {
    if (!changed.has(path)) return false;
    if (!compared.has(path)) {
      const head = showAtCommit(root, 'HEAD', path);
      const current = reviewedRows.get(delegation)?.get(path);
      compared.set(
        path,
        head === null ||
          !current ||
          current.row !== JSON.stringify([path, normalizedArtifact(path, head)])
      );
    }
    return compared.get(path);
  };
  const issues = [];
  let corpus: readonly { file: string; content: string }[] | undefined;
  for (const path of new Set(list.text.split('\0'))) {
    const kind = artifactKindOf(path);
    if (kind === 'other' || !/^specs\/[a-zA-Z0-9_./-]+$/.test(path)) continue;
    const full = resolve(root, path);
    if (!existsSync(full) || realpathSync(full) !== full || !lstatSync(full).isFile()) continue;
    const content = readFileSync(full, 'utf8');
    const sections = approvalSections(content);
    for (const section of sections) {
      let paths: readonly string[] = [];
      const outcome = evaluateApprovalSection(
        {
          root,
          artifact: path,
          content,
          now,
          delegation,
          ticketCorpus: () => (corpus ??= ticketCorpusFor(root)),
          onSnapshot: (p) => {
            paths = p;
          },
        },
        section,
        kind
      );
      if (outcome.state === 'pending' && section !== sections.at(-1)) continue;
      if (outcome.state !== 'pending' && outcome.state !== 'invalid') continue;
      const stale = outcome.reasons.some((r) => r.includes('reviewed snapshot changed'));
      const unbound = outcome.reasons.some((r) => r.startsWith('unbound delegated snapshot'));
      issues.push({
        path,
        line: section.line,
        kind: section.kind,
        state: stale ? 'stale' : unbound ? 'unbound' : outcome.state,
        reviewed: paths.length,
        inputs: stale ? paths.filter(semantic) : [],
      });
    }
  }
  const inputs = [...new Set(issues.flatMap((i) => i.inputs))].sort();
  const counts = {
    stale: issues.filter((i) => i.state === 'stale').length,
    pending: issues.filter((i) => i.state === 'pending').length,
    unbound: issues.filter((i) => i.state === 'unbound').length,
    invalid: issues.filter((i) => i.state === 'invalid').length,
    changedInputs: inputs.length,
  };
  const guidance = [
    ...issues.map(
      (i) =>
        i.path +
        ':' +
        i.line +
        ' #' +
        i.kind +
        ' ' +
        i.state +
        (i.state === 'stale'
          ? ' (' + i.inputs.length + '/' + i.reviewed + ' reviewed inputs changed vs HEAD)'
          : '')
    ),
    ...(inputs.length ? ['Changed reviewed inputs vs HEAD: ' + inputs.join(', ')] : []),
    ...(counts.stale || counts.pending
      ? [
          'Review these changed inputs together. Record a current independent review and operator or authorized delegated decision for each affected set. Use scoped sets for new decisions. For new delegated snapshot: staged markers see sdd-state --help. Existing decisions cannot be auto-renewed.',
        ]
      : []),
    ...(counts.unbound
      ? [
          'For approved staged placeholders: npx --no-install gennady sdd-state --review-patch <spec-or-index...> | git apply --index',
        ]
      : []),
    ...(counts.invalid ? ['Correct invalid markers using the findings in sdd-state.'] : []),
  ].join('\n');
  return { counts, issues, guidance };
}
