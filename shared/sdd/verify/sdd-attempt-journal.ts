// @file: Crash-safe SDD-owned Verify attempt journal over the universal VerifyRunReport.
// @consumers: thin sdd-verify facade
// @spec: CLI-SDD-VERIFY

import { parse as parseYaml } from 'yaml';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  proveRepoFile,
  readProvenRepoFile,
  revalidateRepoFile,
  type RepoFileIdentity,
} from '../../common/repo-file-identity.ts';
import type {
  VerifyPlan,
  VerifyRunReport,
  VerifyStepResult,
} from '../../verify/model/verify-report.type.ts';
import { recoverBeforeAttempt } from '../../verify/execution/workspace-guard.ts';
import { createVerifyCommandIdentity } from '../../verify/reporting/command-identity.ts';
import { extractSection } from '../section.ts';
import { parsePhaseDetail, parsePhasesOverview } from '../ticket.ts';
import { decisionReferenceIssue, parseDeviationRecords } from '../deviation.ts';
import { GROUP_RECEIPT_MARKER, isGroupReceipt } from '../group-receipt.ts';
import { maskTrackerBookkeeping, parseTrackerRows, type TrackerRow } from '../tracker.ts';
import { parseHandoffPayload } from '../execution-log.ts';
import { nextMarkdownFence, type MarkdownFence } from '../markdown-fence.ts';

const ATTEMPT_SCHEMA = 'gennady.sdd-verify-attempt.v1';
const LOCK_SCHEMA = 'gennady.sdd-verify-attempt-lock.v1';
const LOCK_STALE_MS = 5 * 60_000;
const HEARTBEAT_MS = 5_000;
const MAX_RECORDED_PROCESSES = 256;
const MAX_PERSISTED_SCALAR_BYTES = 256;

type AttemptState =
  | 'RUNNING'
  | 'PASS'
  | 'FAIL'
  | 'BLOCKED'
  | 'ENV_FAIL'
  | 'TIMEOUT'
  | 'VIOLATION'
  | 'CANCELLED'
  | 'INTERRUPTED';

type AttemptIdentity = {
  readonly headSha: string | null;
  readonly worktreeDigest: string | null;
  readonly scopeDigest: string | null;
  readonly planDigest: string | null;
  readonly configDigest: string | null;
  readonly rulesDigest: string | null;
};

type AttemptRecord = {
  readonly schema: typeof ATTEMPT_SCHEMA;
  readonly mode?: 'recheck';
  readonly recheckTicketDigest?: string;
  readonly runId: string;
  readonly sddPhase: string;
  readonly selector: string | null;
  readonly state: AttemptState;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly durationMs: number | null;
  readonly steps: { readonly completed: number; readonly total: number };
  readonly testStats: readonly (NonNullable<VerifyStepResult['testStats']> & {
    readonly stepId: string;
  })[];
  readonly processes: readonly {
    readonly stepId: string;
    readonly status: VerifyStepResult['status'];
    readonly exitCode: number | null;
    readonly durationMs: number;
    readonly identity: string;
    readonly commandIdentity?: string;
    readonly startedAt: string;
    readonly finishedAt: string;
    readonly termination: 'completed' | 'timeout' | 'cancelled';
    readonly signal: 'SIGINT' | 'SIGTERM' | null;
    /** @purpose Identifies a wave when the same actual process supports multiple phases. */
    readonly sharedWaveId?: string;
  }[];
  readonly projection: { readonly complete: boolean; readonly totalProcesses: number };
  readonly reportState: 'pending' | 'complete' | 'pre-report';
  readonly identity: AttemptIdentity;
  readonly trust: {
    readonly level: 'local-runner' | 'remote-provider' | 'pending';
    readonly source: string;
    readonly resolved: boolean;
    readonly provider?: string;
    readonly exactSha?: string;
    readonly pipelineId?: string;
  };
};

type LockOwner = {
  readonly schema: typeof LOCK_SCHEMA;
  readonly runId: string;
  readonly token: string;
  readonly hostname: string;
  readonly pid: number;
  readonly heartbeatAt: string;
};

type SddAttemptOutcome = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly report?: VerifyRunReport;
};

function sha256(value: string | Buffer): string {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`;
}

function sameEntry(left: fs.Stats, right: fs.Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

type OwnedTemporaryFile = {
  readonly absolute: string;
  readonly dev: number;
  readonly ino: number;
  readonly mode: number;
};

function ownedTemporaryIssue(temporary: OwnedTemporaryFile): string | null {
  try {
    const current = fs.lstatSync(temporary.absolute);
    return current.isFile() &&
      !current.isSymbolicLink() &&
      current.dev === temporary.dev &&
      current.ino === temporary.ino
      ? null
      : 'temporary file identity changed';
  } catch (cause) {
    return `temporary file is unavailable: ${(cause as NodeJS.ErrnoException).code ?? 'I/O error'}`;
  }
}

function cleanupOwnedTemporary(temporary: OwnedTemporaryFile): void {
  try {
    if (ownedTemporaryIssue(temporary) === null) fs.unlinkSync(temporary.absolute);
  } catch {
    // Best-effort cleanup is allowed only for the exact captured inode.
  }
}

function readOwnedInstalled(pathname: string, temporary: OwnedTemporaryFile): Buffer {
  const descriptor = fs.openSync(pathname, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const current = fs.fstatSync(descriptor);
    if (!current.isFile() || current.dev !== temporary.dev || current.ino !== temporary.ino) {
      throw new Error('installed file descriptor is not the owned temporary file');
    }
    return fs.readFileSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}

function createOwnedTemporary(
  destination: string,
  label: string,
  content: string,
  mode: number
): OwnedTemporaryFile {
  const directory = path.dirname(destination);
  let descriptor: number | undefined;
  let temporary: OwnedTemporaryFile | undefined;
  try {
    for (let attempt = 0; attempt < 8; attempt++) {
      const absolute = path.join(
        directory,
        `.${path.basename(destination)}.${label}-${randomUUID()}.tmp`
      );
      try {
        descriptor = fs.openSync(
          absolute,
          fs.constants.O_CREAT |
            fs.constants.O_EXCL |
            fs.constants.O_WRONLY |
            fs.constants.O_NOFOLLOW,
          mode & 0o777
        );
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === 'EEXIST' && attempt < 7) continue;
        throw cause;
      }
      const opened = fs.fstatSync(descriptor);
      temporary = { absolute, dev: opened.dev, ino: opened.ino, mode: opened.mode };
      if (!opened.isFile()) throw new Error('temporary descriptor is not a regular file');
      fs.fchmodSync(descriptor, mode & 0o7777);
      const owned = fs.fstatSync(descriptor);
      temporary = { absolute, dev: owned.dev, ino: owned.ino, mode: owned.mode };
      fs.writeFileSync(descriptor, content, 'utf8');
      fs.fsyncSync(descriptor);
      fs.closeSync(descriptor);
      descriptor = undefined;
      const issue = ownedTemporaryIssue(temporary);
      if (issue !== null) throw new Error(issue);
      return temporary;
    }
    throw new Error('cannot create exclusive temporary file');
  } catch (cause) {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    if (temporary !== undefined) cleanupOwnedTemporary(temporary);
    throw cause;
  }
}

function fsyncParent(file: string): void {
  const parent = fs.openSync(path.dirname(file), 'r');
  try {
    fs.fsyncSync(parent);
  } finally {
    fs.closeSync(parent);
  }
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function persistedScalarIssue(value: string, field: string): string | null {
  if (value.trim() === '') return `${field} is empty`;
  if (Buffer.byteLength(value, 'utf8') > MAX_PERSISTED_SCALAR_BYTES) {
    return `${field} exceeds ${MAX_PERSISTED_SCALAR_BYTES} UTF-8 bytes`;
  }
  if (/[\u0000-\u001f\u007f]/.test(value)) return `${field} contains control characters`;
  if (
    path.isAbsolute(value) ||
    /^[A-Za-z]:[\\/]/.test(value) ||
    /^\\\\/.test(value) ||
    /(?:^|[\s:=])\/[A-Za-z0-9._-]/.test(value)
  ) {
    return `${field} contains an absolute path`;
  }
  if (
    /(?:bearer\s+[A-Za-z0-9._~-]+|(?:token|secret|password|api[_-]?key)\s*[:=]\s*\S+|\b(?:gh[pousr]_[A-Za-z0-9]{12,}|sk-[A-Za-z0-9]{12,}))/i.test(
      value
    )
  ) {
    return `${field} contains secret-like material`;
  }
  return null;
}

function assertPersistedScalar(value: string, field: string): void {
  const issue = persistedScalarIssue(value, field);
  if (issue !== null) throw new Error(`SDD_VERIFY_ATTEMPT_EVIDENCE_INVALID: ${issue}`);
}

function reportScalarIssue(report: VerifyRunReport): string | null {
  const values: readonly (readonly [string, string])[] = [
    ['context.headSha', report.context.headSha],
    ['context.rules.digest', report.context.rules.digest],
    ['rules.digest', report.rules.digest],
    ['selector', report.plan.phase],
    ['trust.source', report.plan.trust.source],
    ...report.plan.steps.flatMap((step) => [
      ['plan.stepId', step.id] as const,
      ...(step.testStats === undefined
        ? []
        : ([['plan.testStats.source', step.testStats.source] as const] as const)),
    ]),
    ...report.results.flatMap((result) => [
      ['result.stepId', result.stepId] as const,
      ...(result.testStats === undefined
        ? []
        : ([
            ['result.testStats.schema', result.testStats.schema] as const,
            ['result.testStats.protocol', result.testStats.protocol] as const,
            ['result.testStats.runner', result.testStats.runner] as const,
            ['result.testStats.source', result.testStats.source] as const,
          ] as const)),
      ...(result.process === undefined
        ? []
        : ([
            ['result.process.identity', result.process.identity] as const,
            ['result.process.startedAt', result.process.startedAt] as const,
            ['result.process.finishedAt', result.process.finishedAt] as const,
            ['result.process.termination', result.process.termination] as const,
            ...(result.process.signal === null
              ? []
              : ([['result.process.signal', result.process.signal] as const] as const)),
          ] as const)),
    ]),
    ...(report.remote === undefined
      ? []
      : ([
          ['remote.provider', report.remote.provider] as const,
          ['remote.project', report.remote.project] as const,
          ['remote.definitionId', report.remote.definitionId] as const,
          ['remote.sourceSha', report.remote.sourceSha] as const,
          ['remote.pipelineId', report.remote.pipelineId] as const,
          ['remote.pipelineSha', report.remote.pipelineSha] as const,
          ['remote.rawStatus', report.remote.rawStatus] as const,
          ['remote.terminalState', report.remote.terminalState] as const,
          ['remote.observedAt', report.remote.observedAt] as const,
          ...report.remote.jobs.flatMap((job) => [
            ['remote.job.id', job.id] as const,
            ['remote.job.name', job.name] as const,
            ['remote.job.rawStatus', job.rawStatus] as const,
            ...(job.logIdentity === undefined
              ? []
              : ([['remote.job.logIdentity', job.logIdentity] as const] as const)),
          ]),
        ] as const)),
  ];
  if (!/^[0-9a-f]{40,64}$/.test(report.context.headSha)) {
    return 'context.headSha is not an exact Git object identity';
  }
  if (
    !/^sha256:[0-9a-f]{64}$/.test(report.context.rules.digest) ||
    !/^sha256:[0-9a-f]{64}$/.test(report.rules.digest)
  ) {
    return 'rules.digest is not a canonical sha256 identity';
  }
  for (const [field, value] of values) {
    const issue = persistedScalarIssue(value, field);
    if (issue !== null) return issue;
  }
  if (
    report.results.some(
      (result) =>
        result.process?.commandIdentity !== undefined &&
        !/^sha256:[0-9a-f]{64}$/.test(result.process.commandIdentity)
    )
  )
    return 'result.process.commandIdentity is not a canonical sha256 identity';
  return null;
}

function exactGitDigest(root: string, args: readonly string[]): Buffer {
  return execFileSync('git', ['-C', root, ...args], {
    encoding: 'buffer',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** @purpose Normalize only well-formed runner-owned attempt records for freshness. | @param content Ticket bytes. | @returns Semantic ticket bytes. */
export function withoutAttemptJournal(content: Buffer): Buffer {
  const marker = '\u0000SDD_VERIFY_ATTEMPT\u0000';
  const source = content.toString('utf8');
  const broad = [...source.matchAll(/<!--SDD_VERIFY_ATTEMPT:[\s\S]*?(?:-->|$)/g)];
  const exact = [...source.matchAll(/<!--SDD_VERIFY_ATTEMPT:([^:\n]+):(BEGIN|END)-->/g)];
  if (broad.length !== exact.length) {
    throw new Error('SDD_VERIFY_ATTEMPT_CORRUPT: malformed attempt marker');
  }
  const seen = new Set<string>();
  let cursor = 0;
  let normalized = '';
  for (let index = 0; index < exact.length; index += 2) {
    const begin = exact[index];
    const end = exact[index + 1];
    if (
      begin === undefined ||
      end === undefined ||
      begin[2] !== 'BEGIN' ||
      end[2] !== 'END' ||
      begin[1] !== end[1] ||
      seen.has(begin[1]!)
    ) {
      throw new Error('SDD_VERIFY_ATTEMPT_CORRUPT: mismatched or duplicate attempt markers');
    }
    seen.add(begin[1]!);
    normalized += source.slice(cursor, begin.index) + marker;
    cursor = end.index! + end[0].length;
  }
  normalized += source.slice(cursor);
  return Buffer.from(normalized.replace(new RegExp(`(?:\\n?${marker}\\n?)+`, 'g'), '\n'));
}

/** @purpose Paired group receipt blocks that `sdd-log … audit-receipt | review-receipt` appends to a spec. */
const GROUP_RECEIPT_BLOCK_RE =
  /^<!--(SDD_AUDIT_RECEIPT|SDD_REVIEW_RECEIPT)-->\n```json\n([\s\S]*?)\n```\n<!--\/\1-->\n?/gm;

/**
 * @purpose Classify a repository file by the bookkeeping the SDD flow itself writes into it.
 * @param file Repository-relative path.
 * @returns `task-index` for tracker indexes, `spec` for other spec markdown, `other` otherwise.
 */
function flowBookkeepingKind(file: string): 'task-index' | 'spec' | 'other' {
  if (!file.startsWith('specs/') || !file.endsWith('.md')) return 'other';
  return file === 'specs/3-tasks.md' || file.endsWith('.3-tasks.md') ? 'task-index' : 'spec';
}

/**
 * @purpose Drop tracker status and resolved rollup Tasks/Done cells written by sdd-sync; keep
 *   Task-IDs, titles, dependencies, links and every semantic cell identity-bearing.
 * @param root Canonical project root used to prove linked tracker metadata.
 * @param file Repository-relative task-index path.
 * @param content Task index markdown.
 * @param digestPaths Exact tracked/untracked paths already included in this digest.
 * @returns Normalized bytes.
 */
function normalizedTaskIndexForFreshness(
  root: string,
  file: string,
  content: Buffer,
  digestPaths: ReadonlySet<string>
): Buffer {
  const linkedRows = new Map<string, readonly TrackerRow[] | null>();
  return Buffer.from(
    maskTrackerBookkeeping(content.toString('utf8'), (link) => {
      if (linkedRows.has(link)) return linkedRows.get(link)!;
      const linked = path
        .relative(root, path.resolve(root, path.dirname(file), link))
        .split(path.sep)
        .join('/');
      // Mirror the writer's safe readable-file context without adding ignored/outside source reads.
      const proof = digestPaths.has(linked) ? proveRepoFile(root, linked) : null;
      const observed = proof?.ok ? readProvenRepoFile(proof.identity) : null;
      const rows = observed?.ok ? parseTrackerRows(observed.content) : null;
      linkedRows.set(link, rows);
      return rows;
    })
  );
}

/**
 * @purpose Drop receipt blocks whose JSON is a valid receipt of the marker's kind; any other block stays hashed.
 * @param content Spec markdown.
 * @returns Normalized bytes; trailing whitespace is canonical because the receipt writer rewrites it.
 */
function specWithoutGroupReceipts(content: Buffer): Buffer {
  const source = content
    .toString('utf8')
    .replace(GROUP_RECEIPT_BLOCK_RE, (block: string, marker: string, body: string) => {
      const kind = marker === GROUP_RECEIPT_MARKER.audit ? 'audit' : 'review';
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch {
        return block;
      }
      return isGroupReceipt(parsed, kind) ? '' : block;
    });
  // The receipt writer rewrites end-of-file whitespace when it appends a block.
  return Buffer.from(`${source.replace(/\s*$/, '')}\n`);
}

/** @purpose Whether a repository path is a V2 SDD ticket filename (`<name>.task.<ID>.md`). */
function isSddTicketFile(file: string): boolean {
  return /(?:^|\/)[^/]+\.task\.[^/]+\.md$/.test(file);
}

/** @purpose Well-formed legacy phase-receipt evidence block (`<!--SDD_PHASE_RECEIPT:P1-->…`). */
const LEGACY_PHASE_RECEIPT_BLOCK_RE =
  /^<!--SDD_PHASE_RECEIPT:(P[0-9]+)-->\r?\n```json\r?\n([\s\S]*?)\r?\n```\r?\n<!--\/SDD_PHASE_RECEIPT:\1-->\r?\n?/gm;

/**
 * @purpose Drop only well-formed verification-owned legacy phase-receipt blocks; malformed evidence stays visible.
 * @param source Ticket or Execution Log text.
 * @returns Text without valid receipt blocks, or null when receipt bookkeeping is malformed (fail closed).
 */
function stripLegacyPhaseReceiptBlocks(source: string): string | null {
  const opens = source.split('<!--SDD_PHASE_RECEIPT:').length - 1;
  const closes = source.split('<!--/SDD_PHASE_RECEIPT:').length - 1;
  if (opens === 0 && closes === 0) return source;
  let matched = 0;
  let valid = true;
  const stripped = source.replace(
    LEGACY_PHASE_RECEIPT_BLOCK_RE,
    (_block: string, phase: string, body: string) => {
      matched++;
      try {
        const parsed = JSON.parse(body) as { schema?: unknown; phase?: unknown };
        if (parsed.schema !== 1 || parsed.phase !== phase) valid = false;
      } catch {
        valid = false;
      }
      return '';
    }
  );
  return valid && opens === matched && closes === matched ? stripped : null;
}

/** @purpose Typed Handoff records are flow bookkeeping (`sdd-log complete` fills the skeleton). */
const FOREIGN_HANDOFF_PREFIX_RE = /^\*\*Handoff\s*→\*\*\s*/;
const FOREIGN_ROUND_HEADING_RE = /^###\s+Round\s+\d+\b/;
const FOREIGN_PHASE_HEADING_RE = /^####\s+P[0-9]+\b/;
const FOREIGN_ROUND_CLOSE_RE = /^####\s+Round\s+close\b/;
const FOREIGN_DONE_LINE_RE = /^-\s*\[[ x]\]\s*`[^`]+`\s*DONE\s*$/;

/**
 * @purpose Normalize the CLI-owned skeleton of another ticket's Execution Log; keep human event lines visible.
 * @invariant Round/phase/close headings, DONE lines, typed Handoff payloads and legacy receipts are flow
 *   bookkeeping (`sdd-verify`, `sdd-log round|phase|complete|close|handoff`); event lines and any non-canonical
 *   text stay identity-bearing. Blank lines outside fences/comments are not semantic.
 * @param body Extracted EXECUTION_LOG body.
 * @returns Normalized body text (possibly empty).
 */
function normalizedForeignExecutionLog(body: string): string {
  const withoutReceipts = stripLegacyPhaseReceiptBlocks(body);
  if (withoutReceipts === null)
    throw new Error('SDD_VERIFY_ATTEMPT_CORRUPT: malformed legacy phase receipt');
  const kept: string[] = [];
  let fence: MarkdownFence | null = null;
  let comment = false;
  for (const raw of withoutReceipts.split('\n')) {
    if (comment) {
      kept.push(raw);
      if (raw.includes('-->')) comment = false;
      continue;
    }
    const wasInFence = fence !== null;
    fence = nextMarkdownFence(raw, fence);
    if (wasInFence || fence !== null) {
      kept.push(raw);
      continue;
    }
    if (/^\s*<!--/.test(raw)) {
      kept.push(raw);
      if (!raw.includes('-->')) comment = true;
      continue;
    }
    const trimmed = raw.trim();
    if (trimmed === '') continue;
    if (
      FOREIGN_ROUND_HEADING_RE.test(trimmed) ||
      FOREIGN_PHASE_HEADING_RE.test(trimmed) ||
      FOREIGN_ROUND_CLOSE_RE.test(trimmed)
    )
      continue;
    if (FOREIGN_DONE_LINE_RE.test(trimmed)) continue;
    if (FOREIGN_HANDOFF_PREFIX_RE.test(trimmed)) {
      const payload = trimmed.replace(FOREIGN_HANDOFF_PREFIX_RE, '');
      // A typed Handoff record is flow bookkeeping: its payload is the phase-close handoff and
      // changes on `sdd-log complete`; non-canonical handoff-like prose stays visible.
      if (parseHandoffPayload(payload) !== null) continue;
    }
    kept.push(raw);
  }
  return kept.join('\n');
}

/** @purpose Process-history headings whose bodies are append-only audit/review receipts, not product semantics. */
const FOREIGN_PROCESS_HISTORY_HEADINGS = new Set(['audit rounds', 'review rounds']);

/**
 * @purpose Drop append-only `## Audit Rounds` / `## Review Rounds` history from another ticket's freshness bytes.
 * @invariant Only exact level-2 headings outside fences are recognized; an unclosed or malformed section stays visible.
 * @param source Ticket markdown.
 * @returns Text without the recognized process-history sections.
 */
function stripForeignProcessHistory(source: string): string {
  const out: string[] = [];
  let fence: MarkdownFence | null = null;
  let skippingLevel = 0;
  for (const raw of source.split('\n')) {
    const wasInFence = fence !== null;
    fence = nextMarkdownFence(raw, fence);
    if (wasInFence || fence !== null) {
      if (skippingLevel === 0) out.push(raw);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(raw);
    if (skippingLevel > 0) {
      if (!heading || heading[1]!.length > skippingLevel) continue;
      skippingLevel = 0;
    }
    if (
      heading &&
      heading[1]!.length === 2 &&
      FOREIGN_PROCESS_HISTORY_HEADINGS.has(heading[2]!.trim().toLowerCase())
    ) {
      skippingLevel = 2;
      continue;
    }
    out.push(raw);
  }
  return out.join('\n');
}

/**
 * @purpose Exclude verification/process-owned state from another ticket's freshness identity without hiding semantics.
 * @invariant BDD, TEST_COVERAGE, phase declarations, decisions, META non-status fields, event lines and
 *   non-canonical text remain identity-bearing; malformed bookkeeping fails closed by returning raw bytes.
 * @param content Raw foreign ticket bytes.
 * @returns Bytes that change only when the foreign ticket's semantic content changes.
 */
function normalizedForeignTicketForFreshness(content: Buffer): Buffer {
  try {
    const withoutJournal = withoutAttemptJournal(content).toString('utf8');
    let source = stripForeignProcessHistory(withoutJournal);
    source = normalizedSection(source, 'EXECUTION_LOG', (body) =>
      normalizedForeignExecutionLog(body)
    );
    source = normalizedSection(source, 'PHASES_OVERVIEW', (body) =>
      body
        .split('\n')
        .map((line) =>
          line.trimStart().startsWith('|') ? line.replace(/\[[ x~]\]/g, '[?]') : line
        )
        .join('\n')
    );
    source = normalizedSection(source, 'META', (body) =>
      body.replace(/(\*\*Status:\*\*\s*)\[[^\]]\]\s*[A-Z_]+/g, '$1[?] <STATE>')
    );
    return specWithoutGroupReceipts(Buffer.from(source));
  } catch {
    // Malformed or ambiguous flow bookkeeping is never silently normalized: raw bytes stay visible.
    return content;
  }
}

/**
 * @purpose Normalize one file's bytes for the phase freshness digest.
 * @param root Canonical project root used for explicit bookkeeping derivation context.
 * @param file Repository-relative path.
 * @param content Raw file bytes.
 * @param ticketRelative The phase ticket path.
 * @param sddPhase Phase whose freshness is computed.
 * @param digestPaths Exact paths already included in this digest, never new read authority.
 * @returns Bytes that change only when product, config, rules or plan meaning changes.
 */
function freshnessBytes(
  root: string,
  file: string,
  content: Buffer,
  ticketRelative: string,
  sddPhase: string,
  digestPaths: ReadonlySet<string>
): Buffer {
  if (file === ticketRelative) return normalizedTicketForFreshness(content, sddPhase);
  if (isSddTicketFile(file)) return normalizedForeignTicketForFreshness(content);
  const kind = flowBookkeepingKind(file);
  if (kind === 'task-index')
    return normalizedTaskIndexForFreshness(root, file, content, digestPaths);
  if (kind === 'spec') return specWithoutGroupReceipts(content);
  return content;
}

function downstreamOwnedFiles(
  root: string,
  ticketPath: string,
  sddPhase: string
): ReadonlySet<string> {
  const ticket = fs.readFileSync(ticketPath, 'utf8');
  const overview = extractSection(ticket, 'PHASES_OVERVIEW');
  if (overview.status !== 'ok')
    throw new Error('SDD_VERIFY_ATTEMPT_SCOPE_INVALID: PHASES_OVERVIEW');
  const phases = parsePhasesOverview(overview.content);
  const phaseIndex = phases.findIndex((phase) => phase.id === sddPhase);
  if (phaseIndex < 0) {
    throw new Error(`SDD_VERIFY_ATTEMPT_SCOPE_INVALID: phase ${sddPhase} is absent`);
  }
  const normalizedPath = (raw: string): string | null => {
    const absolute = path.resolve(root, raw);
    const relative = path.relative(root, absolute).split(path.sep).join('/');
    return raw === raw.trim() &&
      raw !== '' &&
      !path.isAbsolute(raw) &&
      !/^[A-Za-z]:/.test(raw) &&
      !/[\\\0\r\n*?{}]/.test(raw) &&
      !raw.split('/').some((part) => part === '' || part === '.' || part === '..') &&
      relative !== '' &&
      relative !== '..' &&
      !relative.startsWith('../')
      ? relative
      : null;
  };
  // A later declaration cannot erase bytes already owned by this phase or its prefix.
  // Inputs is an opaque handoff description in the current schema, not a read-path allowlist.
  const protectedPaths = new Set<string>([
    path.relative(root, ticketPath).split(path.sep).join('/'),
  ]);
  for (const phase of phases.slice(0, phaseIndex + 1)) {
    const section = extractSection(ticket, `PHASE_${phase.id}`);
    if (section.status !== 'ok') return new Set();
    const detail = parsePhaseDetail(section.content);
    if (detail.pathIssues?.length) return new Set();
    for (const raw of [...detail.targetFiles, ...detail.deletedFiles]) {
      const normalized = normalizedPath(raw);
      if (normalized === null) return new Set();
      protectedPaths.add(normalized);
    }
  }
  // Lexical paths alone are insufficient on filesystems that alias case or Unicode
  // spellings: a downstream spelling may name the current phase's physical source.
  const protectedIdentities = new Set<string>();
  for (const protectedPath of protectedPaths) {
    const proof = proveRepoFile(root, protectedPath, 'literal-brackets');
    if (proof.ok) protectedIdentities.add(`${proof.identity.dev}:${proof.identity.ino}`);
  }
  const owned = new Set<string>();
  for (const phase of phases.slice(phaseIndex + 1)) {
    const section = extractSection(ticket, `PHASE_${phase.id}`);
    // Future plans do not authorize today's attempt. Only a fully valid exact-file
    // declaration may exclude downstream bytes from its freshness identity.
    if (section.status !== 'ok') continue;
    const detail = parsePhaseDetail(section.content);
    if (detail.pathIssues?.length) continue;
    for (const raw of [...detail.targetFiles, ...detail.deletedFiles]) {
      const normalized = normalizedPath(raw);
      if (normalized === null || protectedPaths.has(normalized)) continue;
      // Exclusion requires a safe existing identity. Missing future files do not
      // contribute bytes yet; unknown or unsafe identities never justify omission.
      const proof = proveRepoFile(root, normalized, 'literal-brackets');
      if (proof.ok && !protectedIdentities.has(`${proof.identity.dev}:${proof.identity.ino}`))
        owned.add(normalized);
    }
  }
  return owned;
}

/**
 * @purpose True for the operator-sanctioned one-shot payload directory.
 * @param file Repo-relative path from Git's untracked listing.
 * @returns True when the path belongs to the scratch payload contract.
 * @invariant Only UNTRACKED scratch is exempt: a tracked file under `.claude/tmp/` stays verified scope.
 */
function isScratchPayloadPath(file: string): boolean {
  return file === '.claude/tmp' || file.startsWith('.claude/tmp/');
}

/**
 * @purpose Normalize filesystem mode bits so freshness is reproducible across clones, umasks and `chmod 0600/0644`.
 * @invariant Only the Git-tracked executable distinction is identity-bearing for regular files; symlinks and
 *   non-file entries use constants because their lstat permission bits are platform/umask artefacts.
 * @param entry `lstat` result for one digest path.
 * @returns Canonical mode integer (`0644`, `0755`, `0777` for symlinks, `0` otherwise).
 */
function normalizedDigestMode(entry: fs.Stats): number {
  if (entry.isSymbolicLink()) return 0o777;
  if (entry.isFile()) return (entry.mode & 0o111) !== 0 ? 0o755 : 0o644;
  return 0;
}

/**
 * @purpose Bind current product/config/rules bytes with the same journal-independent freshness identity used by Verify attempts.
 * @invariant Flow bookkeeping (tracker rollup/status, group receipts, attempt journal, DONE/Handoff skeleton,
 *   overview/META status, audit/review history) does not stale a phase; semantic spec/index/ticket bytes stay hashed.
 * @invariant Non-executable mode bits normalize to `0644`/`0755`; `chmod +x` (a tracked Git bit) stays identity-bearing.
 * @param root Canonical repository root.
 * @param ticketPath Exact phase ticket, whose runner journal and owned completion metadata are normalized.
 * @param sddPhase Phase defining the verified scope and downstream exclusions.
 * @returns Canonical sha256 digest independent of Git staging, durable-journal commits and non-exec bits.
 */
export function currentSddPhaseWorktreeDigest(
  root: string,
  ticketPath: string,
  sddPhase: string
): string {
  return currentSddPhaseWorktreeDigestInternal(root, ticketPath, sddPhase);
}

/**
 * @purpose Fingerprint all tracked and untracked project inputs for recheck freshness.
 * @param root Repository root.
 * @param ticketPath Current ticket.
 * @param sddPhase Selected phase.
 * @returns Conservative recheck digest.
 */
export function currentSddRecheckWorktreeDigest(
  root: string,
  ticketPath: string,
  sddPhase: string
): string {
  return currentSddPhaseWorktreeDigestInternal(root, ticketPath, sddPhase, undefined, true);
}

// Opt-in applies only to dated reports and their index. The policy itself remains an input.
// Unreadable, linked or malformed configuration keeps full verification.
function reportsAreBookkeeping(root: string): boolean {
  try {
    const config = path.join(root, 'gennady.yaml');
    return (
      fs.lstatSync(config).isFile() &&
      parseYaml(fs.readFileSync(config, 'utf8'), { maxAliasCount: 10 })?.delivery?.taskReports ===
        true
    );
  } catch {
    return false;
  }
}

function currentSddPhaseWorktreeDigestInternal(
  root: string,
  ticketPath: string,
  sddPhase: string,
  ownedTemporary?: OwnedTemporaryFile,
  recheck = false
): string {
  if (ownedTemporary !== undefined && ownedTemporaryIssue(ownedTemporary) !== null)
    throw new Error('SDD_VERIFY_ATTEMPT_UNSAFE: owned temporary file changed');
  const temporaryRelative =
    ownedTemporary === undefined
      ? null
      : path.relative(root, ownedTemporary.absolute).split(path.sep).join('/');
  const hash = createHash('sha256');
  const ticketRelative = path.relative(root, ticketPath).split(path.sep).join('/');
  const downstream = recheck ? new Set<string>() : downstreamOwnedFiles(root, ticketPath, sddPhase);
  const tracked = exactGitDigest(root, ['ls-files', '-z'])
    .toString('utf8')
    .split('\0')
    .filter(Boolean);
  const untracked = exactGitDigest(root, ['ls-files', '--others', '--exclude-standard', '-z'])
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    // Sanctioned one-shot CLI payloads live under `.claude/tmp/` (see shared/common/scratch-payload-file.ts):
    // they are untracked inputs to sdd-log, never verified scope, so writing one after a PASS must not stale it.
    .filter((file) => (recheck || !isScratchPayloadPath(file)) && file !== temporaryRelative);
  const files = [...new Set([...tracked, ...untracked])]
    .filter((file) => file === ticketRelative || !downstream.has(file))
    .sort((left, right) => left.localeCompare(right));
  const digestPaths = new Set(files);
  const reports = reportsAreBookkeeping(root);
  const owner = reports ? fs.readFileSync(ticketPath, 'utf8') : '';
  for (const file of files) {
    const absolute = path.join(root, file);
    let entry: fs.Stats;
    try {
      entry = fs.lstatSync(absolute);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause;
      // The digest describes exact present filesystem contents, not Git's staging/history state.
      // A deletion is observed as removal of a previously hashed path, and remains byte-identical
      // when that already-verified tombstone is staged and committed.
      continue;
    }
    if (
      reports &&
      file !== ticketRelative &&
      entry.isFile() &&
      !(entry.mode & 0o111) &&
      /^docs\/tasks\/(?:README|\d{4}-\d{2}-\d{2}-[a-z0-9-]+)\.md$/.test(file) &&
      !owner.includes(path.basename(file)) &&
      !owner.includes('docs/tasks/')
    )
      continue;
    hash.update(`path\0${file}\0${normalizedDigestMode(entry)}\0`);
    if (entry.isSymbolicLink()) hash.update(fs.readlinkSync(absolute));
    else if (entry.isFile()) {
      const content = fs.readFileSync(absolute);
      hash.update(
        recheck
          ? file === ticketRelative || isSddTicketFile(file)
            ? withoutAttemptJournal(content)
            : content
          : freshnessBytes(root, file, content, ticketRelative, sddPhase, digestPaths)
      );
    } else hash.update('non-file');
  }
  return `sha256:${hash.digest('hex')}`;
}

function remoteSourceMatches(
  root: string,
  ticketPath: string,
  sddPhase: string,
  exactSha: string
): boolean {
  if (!/^[0-9a-f]{40,64}$/.test(exactSha)) return false;
  try {
    const ticketRelative = path.relative(root, ticketPath).split(path.sep).join('/');
    const downstream = downstreamOwnedFiles(root, ticketPath, sddPhase);
    const changed = exactGitDigest(root, [
      'diff',
      '--name-only',
      '-z',
      '--no-ext-diff',
      exactSha,
      '--',
    ])
      .toString('utf8')
      .split('\0')
      .filter(Boolean);
    const untracked = exactGitDigest(root, ['ls-files', '--others', '--exclude-standard', '-z'])
      .toString('utf8')
      .split('\0')
      .filter(Boolean);
    for (const file of new Set([...changed, ...untracked])) {
      if (downstream.has(file)) continue;
      if (file !== ticketRelative) return false;
      const pushedTicket = exactGitDigest(root, ['show', `${exactSha}:${ticketRelative}`]);
      if (
        !normalizedTicketForFreshness(fs.readFileSync(ticketPath), sddPhase).equals(
          normalizedTicketForFreshness(pushedTicket, sddPhase)
        )
      ) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function normalizedSection(
  source: string,
  name: string,
  transform: (body: string) => string
): string {
  const open = `<!--SECTION:${name}-->`;
  const close = `<!--/SECTION:${name}-->`;
  const start = source.indexOf(open);
  const end = source.indexOf(close, start + open.length);
  if (start < 0 || end < 0) return source;
  const bodyStart = start + open.length;
  return `${source.slice(0, bodyStart)}${transform(source.slice(bodyStart, end))}${source.slice(end)}`;
}

/**
 * @purpose Exclude only SDD-owned evidence/completion state from repository freshness identity.
 * @invariant Phase declarations, targets, selectors, rules and every non-ticket project byte remain
 * identity-bearing; terminalization, `sdd-log complete` and Round close cannot stale their own proof.
 */
function normalizedTicketForFreshness(content: Buffer, sddPhase: string): Buffer {
  let source = withoutAttemptJournal(content).toString('utf8');
  source = normalizedDecisionState(source, sddPhase);
  source = normalizedSection(source, 'EXECUTION_LOG', () => '\n<SDD_EXECUTION_LOG_STATE>\n');
  source = normalizedSection(source, 'PHASES_OVERVIEW', (body) =>
    body
      .split('\n')
      .map((line) => (line.trimStart().startsWith('|') ? line.replace(/\[[ x~]\]/g, '[?]') : line))
      .join('\n')
  );
  source = normalizedSection(source, 'META', (body) =>
    body.replace(/(\*\*Status:\*\*\s*)\[[^\]]\]\s*[A-Z_]+/g, '$1[?] <STATE>')
  );
  return Buffer.from(source);
}

/**
 * @purpose Keep phase decisions identity-bearing without letting later-phase bookkeeping stale an earlier PASS.
 * @invariant Only unambiguous CLI-shaped records are eligible; unknown/global/malformed prose stays hashed.
 * Own-phase acceptance preserves proof, rejection does not. Declaration/target/rule changes stay hashed.
 */
function normalizedDecisionState(source: string, sddPhase: string): string {
  const overview = extractSection(source, 'PHASES_OVERVIEW');
  if (overview.status !== 'ok') return source;
  const phases = parsePhasesOverview(overview.content);
  const index = phases.findIndex((phase) => phase.id === sddPhase);
  if (index < 0 || new Set(phases.map((phase) => phase.id)).size !== phases.length) return source;
  const downstream = new Set(phases.slice(index + 1).map((phase) => phase.id));
  const replacements = new Map<number, string | null>();
  for (const record of parseDeviationRecords(source)) {
    const owner =
      /^\S+ \d{4}-\d{2}-\d{2} — phase: (P[0-9]+); what: .+; why: .+; where: .+; evidence: .+; alternative: .+; verify: .+ \[verdict: (?:pending-operator|accepted|rework|rolled-back)\]\r?$/.exec(
        record.text
      )?.[1];
    if (
      !owner ||
      !phases.some((phase) => phase.id === owner) ||
      decisionReferenceIssue(source, record.id, owner)
    )
      continue;
    if (downstream.has(owner)) replacements.set(record.line - 1, null);
    else if (record.verdict === 'accepted')
      replacements.set(
        record.line - 1,
        record.text.replace('[verdict: accepted]', '[verdict: pending-operator]')
      );
  }
  return source
    .split('\n')
    .flatMap((line, lineIndex) => {
      const replacement = replacements.get(lineIndex);
      return replacement === null ? [] : [replacement ?? line];
    })
    .join('\n');
}

function headSha(root: string): string {
  const value = execFileSync('git', ['-C', root, 'rev-parse', '--verify', 'HEAD'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  if (!/^[0-9a-f]{40,64}$/.test(value)) throw new Error('SDD_VERIFY_ATTEMPT_HEAD_INVALID');
  return value;
}

function terminalState(outcome: SddAttemptOutcome): AttemptState {
  if (outcome.exitCode === 130 || outcome.exitCode === 143) return 'CANCELLED';
  const verdict = outcome.report?.verdict;
  if (verdict === 'pass') return 'PASS';
  if (verdict === 'fail') return 'FAIL';
  if (verdict === 'blocked') return 'BLOCKED';
  if (verdict === 'env-fail') return 'ENV_FAIL';
  if (verdict === 'timeout') return 'TIMEOUT';
  if (verdict === 'violation') return 'VIOLATION';
  return 'BLOCKED';
}

function entryBlock(record: AttemptRecord): string {
  const tests =
    record.testStats.length === 0
      ? 'tests none'
      : record.testStats
          .map(
            (item) =>
              `tests ${item.stepId}=${item.executed}/${item.passed}/${item.failed}/${item.skipped}`
          )
          .join(' · ');
  const human = `- **Verify attempt:** \`${record.runId}\` · phase \`${record.sddPhase}\` · selector \`${record.selector ?? 'pending'}\` · **${record.state}** · steps ${record.steps.completed}/${record.steps.total} · ${tests} · ${record.durationMs ?? 0}ms`;
  const machine = Buffer.from(canonical(record)).toString('base64url');
  return [
    `<!--SDD_VERIFY_ATTEMPT:${record.runId}:BEGIN-->`,
    human,
    `<!--SDD_VERIFY_EVIDENCE:${machine}-->`,
    `<!--SDD_VERIFY_ATTEMPT:${record.runId}:END-->`,
  ].join('\n');
}

function parseRecords(ticket: string): readonly AttemptRecord[] {
  const values: AttemptRecord[] = [];
  for (const match of ticket.matchAll(/<!--SDD_VERIFY_EVIDENCE:([A-Za-z0-9_-]+)-->/g)) {
    try {
      const value = JSON.parse(
        Buffer.from(match[1]!, 'base64url').toString('utf8')
      ) as AttemptRecord;
      if (value.schema === ATTEMPT_SCHEMA && typeof value.runId === 'string') {
        if (
          !Array.isArray(value.processes) ||
          value.processes.some(
            (process) =>
              process.commandIdentity !== undefined &&
              !/^sha256:[0-9a-f]{64}$/u.test(process.commandIdentity)
          )
        ) {
          throw new Error('SDD_VERIFY_ATTEMPT_CORRUPT: process command identity is malformed');
        }
        const terminal = value.state !== 'RUNNING';
        const completeIdentity = Object.values(value.identity).every((item) => item !== null);
        const invalidTerminal =
          terminal &&
          ((value.reportState === 'complete' && !completeIdentity) ||
            (value.reportState === 'pre-report' && value.state === 'PASS') ||
            value.reportState === 'pending' ||
            (value.state === 'PASS' && (!value.trust.resolved || !completeIdentity)));
        if (invalidTerminal) {
          throw new Error(
            'SDD_VERIFY_ATTEMPT_CORRUPT: terminal attempt has incomplete report, freshness or trust identity'
          );
        }
        values.push(value);
      }
    } catch {
      throw new Error('SDD_VERIFY_ATTEMPT_CORRUPT: malformed execution evidence payload');
    }
  }
  return values;
}

/**
 * @purpose Inspect the latest runner-owned attempt for one phase without accepting an older pass.
 * @param ticket Exact ticket bytes containing the append-only attempt journal.
 * @param sddPhase Exact phase identity selected by the SDD facade.
 * @returns Latest terminal state, or one fail-closed malformed/missing reason.
 */
export function inspectSddPhaseAttempt(
  ticket: string,
  sddPhase: string
):
  | { readonly ok: true; readonly state: AttemptState }
  | { readonly ok: false; readonly issue: string } {
  try {
    const records = parseRecords(ticket).filter((record) => record.sddPhase === sddPhase);
    const latest = records.at(-1);
    return latest === undefined
      ? { ok: false, issue: `phase ${sddPhase} has no runner-owned Verify attempt` }
      : { ok: true, state: latest.state };
  } catch (cause) {
    return { ok: false, issue: cause instanceof Error ? cause.message : String(cause) };
  }
}

/** @purpose Identify the latest completed recheck, never an earlier PASS. | @param ticket Exact ticket bytes. | @param phase Selected phase. | @returns Record hash or null. */
export function latestRecheckId(ticket: string, phase: string): string | null {
  const rows = parseRecords(ticket);
  if (rows.some((r) => r.state === 'RUNNING')) return null;
  const last = rows.filter((r) => r.sddPhase === phase).at(-1);
  return last?.mode === 'recheck' && last.state === 'PASS' && last.reportState === 'complete'
    ? sha256(JSON.stringify(last))
    : null;
}

/**
 * @purpose Bind fallback to the last failed recheck's recorded workspace and HEAD.
 * @param ticket Exact ticket contents.
 * @param phase Phase identity.
 * @returns Failed recheck identity, or null when unproven.
 */
export function failedSddAttemptIdentity(
  ticket: string,
  phase: string
): { readonly worktreeDigest: string; readonly headSha: string } | null {
  try {
    const latest = parseRecords(ticket)
      .filter((record) => record.sddPhase === phase)
      .at(-1);
    if (
      latest?.state !== 'FAIL' ||
      latest.mode !== 'recheck' ||
      latest.identity.worktreeDigest === null ||
      latest.identity.headSha === null
    )
      return null;
    return { worktreeDigest: latest.identity.worktreeDigest, headSha: latest.identity.headSha };
  } catch {
    return null;
  }
}

/**
 * @purpose Admit only a DONE phase backed by a complete prior matching Rust repair-first run.
 * @param root Repository root.
 * @param ticket Exact ticket contents.
 * @param phase Phase identity.
 * @param plan Current full Rust plan.
 * @returns Whether complete matching historical proof exists.
 */
export function hasHistoricalFullRustAttempt(
  root: string,
  ticket: string,
  phase: string,
  plan: VerifyPlan
): boolean {
  try {
    const overview = extractSection(ticket, 'PHASES_OVERVIEW');
    if (overview.status !== 'ok') return false;
    const rows = parsePhasesOverview(overview.content).filter((row) => row.id === phase);
    if (rows.length !== 1 || !/^\[x\](?:\s+DONE)?$/i.test(rows[0]!.status.trim())) return false;
    const expected = [
      'rust:clippy-fix',
      'rust:format-fix',
      'rust:fmt',
      'rust:check',
      'rust:clippy',
    ];
    if (plan.phase === 'unit') expected.push('rust:test');
    if (
      !['code', 'unit'].includes(plan.phase) ||
      plan.steps.length !== expected.length ||
      plan.steps.some((step, index) => step.id !== expected[index] || step.command === undefined)
    )
      return false;
    return parseRecords(ticket).some((record) => {
      if (
        record.mode === 'recheck' ||
        record.sddPhase !== phase ||
        record.state !== 'PASS' ||
        record.reportState !== 'complete' ||
        record.trust.level !== 'local-runner' ||
        !record.trust.resolved ||
        record.trust.source !== `builtin:rust.phases.${plan.phase}` ||
        record.selector !== plan.phase ||
        record.steps.completed !== expected.length ||
        record.steps.total !== expected.length ||
        !record.projection.complete ||
        record.projection.totalProcesses !== record.processes.length
      )
        return false;
      return plan.steps.every((step) => {
        const process = record.processes.filter((item) => item.stepId === step.id).at(-1);
        return (
          process?.status === 'pass' &&
          process.exitCode === 0 &&
          process.termination === 'completed' &&
          process.commandIdentity === createVerifyCommandIdentity(step.command!, root)
        );
      });
    });
  } catch {
    return false;
  }
}

/**
 * @purpose Prove that the latest PASS attempt still describes the current repository state.
 * @invariant SDD-owned journal/status bytes and staging are normalized; project content remains
 * identity-bearing. Remote proof retains exact SHA/pipeline provenance while content-identical
 * evidence commits stay current.
 * @param root Canonical repository root.
 * @param ticketPath Exact regular ticket path owned by the SDD command.
 * @param sddPhase Exact phase identity selected by the SDD facade.
 * @returns Success only for one current complete PASS; otherwise an actionable stale/state reason.
 */
export function validateCurrentSddPhaseAttempt(
  root: string,
  ticketPath: string,
  sddPhase: string
): { readonly ok: true } | { readonly ok: false; readonly issue: string } {
  return inspectSddTicketAttempts(root, ticketPath)(sddPhase);
}

/**
 * @purpose Read one synchronous ticket audit snapshot. Never share it across commands or writes.
 * @invariant Only recheck hashes the same complete tree for every phase. Ordinary attempts
 *   have phase-specific downstream exclusions and must always compute their own digest.
 * @param root Canonical repository root.
 * @param ticketPath Current ticket path.
 * @param [committedTicket] Byte-identical committed ticket for a read-only historical audit only.
 * @returns Phase proof reader local to this audit.
 */
export function inspectSddTicketAttempts(
  root: string,
  ticketPath: string,
  committedTicket?: string
) {
  let latestByPhase: Map<string, AttemptRecord> | undefined;
  let ticket: string;
  let ticketDigest: string | undefined;
  let recheckDigest: string | undefined;
  return (sddPhase: string): ReturnType<typeof validateCurrentSddPhaseAttempt> => {
    try {
      if (!latestByPhase) {
        ticket = fs.readFileSync(ticketPath, 'utf8');
        latestByPhase = new Map(parseRecords(ticket).map((record) => [record.sddPhase, record]));
      }
      const latest = latestByPhase.get(sddPhase);
      if (latest === undefined) {
        return { ok: false, issue: `phase ${sddPhase} has no runner-owned Verify attempt` };
      }
      if (latest.state !== 'PASS') {
        return {
          ok: false,
          issue: `phase ${sddPhase} latest Verify attempt is ${latest.state}, not PASS`,
        };
      }
      // The latest recorded result answers a history query only. No current proof is issued.
      if (committedTicket !== undefined && ticket === committedTicket) return { ok: true };
      if (
        latest.mode === 'recheck' &&
        (latest.recheckTicketDigest === undefined ||
          latest.recheckTicketDigest !==
            (ticketDigest ??= sha256(withoutAttemptJournal(Buffer.from(ticket)))))
      ) {
        return {
          ok: false,
          issue: `phase ${sddPhase} recheck is stale after ticket or execution log changed`,
        };
      }
      if (
        latest.identity.worktreeDigest !==
        (latest.mode === 'recheck'
          ? (recheckDigest ??= currentSddRecheckWorktreeDigest(root, ticketPath, sddPhase))
          : currentSddPhaseWorktreeDigest(root, ticketPath, sddPhase))
      ) {
        return {
          ok: false,
          issue:
            `phase ${sddPhase} PASS is stale after worktree changed — re-run ` +
            `\`npx gennady sdd-verify --task <ticket> --phase ${sddPhase}\` after the last ` +
            `spec/decision edit; one-shot payloads under \`.claude/tmp/\` are excluded from freshness`,
        };
      }
      return { ok: true };
    } catch (cause) {
      return { ok: false, issue: cause instanceof Error ? cause.message : String(cause) };
    }
  };
}

function captureTicketIdentity(
  root: string,
  ticketPath: string
): { readonly file: RepoFileIdentity; readonly digest: string; readonly mode: number } {
  const relative = path.relative(root, ticketPath).split(path.sep).join('/');
  const proven = proveRepoFile(root, relative);
  if (!proven.ok || fs.realpathSync(ticketPath) !== proven.identity.absolute) {
    throw new Error(
      `SDD_VERIFY_ATTEMPT_UNSAFE: ${proven.ok ? 'ticket path identity changed' : proven.detail}`
    );
  }
  const read = readProvenRepoFile(proven.identity);
  if (!read.ok) throw new Error(`SDD_VERIFY_ATTEMPT_UNSAFE: ${read.detail}`);
  return {
    file: proven.identity,
    digest: sha256(read.content),
    mode: fs.lstatSync(ticketPath).mode,
  };
}

function writeTicketAtomically(
  root: string,
  ticketPath: string,
  content: string,
  beforeRename?: (ticketPath: string, temporaryPath: string) => void,
  expectedContent?: string,
  afterValidation?: (temporary: OwnedTemporaryFile) => void,
  beforeInstall?: () => void
): void {
  const captured = captureTicketIdentity(root, ticketPath);
  if (expectedContent !== undefined && captured.digest !== sha256(expectedContent)) {
    throw new Error('SDD_VERIFY_ATTEMPT_UNSAFE: ticket changed since the transition was prepared');
  }
  const temporary = createOwnedTemporary(ticketPath, 'verify-attempt', content, captured.mode);
  let renamed = false;
  try {
    beforeRename?.(ticketPath, temporary.absolute);
    const temporaryIssue = ownedTemporaryIssue(temporary);
    if (temporaryIssue !== null) {
      throw new Error(`SDD_VERIFY_ATTEMPT_UNSAFE: ${temporaryIssue}`);
    }
    const current = revalidateRepoFile(captured.file);
    if (!current.ok) throw new Error(`SDD_VERIFY_ATTEMPT_UNSAFE: ${current.detail}`);
    const read = readProvenRepoFile(captured.file);
    if (!read.ok || sha256(read.content) !== captured.digest) {
      throw new Error('SDD_VERIFY_ATTEMPT_UNSAFE: ticket bytes changed before atomic rename');
    }
    afterValidation?.(temporary);
    const finalTemporaryIssue = ownedTemporaryIssue(temporary);
    if (finalTemporaryIssue !== null)
      throw new Error(`SDD_VERIFY_ATTEMPT_UNSAFE: ${finalTemporaryIssue}`);
    const finalIdentity = revalidateRepoFile(captured.file);
    const finalRead = finalIdentity.ok ? readProvenRepoFile(captured.file) : null;
    if (!finalRead?.ok || sha256(finalRead.content) !== captured.digest)
      throw new Error('SDD_VERIFY_ATTEMPT_UNSAFE: ticket bytes changed during final validation');
    beforeInstall?.();
    fs.renameSync(temporary.absolute, ticketPath);
    renamed = true;
    if (sha256(readOwnedInstalled(ticketPath, temporary)) !== sha256(content)) {
      throw new Error(
        'SDD_VERIFY_ATTEMPT_UNSAFE: installed ticket is not the owned temporary file'
      );
    }
    fsyncParent(ticketPath);
  } finally {
    if (!renamed) cleanupOwnedTemporary(temporary);
  }
}

/**
 * @purpose Serialize lifecycle mutations with the existing per-ticket Verify owner lock.
 * @invariant Read/prepare/write/ack share one lease; a stale edit rejects without a fake receipt.
 * @param root Repository root.
 * @param ticketPath Exact ticket path resolved before acquiring the lock; the operation rereads it.
 * @param operation Bounded transition; its replace callback checks expected bytes and atomically writes.
 * @param [runtime] Fault/race seams used by deterministic filesystem tests only.
 * @returns Operation result after releasing the owned lease; throws instead of acknowledging failure.
 */
export async function withSddTicketMutation<T>(
  root: string,
  ticketPath: string,
  operation: (replace: (expected: string, next: string) => void) => T | Promise<T>,
  runtime?: {
    heartbeatMs?: number;
    beforeRename?: (ticketPath: string, temporaryPath: string) => void;
    afterValidation?: () => void;
  }
): Promise<T> {
  return withMutationLease(root, ticketPath, operation, runtime, 'ticket');
}

/**
 * @purpose Serialize replan claim-check/write operations across tickets, then share the Verify ticket lease.
 * @invariant This covers CLI replan operations, not arbitrary editors or other authoring commands.
 * @param root Git worktree root.
 * @param ticketPath Selected canonical ticket, reread by the operation after both leases are held.
 * @param operation Bounded transition using the expected-content replacement callback.
 * @returns Result only after both owned leases have been released.
 */
export async function withSddReplanMutation<T>(
  root: string,
  ticketPath: string,
  operation: (replace: (expected: string, next: string) => void) => T | Promise<T>
): Promise<T> {
  return withMutationLease(
    root,
    ticketPath,
    (_replace, assertCorpusOwner) =>
      withSddTicketMutation(root, ticketPath, operation, {
        afterValidation: assertCorpusOwner,
      }),
    undefined,
    'replan'
  );
}

/** @purpose Common owned lease lifecycle; domain separates global claim checks from ticket writers. */
async function withMutationLease<T>(
  root: string,
  ticketPath: string,
  operation: (
    replace: (expected: string, next: string) => void,
    assertLease: () => void
  ) => T | Promise<T>,
  runtime: Parameters<typeof withSddTicketMutation>[3],
  domain: 'ticket' | 'replan'
): Promise<T> {
  const lock = acquireLock(root, ticketPath, `mutation-${randomUUID()}`, undefined, domain);
  const assertOwner = () => {
    if (readOwner(lock.ownerPath).token !== lock.owner.token)
      throw new Error('SDD_VERIFY_ATTEMPT_LOCK_LOST');
  };
  let heartbeatFailure: unknown;
  const heartbeat = setInterval(() => {
    try {
      updateOwner(lock.ownerPath, lock.owner);
    } catch (cause) {
      heartbeatFailure = cause;
    }
  }, runtime?.heartbeatMs ?? HEARTBEAT_MS);
  heartbeat.unref();
  const assertLease = () => {
    if (heartbeatFailure) throw heartbeatFailure;
    assertOwner();
  };
  try {
    const result = await operation((expected, next) => {
      assertLease();
      writeTicketAtomically(root, ticketPath, next, runtime?.beforeRename, expected, () => {
        runtime?.afterValidation?.();
        assertOwner();
      });
    }, assertLease);
    if (heartbeatFailure) throw heartbeatFailure;
    assertOwner();
    return result;
  } finally {
    clearInterval(heartbeat);
    const releaseMutation = acquireOwnerMutation(lock.directory);
    try {
      const current = readOwner(lock.ownerPath);
      if (current.token === lock.owner.token) fs.rmSync(lock.directory, { recursive: true });
    } finally {
      releaseMutation();
    }
  }
}

function insertRecord(ticket: string, record: AttemptRecord): string {
  const close = '<!--/SECTION:EXECUTION_LOG-->';
  const index = ticket.indexOf(close);
  if (index === -1 || ticket.indexOf(close, index + close.length) !== -1) {
    throw new Error('SDD_VERIFY_ATTEMPT_TARGET_INVALID: ticket must contain one EXECUTION_LOG');
  }
  const prefix = ticket.slice(0, index).replace(/\s*$/, '\n');
  return `${prefix}${entryBlock(record)}\n${ticket.slice(index)}`;
}

function replaceRecord(ticket: string, record: AttemptRecord): string {
  const begin = `<!--SDD_VERIFY_ATTEMPT:${record.runId}:BEGIN-->`;
  const end = `<!--SDD_VERIFY_ATTEMPT:${record.runId}:END-->`;
  const start = ticket.indexOf(begin);
  const finish = ticket.indexOf(end, start);
  if (start === -1 || finish === -1 || ticket.indexOf(begin, start + begin.length) !== -1) {
    throw new Error(`SDD_VERIFY_ATTEMPT_TARGET_INVALID: attempt ${record.runId} is not unique`);
  }
  return `${ticket.slice(0, start)}${entryBlock(record)}${ticket.slice(finish + end.length)}`;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function readOwner(ownerPath: string): LockOwner {
  const value = JSON.parse(fs.readFileSync(ownerPath, 'utf8')) as LockOwner;
  if (
    value.schema !== LOCK_SCHEMA ||
    typeof value.runId !== 'string' ||
    typeof value.token !== 'string' ||
    typeof value.hostname !== 'string' ||
    !Number.isInteger(value.pid) ||
    Number.isNaN(Date.parse(value.heartbeatAt))
  ) {
    throw new Error('SDD_VERIFY_ATTEMPT_LOCK_CORRUPT: invalid lock owner');
  }
  return value;
}

function acquireOwnerMutation(directory: string): () => void {
  const mutation = path.join(directory, '.owner-mutation');
  try {
    fs.mkdirSync(mutation);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error('SDD_VERIFY_ATTEMPT_ACTIVE: lock owner is being updated');
    }
    throw cause;
  }
  const captured = fs.lstatSync(mutation);
  return () => {
    try {
      if (sameEntry(captured, fs.lstatSync(mutation))) {
        fs.rmSync(mutation, { recursive: true, force: true });
      }
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause;
    }
  };
}

function writeOwnerAtomically(
  ownerPath: string,
  owner: LockOwner,
  expected: LockOwner,
  beforeOwnerRename?: (temporaryPath: string) => void
): void {
  const captured = fs.lstatSync(ownerPath);
  const temporary = createOwnedTemporary(
    ownerPath,
    'owner',
    `${canonical(owner)}\n`,
    captured.mode
  );
  let renamed = false;
  try {
    beforeOwnerRename?.(temporary.absolute);
    const temporaryIssue = ownedTemporaryIssue(temporary);
    if (temporaryIssue !== null) {
      throw new Error(`SDD_VERIFY_ATTEMPT_LOCK_LOST: ${temporaryIssue}`);
    }
    const currentEntry = fs.lstatSync(ownerPath);
    const current = readOwner(ownerPath);
    if (!sameEntry(captured, currentEntry) || canonical(current) !== canonical(expected)) {
      throw new Error('SDD_VERIFY_ATTEMPT_LOCK_LOST');
    }
    fs.renameSync(temporary.absolute, ownerPath);
    renamed = true;
    const installed = JSON.parse(readOwnedInstalled(ownerPath, temporary).toString('utf8'));
    if (canonical(installed) !== canonical(owner)) {
      throw new Error('SDD_VERIFY_ATTEMPT_LOCK_LOST: installed owner identity changed');
    }
    fsyncParent(ownerPath);
  } finally {
    if (!renamed) cleanupOwnedTemporary(temporary);
  }
}

/**
 * @purpose Resolve the physical Git worktree for a lifecycle call, including calls from nested directories.
 * @param root Existing caller directory, which may be below the Git worktree root.
 * @returns Physical worktree root, or null only for an uninitialized repository; other failures throw.
 */
export function resolveSddTicketWorktreeRoot(root: string): string | null {
  try {
    return fs.realpathSync(
      execFileSync('git', ['-C', root, 'rev-parse', '--show-toplevel'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim()
    );
  } catch (cause) {
    const failure = cause as { stderr?: Buffer; status?: number };
    if (failure.status === 128 && /not a git repository/.test(String(failure.stderr))) return null;
    throw cause;
  }
}

function acquireLock(
  root: string,
  ticketPath: string,
  runId: string,
  beforeStaleOwnerRecheck?: () => void,
  domain: 'ticket' | 'replan' = 'ticket'
): {
  readonly directory: string;
  readonly ownerPath: string;
  readonly owner: LockOwner;
} {
  const worktree = resolveSddTicketWorktreeRoot(root);
  if (!worktree)
    throw new Error('SDD_VERIFY_ATTEMPT_GIT_REQUIRED: initialize the repository first');
  const physicalRoot = fs.realpathSync(root);
  let relativeTicket = path.relative(root, ticketPath);
  if (relativeTicket === '..' || relativeTicket.startsWith(`..${path.sep}`))
    relativeTicket = path.relative(physicalRoot, ticketPath);
  const requested = proveRepoFile(physicalRoot, relativeTicket);
  if (!requested.ok) throw new Error(`SDD_VERIFY_ATTEMPT_TARGET_INVALID: ${requested.detail}`);
  const ticket = proveRepoFile(worktree, path.relative(worktree, requested.identity.absolute));
  if (!ticket.ok) throw new Error(`SDD_VERIFY_ATTEMPT_TARGET_INVALID: ${ticket.detail}`);
  const gitPath = execFileSync(
    'git',
    ['-C', worktree, 'rev-parse', '--git-path', 'gennady/sdd-attempts'],
    {
      encoding: 'utf8',
    }
  ).trim();
  const parent = path.resolve(worktree, gitPath);
  fs.mkdirSync(parent, { recursive: true });
  const directory = path.join(
    parent,
    domain === 'replan' ? 'replan-corpus' : sha256(ticket.identity.relative).slice(7)
  );
  const ownerPath = path.join(directory, 'owner.json');
  try {
    fs.mkdirSync(directory);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause;
    const captured = fs.lstatSync(directory);
    const releaseMutation = acquireOwnerMutation(directory);
    try {
      const ownerEntry = fs.lstatSync(ownerPath);
      const owner = readOwner(ownerPath);
      const age = Date.now() - Date.parse(owner.heartbeatAt);
      const live = owner.hostname === os.hostname() ? pidAlive(owner.pid) : age <= LOCK_STALE_MS;
      if (live)
        throw new Error(`SDD_VERIFY_ATTEMPT_ACTIVE: run ${owner.runId} still owns this ticket`);
      beforeStaleOwnerRecheck?.();
      const currentEntry = fs.lstatSync(ownerPath);
      const current = readOwner(ownerPath);
      const currentAge = Date.now() - Date.parse(current.heartbeatAt);
      const currentLive =
        current.hostname === os.hostname() ? pidAlive(current.pid) : currentAge <= LOCK_STALE_MS;
      if (
        !sameEntry(captured, fs.lstatSync(directory)) ||
        !sameEntry(ownerEntry, currentEntry) ||
        canonical(current) !== canonical(owner) ||
        currentLive
      ) {
        throw new Error('SDD_VERIFY_ATTEMPT_ACTIVE: lock identity changed during recovery');
      }
      fs.rmSync(directory, { recursive: true });
    } finally {
      releaseMutation();
    }
    fs.mkdirSync(directory);
  }
  const owner: LockOwner = {
    schema: LOCK_SCHEMA,
    runId,
    token: randomUUID(),
    hostname: os.hostname(),
    pid: process.pid,
    heartbeatAt: new Date().toISOString(),
  };
  const createdDirectory = fs.lstatSync(directory);
  try {
    fs.writeFileSync(ownerPath, `${canonical(owner)}\n`, { flag: 'wx' });
  } catch (cause) {
    try {
      if (sameEntry(createdDirectory, fs.lstatSync(directory))) {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    } catch {
      // Never remove a substituted lock directory while cleaning an incomplete acquisition.
    }
    throw cause;
  }
  return { directory, ownerPath, owner };
}

function updateOwner(
  ownerPath: string,
  owner: LockOwner,
  beforeOwnerRename?: (temporaryPath: string) => void
): void {
  const releaseMutation = acquireOwnerMutation(path.dirname(ownerPath));
  try {
    const current = readOwner(ownerPath);
    if (current.token !== owner.token) throw new Error('SDD_VERIFY_ATTEMPT_LOCK_LOST');
    writeOwnerAtomically(
      ownerPath,
      { ...owner, heartbeatAt: new Date().toISOString() },
      current,
      beforeOwnerRename
    );
  } finally {
    releaseMutation();
  }
}

function terminalRecord(
  root: string,
  ticketPath: string,
  running: AttemptRecord,
  outcome: SddAttemptOutcome
): AttemptRecord {
  const report = outcome.report;
  let state = terminalState(outcome);
  const scalarIssue = report === undefined ? null : reportScalarIssue(report);
  if (scalarIssue !== null) state = 'VIOLATION';
  const results = scalarIssue === null ? (report?.results ?? []) : [];
  const latest = new Map<string, VerifyStepResult>();
  for (const result of results) latest.set(result.stepId, result);
  const ordered = (report?.plan.steps ?? [])
    .map((step) => latest.get(step.id))
    .filter((item): item is VerifyStepResult => item !== undefined);
  const policyByStep = new Map(
    (report?.plan.steps ?? []).map((step) => [step.id, step.testStats] as const)
  );
  const malformedStats = ordered.some((result) => {
    const stats = result.testStats;
    const policy = policyByStep.get(result.stepId);
    const malformed =
      stats !== undefined &&
      (!Number.isInteger(stats.executed) ||
        !Number.isInteger(stats.passed) ||
        !Number.isInteger(stats.failed) ||
        !Number.isInteger(stats.skipped) ||
        stats.executed < 0 ||
        stats.passed < 0 ||
        stats.failed < 0 ||
        stats.skipped < 0 ||
        stats.passed + stats.failed + stats.skipped !== stats.executed ||
        stats.protocol.trim() === '' ||
        stats.runner.trim() === '' ||
        stats.source.trim() === '' ||
        policy === undefined ||
        policy.policy === 'none' ||
        stats.policy !== policy.policy ||
        stats.protocol !== policy.protocol ||
        stats.runner !== policy.runner);
    return (
      (policy?.policy === 'required' && result.process !== undefined && stats === undefined) ||
      malformed
    );
  });
  if (malformedStats) state = 'VIOLATION';
  // Preserve every actual attempt, including a failure followed by a repair/recheck.
  // The latest result still determines per-step completion and test statistics above.
  const allProcesses = results.flatMap((result) => {
    if (result.process === undefined) return [];
    return [
      {
        stepId: result.stepId,
        status: result.status,
        exitCode: result.exitCode,
        durationMs: Date.parse(result.process.finishedAt) - Date.parse(result.process.startedAt),
        ...result.process,
      },
    ];
  });
  if (allProcesses.length > MAX_RECORDED_PROCESSES) state = 'VIOLATION';
  const processes = allProcesses.slice(0, MAX_RECORDED_PROCESSES);
  const allTestStats = ordered.flatMap((result) =>
    result.testStats === undefined ? [] : [{ stepId: result.stepId, ...result.testStats }]
  );
  if (allTestStats.length > MAX_RECORDED_PROCESSES) state = 'VIOLATION';
  const identity: AttemptIdentity =
    report === undefined
      ? running.identity
      : {
          headSha: scalarIssue === null ? report.context.headSha : running.identity.headSha,
          worktreeDigest:
            running.mode === 'recheck'
              ? currentSddRecheckWorktreeDigest(root, ticketPath, running.sddPhase)
              : currentSddPhaseWorktreeDigest(root, ticketPath, running.sddPhase),
          scopeDigest: sha256(canonical(report.context.request.scope)),
          planDigest: sha256(canonical(report.plan)),
          configDigest: sha256(
            canonical({ plugins: report.context.plugins, readiness: report.readiness })
          ),
          rulesDigest: scalarIssue === null ? report.rules.digest : sha256(canonical(report.rules)),
        };
  if (
    report !== undefined &&
    running.identity.headSha !== null &&
    report.context.headSha !== running.identity.headSha
  ) {
    state = 'VIOLATION';
  }
  if (state === 'PASS' && Object.values(identity).some((value) => value === null)) {
    throw new Error('SDD_VERIFY_ATTEMPT_INCOMPLETE: PASS requires complete freshness identity');
  }
  const finishedAt = new Date();
  const remoteTrustResolved =
    report?.plan.trust.level === 'remote-provider' &&
    report.remote !== undefined &&
    report.remote.sourceSha === report.context.headSha &&
    report.remote.pipelineSha === report.context.headSha &&
    report.remote.terminalState === 'REMOTE_SUCCESS' &&
    remoteSourceMatches(root, ticketPath, running.sddPhase, report.remote.sourceSha);
  return {
    ...running,
    ...(running.mode === 'recheck'
      ? { recheckTicketDigest: sha256(withoutAttemptJournal(fs.readFileSync(ticketPath))) }
      : {}),
    selector: scalarIssue === null ? (report?.plan.phase ?? running.selector) : running.selector,
    state,
    finishedAt: finishedAt.toISOString(),
    durationMs: Math.max(0, finishedAt.getTime() - Date.parse(running.startedAt)),
    steps: { completed: ordered.length, total: report?.plan.steps.length ?? 0 },
    testStats: allTestStats.slice(0, MAX_RECORDED_PROCESSES),
    processes,
    projection: {
      complete: scalarIssue === null && allProcesses.length <= MAX_RECORDED_PROCESSES,
      totalProcesses: allProcesses.length,
    },
    reportState: report === undefined ? 'pre-report' : 'complete',
    identity,
    trust:
      scalarIssue !== null
        ? { level: 'pending', source: 'unsafe-evidence-projection', resolved: false }
        : report === undefined
          ? { level: 'pending', source: 'pre-report', resolved: false }
          : report.plan.trust.level === 'local-runner'
            ? { level: 'local-runner', source: report.plan.trust.source, resolved: true }
            : remoteTrustResolved
              ? {
                  level: 'remote-provider',
                  source: report.plan.trust.source,
                  resolved: true,
                  provider: report.remote.provider,
                  exactSha: report.remote.sourceSha,
                  pipelineId: report.remote.pipelineId,
                }
              : { level: 'remote-provider', source: report.plan.trust.source, resolved: false },
  };
}

/** @purpose Create a pending attempt before any selected gate is allowed to execute. */
function runningRecord(
  root: string,
  ticketPath: string,
  sddPhase: string,
  runId: string,
  startedAt: string,
  mode?: 'recheck'
): AttemptRecord {
  return {
    schema: ATTEMPT_SCHEMA,
    runId,
    sddPhase,
    selector: null,
    state: 'RUNNING',
    startedAt,
    finishedAt: null,
    durationMs: null,
    steps: { completed: 0, total: 0 },
    testStats: [],
    processes: [],
    projection: { complete: true, totalProcesses: 0 },
    reportState: 'pending',
    identity: {
      headSha: headSha(root),
      worktreeDigest:
        mode === 'recheck'
          ? currentSddRecheckWorktreeDigest(root, ticketPath, sddPhase)
          : currentSddPhaseWorktreeDigest(root, ticketPath, sddPhase),
      scopeDigest: null,
      planDigest: null,
      configDigest: null,
      rulesDigest: null,
    },
    trust: { level: 'pending', source: 'planning', resolved: false },
  };
}

/**
 * @purpose Open and finish a same-ticket wave under one lease and atomic ticket writes.
 * @invariant No process may start before every RUNNING entry is durable; any non-passing member
 * makes every member non-PASS. Multi-ticket waves require a separate durable commit protocol.
 * @param input Same-ticket phase identities and shared execution callback.
 * @returns One terminal outcome per requested phase.
 */
export async function runWithSddAttemptJournalWave(input: {
  readonly root: string;
  readonly ticketPath: string;
  readonly phases: readonly string[];
  readonly expectedTicketContent?: string;
  readonly terminalIssue?: (phase: string) => string | null;
  readonly run: () => Promise<readonly SddAttemptOutcome[]>;
}): Promise<readonly SddAttemptOutcome[]> {
  if (input.phases.length === 0 || new Set(input.phases).size !== input.phases.length) {
    throw new Error('SDD_VERIFY_WAVE_INVALID: phases must be nonempty and unique');
  }
  for (const phase of input.phases) assertPersistedScalar(phase, 'sddPhase');
  const lock = acquireLock(input.root, input.ticketPath, randomUUID());
  let heartbeatFailure: Error | undefined;
  const heartbeat = setInterval(() => {
    try {
      updateOwner(lock.ownerPath, lock.owner);
    } catch (cause) {
      heartbeatFailure = cause instanceof Error ? cause : new Error(String(cause));
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();
  try {
    const observed = fs.readFileSync(input.ticketPath, 'utf8');
    if (input.expectedTicketContent !== undefined && observed !== input.expectedTicketContent)
      throw new Error('SDD_VERIFY_CONTEXT_STALE: ticket changed between preflight and lease');
    const startedAt = new Date().toISOString();
    const records = input.phases.map((phase) =>
      runningRecord(input.root, input.ticketPath, phase, randomUUID(), startedAt)
    );
    recoverBeforeAttempt(input.root);
    let pending = observed;
    for (const stale of parseRecords(pending).filter((record) => record.state === 'RUNNING')) {
      pending = replaceRecord(pending, {
        ...stale,
        state: 'INTERRUPTED',
        finishedAt: startedAt,
        durationMs: Math.max(0, Date.parse(startedAt) - Date.parse(stale.startedAt)),
        reportState: 'pre-report',
        trust: { level: 'pending', source: 'orphan-recovery', resolved: false },
      });
    }
    for (const record of records) pending = insertRecord(pending, record);
    writeTicketAtomically(input.root, input.ticketPath, pending, undefined, observed, () => {
      if (heartbeatFailure !== undefined || readOwner(lock.ownerPath).token !== lock.owner.token)
        throw new Error('SDD_VERIFY_ATTEMPT_LOCK_LOST');
    });
    let outcomes: readonly SddAttemptOutcome[];
    try {
      outcomes = await input.run();
      if (outcomes.length !== records.length)
        throw new Error('wave outcome count does not match phase count');
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      outcomes = records.map(() => ({
        exitCode: 1,
        stdout: '',
        stderr: `[sdd-verify] wave runner failed: ${detail}\n`,
      }));
    }
    const terminalTicket = fs.readFileSync(input.ticketPath, 'utf8');
    const contextDrift = pending !== terminalTicket;
    if (contextDrift)
      throw new Error(
        'SDD_VERIFY_CONTEXT_STALE: ticket changed during wave; competing bytes were preserved'
      );
    const ownerLost =
      heartbeatFailure !== undefined || readOwner(lock.ownerPath).token !== lock.owner.token;
    const issues = records.map((record) => {
      try {
        return input.terminalIssue?.(record.sddPhase) ?? null;
      } catch (cause) {
        return cause instanceof Error ? cause.message : String(cause);
      }
    });
    const rawFinished = records.map((record, index) =>
      terminalRecord(input.root, input.ticketPath, record, outcomes[index]!)
    );
    const counts = new Map<string, number>();
    for (const record of rawFinished)
      for (const process of record.processes)
        counts.set(process.identity, (counts.get(process.identity) ?? 0) + 1);
    const finished = rawFinished.map((record) => ({
      ...record,
      processes: record.processes.map((process) =>
        (counts.get(process.identity) ?? 0) > 1
          ? { ...process, sharedWaveId: lock.owner.runId }
          : process
      ),
    }));
    const drift = finished.some(
      (record, index) => record.identity.worktreeDigest !== records[index]!.identity.worktreeDigest
    );
    const invalid =
      contextDrift ||
      ownerLost ||
      drift ||
      issues.some((issue) => issue !== null) ||
      finished.some(
        (record, index) =>
          record.state !== 'PASS' || !record.trust.resolved || outcomes[index]!.exitCode !== 0
      );
    let outputTicket = terminalTicket;
    for (const record of finished) {
      const terminal =
        invalid && record.state === 'PASS'
          ? {
              ...record,
              state: 'VIOLATION' as const,
              trust: { level: 'pending' as const, source: 'wave-incomplete', resolved: false },
            }
          : record;
      outputTicket = replaceRecord(outputTicket, terminal);
    }
    if (heartbeatFailure !== undefined || readOwner(lock.ownerPath).token !== lock.owner.token)
      throw new Error('SDD_VERIFY_ATTEMPT_LOCK_LOST');
    writeTicketAtomically(
      input.root,
      input.ticketPath,
      outputTicket,
      undefined,
      terminalTicket,
      (temporary) => {
        if (heartbeatFailure !== undefined || readOwner(lock.ownerPath).token !== lock.owner.token)
          throw new Error('SDD_VERIFY_ATTEMPT_LOCK_LOST');
        if (
          !invalid &&
          records.some(
            (record) =>
              currentSddPhaseWorktreeDigestInternal(
                input.root,
                input.ticketPath,
                record.sddPhase,
                temporary
              ) !== record.identity.worktreeDigest
          )
        )
          throw new Error('SDD_VERIFY_CONTEXT_STALE: wave inputs changed during finalization');
        if (heartbeatFailure !== undefined || readOwner(lock.ownerPath).token !== lock.owner.token)
          throw new Error('SDD_VERIFY_ATTEMPT_LOCK_LOST');
      },
      () => {
        if (heartbeatFailure !== undefined || readOwner(lock.ownerPath).token !== lock.owner.token)
          throw new Error('SDD_VERIFY_ATTEMPT_LOCK_LOST');
      }
    );
    return invalid
      ? outcomes.map((outcome) => ({ ...outcome, exitCode: outcome.exitCode || 1 }))
      : outcomes;
  } finally {
    clearInterval(heartbeat);
    try {
      const releaseMutation = acquireOwnerMutation(lock.directory);
      try {
        if (readOwner(lock.ownerPath).token === lock.owner.token)
          fs.rmSync(lock.directory, { recursive: true, force: true });
      } finally {
        releaseMutation();
      }
    } catch {
      /* A lost lease is retained for fail-closed recovery. */
    }
  }
}

/**
 * @purpose Serialize one SDD-owned Verify attempt while leaving the universal engine persistence-free.
 * @param input Exact validated task/log identity and callback that invokes the shared Verify engine.
 * @returns The callback outcome after the same journal entry reaches a terminal state.
 */
export async function runWithSddAttemptJournal(input: {
  readonly root: string;
  readonly ticketPath: string;
  readonly sddPhase: string;
  readonly mode?: 'recheck';
  /** @purpose Optional facade preflight bytes; a concurrent plan/log change must be reread, never executed from stale context. */
  readonly expectedTicketContent?: string;
  /** @purpose SDD-owned post-run consistency check under the lease, after any repair. Never changes the universal report. */
  readonly terminalIssue?: () => string | null;
  /** @internal Deterministic race seams used only by adversarial contract tests. */
  readonly runtime?: {
    readonly heartbeatMs?: number;
    readonly beforeStaleOwnerRecheck?: () => void;
    readonly beforeOwnerRename?: (temporaryPath: string) => void;
    readonly beforeTicketRename?: (ticketPath: string, temporaryPath: string) => void;
  };
  readonly run: (identity: AttemptIdentity) => Promise<SddAttemptOutcome>;
}): Promise<SddAttemptOutcome> {
  assertPersistedScalar(input.sddPhase, 'sddPhase');
  const runId = randomUUID();
  const lock = acquireLock(
    input.root,
    input.ticketPath,
    runId,
    input.runtime?.beforeStaleOwnerRecheck
  );
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  try {
    const startedAt = new Date().toISOString();
    const running = {
      ...runningRecord(input.root, input.ticketPath, input.sddPhase, runId, startedAt, input.mode),
      ...(input.mode === undefined ? {} : { mode: input.mode }),
    };
    let heartbeatFailure: Error | undefined;
    heartbeat = setInterval(() => {
      try {
        updateOwner(lock.ownerPath, lock.owner, input.runtime?.beforeOwnerRename);
      } catch (cause) {
        heartbeatFailure = cause instanceof Error ? cause : new Error(String(cause));
      }
    }, input.runtime?.heartbeatMs ?? HEARTBEAT_MS);
    heartbeat.unref();
    let ticket = fs.readFileSync(input.ticketPath, 'utf8');
    if (input.expectedTicketContent !== undefined && ticket !== input.expectedTicketContent)
      throw new Error(
        'SDD_VERIFY_CONTEXT_STALE: ticket changed between preflight and lease; reread sdd-task and retry before executing any gate'
      );
    recoverBeforeAttempt(input.root);
    const observedTicket = ticket;
    const stale = parseRecords(ticket).filter((record) => record.state === 'RUNNING');
    for (const record of stale) {
      ticket = replaceRecord(ticket, {
        ...record,
        state: 'INTERRUPTED',
        finishedAt: startedAt,
        durationMs: Math.max(0, Date.parse(startedAt) - Date.parse(record.startedAt)),
        reportState: 'pre-report',
        trust: { level: 'pending', source: 'orphan-recovery', resolved: false },
      });
    }
    ticket = insertRecord(ticket, running);
    writeTicketAtomically(
      input.root,
      input.ticketPath,
      ticket,
      input.runtime?.beforeTicketRename,
      observedTicket
    );
    let outcome: SddAttemptOutcome;
    let runnerFailure: Error | undefined;
    try {
      outcome = await input.run(running.identity);
    } catch (cause) {
      runnerFailure = cause instanceof Error ? cause : new Error(String(cause));
      outcome = {
        exitCode: 1,
        stdout: '',
        stderr: `[sdd-verify] ${runnerFailure.message}\n`,
      };
    }
    let terminalIssue: string | null = null;
    try {
      terminalIssue = outcome.exitCode === 0 ? (input.terminalIssue?.() ?? null) : null;
    } catch (cause) {
      terminalIssue = `SDD terminal consistency check failed: ${cause instanceof Error ? cause.message : String(cause)}`;
    }
    // Repairs may change source files, but never the task that selected these gates.
    // Capture once: the final expected-byte write also rejects a later competing edit.
    const terminalTicket = fs.readFileSync(input.ticketPath, 'utf8');
    if (input.mode === 'recheck' && terminalTicket !== ticket)
      throw new Error(
        'SDD_VERIFY_CONTEXT_STALE: ticket changed during recheck; competing bytes preserved'
      );
    const ticketContextDrift = !withoutAttemptJournal(Buffer.from(ticket)).equals(
      withoutAttemptJournal(Buffer.from(terminalTicket))
    );
    const finished = terminalRecord(input.root, input.ticketPath, running, outcome);
    const recheckDrift =
      input.mode === 'recheck' &&
      (finished.identity.worktreeDigest !== running.identity.worktreeDigest ||
        headSha(input.root) !== running.identity.headSha);
    const remoteTrustUnproven =
      outcome.report?.plan.trust.level === 'remote-provider' &&
      finished.state !== 'BLOCKED' &&
      !finished.trust.resolved;
    const terminal =
      heartbeatFailure === undefined &&
      runnerFailure === undefined &&
      !remoteTrustUnproven &&
      !ticketContextDrift &&
      !recheckDrift &&
      terminalIssue === null
        ? finished
        : {
            ...finished,
            state: 'VIOLATION' as const,
            trust: {
              level: 'pending' as const,
              source:
                heartbeatFailure?.message ??
                (terminalIssue === null ? undefined : 'sdd-coverage-invalid') ??
                (ticketContextDrift ? 'ticket-context-drift' : undefined) ??
                (recheckDrift ? 'recheck-input-drift' : undefined) ??
                (remoteTrustUnproven
                  ? 'remote-provider exact-SHA pipeline proof is incomplete'
                  : 'runner-exception'),
              resolved: false,
            },
          };
    writeTicketAtomically(
      input.root,
      input.ticketPath,
      replaceRecord(terminalTicket, terminal),
      input.runtime?.beforeTicketRename,
      terminalTicket,
      input.mode !== 'recheck'
        ? undefined
        : (temporary) => {
            if (
              heartbeatFailure !== undefined ||
              readOwner(lock.ownerPath).token !== lock.owner.token
            )
              throw new Error('SDD_VERIFY_ATTEMPT_LOCK_LOST');
            if (
              terminal.state === 'PASS' &&
              (currentSddPhaseWorktreeDigestInternal(
                input.root,
                input.ticketPath,
                input.sddPhase,
                temporary,
                true
              ) !== running.identity.worktreeDigest ||
                headSha(input.root) !== running.identity.headSha)
            )
              throw new Error(
                'SDD_VERIFY_CONTEXT_STALE: recheck inputs changed during finalization'
              );
          },
      input.mode !== 'recheck'
        ? undefined
        : () => {
            if (
              heartbeatFailure !== undefined ||
              readOwner(lock.ownerPath).token !== lock.owner.token
            )
              throw new Error('SDD_VERIFY_ATTEMPT_LOCK_LOST');
          }
    );
    if (terminal.state === 'VIOLATION' && (outcome.exitCode === 0 || terminalIssue !== null)) {
      return {
        ...outcome,
        exitCode: 1,
        ...(terminalIssue === null
          ? {}
          : {
              stdout: `${outcome.stdout}\nSDD PHASE VIOLATION: ownership consistency failed; the gate report alone is not phase completion.\n`,
            }),
        stderr: `${outcome.stderr}[sdd-verify] SDD_VERIFY_ATTEMPT_EVIDENCE_INVALID: ${terminalIssue ?? (ticketContextDrift ? 'task changed during verification; reread sdd-task and rerun the selected gates' : 'required runner evidence is incomplete')}\n`,
      };
    }
    return outcome;
  } finally {
    if (heartbeat !== undefined) clearInterval(heartbeat);
    try {
      const releaseMutation = acquireOwnerMutation(lock.directory);
      try {
        const current = readOwner(lock.ownerPath);
        if (current.token === lock.owner.token) fs.rmSync(lock.directory, { recursive: true });
      } finally {
        releaseMutation();
      }
    } catch {
      // A lost/corrupt lease is retained for fail-closed operator recovery.
    }
  }
}
