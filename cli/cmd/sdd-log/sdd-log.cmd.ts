// @file: SddLogCommand — append log events and atomically complete a verified phase.
// @spec: CLI-SDD-LOG
// @consumers: gennady.ts

import { relative, resolve, sep } from 'node:path';
import { realpathSync, readFileSync, lstatSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { logger } from '#logger';
import { parseArgs } from '../../../shared/common/parse-args.ts';
import { resolveAuditGroup } from '../../../shared/sdd/audit-group.ts';
import { getHeadRef } from '../../../shared/common/changed-files.ts';
import { sddCoverageIssue } from '../../../shared/sdd/coverage-repository.ts';
import {
  buildGroupReceipt,
  groupVerdictExpected,
  groupVerdictIssue,
  upsertGroupReceipt,
  type GroupReceiptKind,
} from '../../../shared/sdd/group-receipt.ts';
import {
  readScratchPayloadFile,
  type ScratchPayload,
} from '../../../shared/common/scratch-payload-file.ts';
import {
  extractHeadingSection,
  extractSection,
  findSectionBounds,
  collectHeadings,
} from '../../../shared/sdd/section.ts';
import { parsePhasesOverview } from '../../../shared/sdd/ticket.ts';
import {
  collectTicketCorpus,
  resolveTicketArg,
  resolutionLine,
} from '../../../shared/sdd/ticket-resolve.ts';
import { prepareTechnicalReplan } from '../../../shared/sdd/technical-replan.ts';
import {
  classifyToolGapAuditVerdict,
  hasToolGapMarkerToken,
  isGateRiskVerdict,
  readToolGapRegistry,
  TOOL_GAP_REGISTRY_FILE,
  type KnownToolGap,
} from '../../../shared/sdd/tool-gap.ts';
import { isSddEvidencePath } from '../../../shared/sdd/corpus-path.ts';
import { ticketFlowVersion } from '../../../shared/sdd/flow.ts';
import {
  proveRepoFile,
  readProvenRepoFile,
  writeProvenRepoFile,
} from '../../../shared/common/repo-file-identity.ts';
import { checkSpecAuthoringDraft, type Finding } from '../../../shared/sdd/check.ts';
import { normalizeSddToolFailure } from '../../../shared/sdd/tool-guidance.ts';
import {
  appendExecutionDecision,
  appendModuleLintExemptionDecision,
  autoCloseDeviationRecords,
  setDeviationVerdict,
  type DeviationVerdict,
} from '../../../shared/sdd/deviation.ts';
import type { DeviationLogTarget } from '../../../shared/sdd/types/deviation-log-target.type.ts';
import {
  resolveSddTicketWorktreeRoot,
  withSddTicketMutation,
  withSddReplanMutation,
  validateCurrentSddPhaseAttempt,
} from '../../../shared/sdd/verify/sdd-attempt-journal.ts';
import {
  ambiguousIdError,
  appendToBlockerTrail,
  authoringCompletionError,
  badInvocation,
  buildBlockerBlock,
  buildCloseBlock,
  buildEventLine,
  buildHandoffLine,
  buildPhaseHeader,
  buildResolvedLine,
  buildRoundHeader,
  closeCurrentRound,
  completePhase,
  completeSpecAuthoring,
  fileError,
  findPhaseBlockBounds,
  groupReceiptError,
  hasPlaceholder,
  isCompleteHandoffPayload,
  isCurrentRoundClosed,
  isValidRoundReason,
  missingFlag,
  nextRoundNumber,
  noActiveBlockerError,
  noLogSection,
  oldestActiveBlockerRound,
  phaseNotOpenError,
  payloadFileError,
  phaseCompletionError,
  placeholderError,
  roundCloseError,
  roundClosedError,
  setMetaStatus,
  unknownIdError,
  type LogOutcome,
} from './sdd-log.types.ts';

const LOG_SECTION = 'EXECUTION_LOG';
const MODES = [
  'round',
  'line',
  'close',
  'phase',
  'handoff',
  'blocker',
  'resolved',
  'complete',
  'authoring-complete',
  'audit-receipt',
  'review-receipt',
  'deviation-verdict',
  'deviation-auto-close',
  'decision',
  'replan',
] as const;
/** @purpose Shape precondition for a verdict token: one single line of at most 120 characters. */
const GROUP_VERDICT_SHAPE_RE = /^[^\r\n]{1,120}$/;
const PHASE_ID_RE = /^P[0-9]+$/;
const AXIOM_ID_RE = /^AX_[A-Z0-9_]+$/;

/**
 * @purpose Resolve the one canonical Decision Log owner a writable artifact path carries.
 * @param path Repo-relative artifact path.
 * @param content Full artifact markdown.
 * @returns Ticket anchors, module anchors or the heading-based tasks index.
 */
function deviationLogTarget(path: string, content: string): DeviationLogTarget {
  const parts = path.split('/');
  const index =
    path === 'specs/3-tasks.md' ||
    (parts[0] === 'specs' && parts.length >= 3 && parts.at(-1) === `${parts.at(-2)}.3-tasks.md`);
  if (index) return 'tasks-index';
  return path.endsWith('.spec.md') && content.includes('<!--SECTION:MODULE_VISION-->')
    ? 'module'
    : 'ticket';
}

type BlockerPayload = { reason: string; axiom: string; unblock: string };
const LOG_ARGUMENTS = {
  plan: { aliases: ['plan'], takesValue: false },
  axiom: { aliases: ['axiom'], takesValue: true },
  unblock: { aliases: ['unblock'], takesValue: true },
  phase: { aliases: ['phase'], takesValue: true },
  contentFile: { aliases: ['content-file'], takesValue: true },
  payloadFile: { aliases: ['payload-file'], takesValue: true },
};

function oneFlag(value: unknown, name: string): string | undefined | LogOutcome {
  if (Array.isArray(value)) return badInvocation(`--${name} must appear exactly once`);
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return badInvocation(`--${name} needs a value`);
  return value;
}

function parseBlockerPayload(content: string): BlockerPayload | { error: LogOutcome } {
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch {
    return { error: payloadFileError('blocker payload must be valid JSON') };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: payloadFileError('blocker payload must be one JSON object') };
  }
  const record = raw as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  if (keys.join(',') !== 'axiom,reason,unblock') {
    return {
      error: payloadFileError('blocker payload keys must be exactly: reason, axiom, unblock'),
    };
  }
  if (
    typeof record.reason !== 'string' ||
    record.reason.trim() === '' ||
    /[\r\n]/.test(record.reason) ||
    typeof record.axiom !== 'string' ||
    !AXIOM_ID_RE.test(record.axiom) ||
    typeof record.unblock !== 'string' ||
    record.unblock.trim() === '' ||
    /[\r\n]/.test(record.unblock)
  ) {
    return {
      error: payloadFileError(
        'blocker reason/unblock must be non-empty single-line strings and axiom must match AX_[A-Z0-9_]+'
      ),
    };
  }
  return { reason: record.reason, axiom: record.axiom, unblock: record.unblock };
}

/**
 * @purpose Append an Execution Log event, or atomically complete one verified phase across its
 *   current-Round skeleton and Phases Overview row.
 * @param rawArgs Raw command-line arguments (process.argv).
 * @param now Clock injected for deterministic timestamps (the CLI tail passes the real now).
 * @param [projectRoot] Canonical ticket-resolution root; defaults to cwd.
 * @param [checkAuthoring] Spec-draft validator injected only for deterministic command tests.
 * @returns LogOutcome — echo of the appended lines on success, else an actionable failure.
 */
async function runCommand(
  rawArgs: string[],
  now: Date,
  projectRoot = resolve('.'),
  checkAuthoring: (file: string, content: string) => Finding[] = checkSpecAuthoringDraft,
  replaceTicket?: (expected: string, next: string) => void
): Promise<LogOutcome> {
  let args;
  try {
    args = parseArgs(rawArgs, LOG_ARGUMENTS, { strict: true });
  } catch (cause) {
    return badInvocation((cause as Error).message);
  }
  const positional = (args._ as string[]).filter(
    (a: string) => typeof a === 'string' && a !== 'sdd-log'
  );

  const ticket = positional[0];
  const mode = positional[1] as (typeof MODES)[number] | undefined;
  if (
    args.plan !== undefined &&
    (args.plan !== true || mode !== 'complete' || !rawArgs.includes('--plan'))
  )
    return badInvocation('--plan applies once to complete only');
  if (!ticket) return badInvocation('missing <ticket>');
  if (!mode || !MODES.includes(mode)) {
    return badInvocation(`unknown mode "${mode ?? ''}" — use ${MODES.join(' | ')}`);
  }
  const moduleDecision = mode === 'decision' && ticket.endsWith('.spec.md');
  const root = resolve(projectRoot);
  if (isSddEvidencePath(relative(root, resolve(root, ticket)))) {
    return fileError(
      'Historical SDD evidence is read-only migration/inspection context, not lifecycle authority.'
    );
  }
  const inlinePayload = positional.slice(mode === 'phase' ? 3 : 2).join(' ');
  const contentFile = oneFlag(args.contentFile, 'content-file');
  if (typeof contentFile === 'object') return contentFile;
  const blockerFile = oneFlag(args.payloadFile, 'payload-file');
  if (typeof blockerFile === 'object') return blockerFile;
  const axiomFlag = oneFlag(args.axiom, 'axiom');
  if (typeof axiomFlag === 'object') return axiomFlag;
  const unblockFlag = oneFlag(args.unblock, 'unblock');
  if (typeof unblockFlag === 'object') return unblockFlag;
  const phaseFlagValue = oneFlag(args.phase, 'phase');
  if (typeof phaseFlagValue === 'object') return phaseFlagValue;

  if (contentFile && blockerFile) {
    return badInvocation('--content-file and --payload-file are mutually exclusive');
  }
  if (blockerFile && mode !== 'blocker' && mode !== 'decision' && mode !== 'replan') {
    return badInvocation('--payload-file applies only to blocker, decision or replan mode');
  }
  if (
    (mode === 'decision' || mode === 'replan') &&
    (!blockerFile || contentFile || positional.length !== 2)
  )
    return badInvocation(
      moduleDecision
        ? 'module decision requires only --payload-file .claude/tmp/<name>.json (no --phase)'
        : `${mode} requires only --payload-file .claude/tmp/<name>.json and --phase P<digits>`
    );
  if (mode !== 'blocker' && (axiomFlag || unblockFlag)) {
    return badInvocation('--axiom and --unblock apply only to blocker mode');
  }
  if (contentFile && (mode === 'close' || mode === 'blocker' || mode === 'authoring-complete')) {
    return badInvocation(`--content-file does not apply to mode "${mode}"`);
  }
  if (contentFile && inlinePayload.trim() !== '') {
    return badInvocation('inline content and --content-file are mutually exclusive');
  }
  if (mode === 'close' && inlinePayload.trim() !== '') {
    return badInvocation('close mode takes no content');
  }
  if (mode === 'authoring-complete' && inlinePayload.trim() !== '') {
    return badInvocation('authoring-complete mode takes no content');
  }

  let scratch: ScratchPayload | undefined;
  let payload = inlinePayload;
  if (contentFile || blockerFile) {
    const read = readScratchPayloadFile(root, contentFile ?? blockerFile ?? '');
    if (!read.ok) return payloadFileError(read.detail);
    scratch = read.payload;
    if (contentFile) payload = scratch.content;
  }

  if (
    (mode === 'round' ||
      mode === 'line' ||
      mode === 'handoff' ||
      mode === 'blocker' ||
      mode === 'resolved' ||
      mode === 'complete') &&
    payload.trim() === '' &&
    !blockerFile
  ) {
    return badInvocation(`mode "${mode}" needs content`);
  }
  if (mode === 'blocker') {
    if (blockerFile && (inlinePayload.trim() !== '' || axiomFlag || unblockFlag)) {
      return badInvocation('blocker --payload-file cannot be combined with inline fields');
    }
    if (!blockerFile && !axiomFlag) return missingFlag('missing --axiom <AX_NAME>');
    if (!blockerFile && !unblockFlag) return missingFlag('missing --unblock "<action>"');
    if (!blockerFile && !AXIOM_ID_RE.test(axiomFlag ?? '')) {
      return badInvocation('--axiom must match AX_[A-Z0-9_]+');
    }
  }
  // #region START_PHASE_FLAG — invariant: --phase only makes sense on a mode that logs INTO an
  // already-open phase block; round/close are ticket-wide events, and `phase` mode already takes
  // the phase id as its own positional.
  const phaseFlag = phaseFlagValue;
  if (mode === 'complete' && phaseFlag === undefined) {
    return badInvocation('mode "complete" requires --phase <PhaseID>');
  }
  if (
    (mode === 'blocker' ||
      mode === 'resolved' ||
      (mode === 'decision' && !moduleDecision) ||
      mode === 'replan') &&
    phaseFlag === undefined
  ) {
    return missingFlag(
      `mode "${mode}" requires --phase <PhaseID> so the blocker lifecycle stays phase-owned`
    );
  }
  if (moduleDecision && phaseFlag !== undefined)
    return badInvocation('module decision has no --phase; use its canonical module Decision Log');
  if (phaseFlag !== undefined) {
    if (
      mode !== 'line' &&
      mode !== 'handoff' &&
      mode !== 'blocker' &&
      mode !== 'resolved' &&
      mode !== 'decision' &&
      mode !== 'replan' &&
      mode !== 'complete'
    ) {
      return badInvocation(
        `--phase only applies to line | handoff | blocker | resolved | complete | decision | replan (not "${mode}")`
      );
    }
    if (hasPlaceholder(phaseFlag)) return placeholderError(phaseFlag);
    if (!PHASE_ID_RE.test(phaseFlag)) return badInvocation('--phase must match P<digits>');
  }
  // #endregion END_PHASE_FLAG

  // #region START_AUTHORING_COMPLETE — invariant: a clean authoring check, next Decision Log id,
  // and durable receipt are all proved before one identity-preserving replacement write.
  if (mode === 'authoring-complete') {
    const proven = proveRepoFile(root, ticket);
    if (!proven.ok) return fileError(`${ticket} (${proven.detail})`);
    if (ticketFlowVersion(proven.identity.absolute, root) === 'v1') {
      return fileError(
        'Legacy V1 scope is read-only migration input; run npx gennady sdd-migrate bootstrap . and complete V1→V2 migration before authoring receipts.'
      );
    }
    if (!proven.identity.relative.endsWith('.spec.md')) {
      return badInvocation('authoring-complete requires an exact *.spec.md path');
    }
    const observed = readProvenRepoFile(proven.identity);
    if (!observed.ok) return fileError(`${ticket} (${observed.detail})`);
    const findings = checkAuthoring(proven.identity.relative, observed.content);
    if (findings.length > 0) {
      const first = findings[0];
      return authoringCompletionError(
        `${findings.length} authoring hint(s) remain; first: ${first?.code ?? 'unknown'} — ${first?.message ?? 'unknown finding'}`
      );
    }
    const completed = completeSpecAuthoring(
      observed.content,
      proven.identity.relative,
      now.toISOString().slice(0, 10)
    );
    if (!completed.ok) return authoringCompletionError(completed.detail);
    const written = writeProvenRepoFile(proven.identity, completed.content);
    if (!written.ok) return fileError(`${ticket} (${written.detail})`);
    logger.debug(`[SddLogCommand#run] completed ${completed.kind} authoring in ${ticket}`);
    return {
      ok: true,
      text: `[sdd-log] ${completed.kind} authoring receipt:\n${completed.receipt}`,
    };
  }
  // #endregion END_AUTHORING_COMPLETE

  // #region START_GROUP_RECEIPT — invariant: the group-completion boundary (never close) re-resolves the group, refuses unless every member is DONE, and writes one CLI-owned durable fact on the owning spec
  if (mode === 'audit-receipt' || mode === 'review-receipt') {
    const kind: GroupReceiptKind = mode === 'audit-receipt' ? 'audit' : 'review';
    let verdict = inlinePayload.trim();
    const conclusion = contentFile ? payload.trim() : undefined;
    if (conclusion !== undefined) {
      try {
        const record: unknown = JSON.parse(conclusion);
        if (
          !Array.isArray(record) ||
          record.length !== 4 ||
          !record.every((v) => typeof v === 'string')
        )
          return groupReceiptError('Expected [kind,group,gitRef,verdict] from the reviewer.');
        verdict = record[3];
      } catch {
        return groupReceiptError('Malformed reviewer conclusion.');
      }
    } else {
      const config = resolve(root, 'gennady.yaml');
      const info = lstatSync(config, { throwIfNoEntry: false });
      if (
        info &&
        (!info.isFile() ||
          parseYaml(readFileSync(config, 'utf8'), { maxAliasCount: 10 })?.delivery
            ?.receiptSources === true)
      )
        return groupReceiptError(
          'Pass the reviewer terminal tuple with --content-file .claude/tmp/NAME. Inline verdicts are disabled.'
        );
    }
    if (verdict === '') return badInvocation(`mode "${mode}" requires a <verdict>`);
    if (hasPlaceholder(verdict)) return placeholderError(verdict);
    if (!GROUP_VERDICT_SHAPE_RE.test(verdict)) {
      return badInvocation(
        `verdict must be a single line of at most 120 characters — allowed: ${groupVerdictExpected(kind)}`
      );
    }
    // #region START_TOOL_GAP — validate the marker in ANY audit verdict; unknown/resolved/
    // malformed/residual stays operator-owned, review verdicts may not carry one, and a clean
    // PASS without a marker never reads the registry.
    let linkedToolGap: KnownToolGap | null = null;
    if (kind === 'review' && hasToolGapMarkerToken(verdict)) {
      return groupReceiptError(
        'a tool-gap marker applies only to audit-receipt: a code-review verdict cannot cite a known tool-gap (a review cannot be excused by the tool limitation). Record the review verdict without the marker.'
      );
    }
    if (kind === 'audit' && (isGateRiskVerdict(verdict) || hasToolGapMarkerToken(verdict))) {
      const registry = readToolGapRegistry(root);
      if (!registry.ok) {
        return groupReceiptError(
          `known tool-gap registry ${TOOL_GAP_REGISTRY_FILE}: ${registry.detail}`
        );
      }
      const classification = classifyToolGapAuditVerdict(verdict, registry.gaps);
      if (classification.kind === 'known') {
        linkedToolGap = classification.gap;
        verdict = classification.normalizedVerdict;
      } else if (classification.kind === 'unknown') {
        return groupReceiptError(
          `audit verdict cites tool-gap "${classification.gapId}" but ${TOOL_GAP_REGISTRY_FILE} does not register it. Unknown risk is an operator decision: either register the gap (id, title, status, tracking) or record the verdict without a tool-gap marker so the operator can acknowledge it.`
        );
      } else if (classification.kind === 'resolved') {
        return groupReceiptError(
          `audit verdict cites tool-gap "${classification.gapId}", but ${TOOL_GAP_REGISTRY_FILE} marks it resolved. A resolved capability gap cannot excuse a red gate; re-audit and record the real verdict, or reopen the gap if it is still open.`
        );
      } else if (classification.kind === 'malformed') {
        return groupReceiptError(
          `audit verdict has an unusable tool-gap marker: ${classification.detail}`
        );
      } else if (classification.kind === 'invalid-context') {
        return groupReceiptError(
          `audit verdict cannot carry a known tool-gap: ${classification.detail}`
        );
      } else if (classification.kind === 'residual-risk') {
        return groupReceiptError(
          `audit verdict is not a known-gap-only pass: ${classification.detail}`
        );
      }
    }
    // #endregion END_TOOL_GAP
    // #region START_VERDICT_TOKEN — terminal token after tool-gap normalization: PASS, PASS_RISK [note], reopened-Round-N; audit also PASS [tool-gap: <id>]
    const verdictIssue = groupVerdictIssue(verdict, kind);
    if (verdictIssue) {
      return badInvocation(
        `${verdictIssue} — allowed ${kind}-receipt verdicts: ${groupVerdictExpected(kind)}`
      );
    }
    // #endregion END_VERDICT_TOKEN
    const resolution = resolveAuditGroup(ticket, root);
    if (!resolution.ok) {
      const detail =
        resolution.reason === 'unknown-id'
          ? `unknown Task-ID ${resolution.id}`
          : resolution.reason === 'ambiguous-id'
            ? `ambiguous Task-ID ${resolution.id} matches ${resolution.matches.length} tickets`
            : resolution.reason === 'not-v2-ticket-name'
              ? `${ticket} is not a v2 ticket name`
              : resolution.reason === 'spec-missing'
                ? `owning spec is missing: ${relative(root, resolution.specPath)}`
                : resolution.reason === 'ticket-corpus-unreadable' ||
                    resolution.reason === 'path-invalid'
                  ? `${resolution.file}: ${resolution.detail}`
                  : `${ticket} is unreadable`;
      return groupReceiptError(detail);
    }
    const members = resolution.group.map((ref) => ({
      file: ref.file,
      content: resolution.ticketContents.get(resolve(ref.file)) ?? '',
    }));
    if (members.length === 0) return groupReceiptError('resolved group has no member tickets');
    // Measure the spec against the canonical root; resolveAuditGroup already realpath-normalized it.
    let canonicalRoot: string;
    try {
      canonicalRoot = realpathSync(resolve(root));
    } catch {
      canonicalRoot = resolve(root);
    }
    const specRel = relative(canonicalRoot, resolution.specPath);
    if (isSddEvidencePath(specRel) || ticketFlowVersion(resolution.specPath, root) === 'v1') {
      return groupReceiptError(
        'Legacy/historical scope is read-only migration input; complete V1→V2 migration before lifecycle receipts.'
      );
    }
    const groupId = specRel.split(sep).join('/');
    const gitRef = getHeadRef(root);
    if (
      conclusion !== undefined &&
      (gitRef === 'no-head' || conclusion !== JSON.stringify([kind, groupId, gitRef, verdict]))
    )
      return groupReceiptError(
        'Use the exact canonical reviewer tuple for this kind, group, HEAD and verdict. Refresh stale review.'
      );
    const built = buildGroupReceipt(kind, groupId, members, gitRef, verdict, now.toISOString());
    if (!built.ok) {
      return groupReceiptError(
        `group is not complete — these member ticket(s) are not [x] DONE: ${built.notDone.join(', ')}`
      );
    }
    const proven = proveRepoFile(root, specRel);
    if (!proven.ok) return groupReceiptError(`owning spec ${specRel} (${proven.detail})`);
    const observed = readProvenRepoFile(proven.identity);
    if (!observed.ok) return groupReceiptError(`owning spec ${specRel} (${observed.detail})`);
    if (kind === 'audit' && /^PASS(?:$|[_ :])/i.test(verdict)) {
      const coverageIssue = sddCoverageIssue(root, { kind: 'spec', id: groupId }, 'audit');
      if (coverageIssue) return groupReceiptError(coverageIssue);
    }
    if (conclusion !== undefined) built.receipt.conclusion = conclusion;
    const nextSpec = upsertGroupReceipt(observed.content, built.receipt);
    const written = writeProvenRepoFile(proven.identity, nextSpec);
    if (!written.ok) return groupReceiptError(`owning spec ${specRel} (${written.detail})`);
    const cleanup = scratch?.consume();
    if (cleanup) return fileError('Receipt recorded but scratch cleanup failed: ' + cleanup);
    logger.debug(`[SddLogCommand#run] recorded ${kind} receipt on ${specRel}`);
    return {
      ok: true,
      text: [
        `[sdd-log] ${kind} receipt recorded on ${specRel}:`,
        `  group: ${groupId} (${members.length} DONE ticket(s))`,
        `  verdict: ${verdict}`,
        `  git-ref: ${gitRef}`,
        ...(linkedToolGap
          ? [
              `  tool-gap: ${linkedToolGap.id} (known, ${linkedToolGap.status}) — ${linkedToolGap.title}`,
              `  tracking: ${linkedToolGap.tracking}`,
              '  operator signature not required: a registered known tool-gap is a tool fact, recorded as an explicit PASS link',
            ]
          : []),
      ].join('\n'),
    };
  }
  // #endregion END_GROUP_RECEIPT

  // #region START_READ — invariant: path or Task-ID (AX_TASK_RESOLUTION) → resolved path + content
  const resolved = resolveTicketArg(ticket, root, 'execution');
  if (!resolved.ok) {
    if (resolved.reason === 'unreadable') return fileError(ticket);
    if (resolved.reason === 'unsafe-path' || resolved.reason === 'unsafe-corpus') {
      return fileError(`${ticket} (${resolved.detail})`);
    }
    if (resolved.reason === 'unknown-id') return unknownIdError(ticket, resolved.refs);
    if (resolved.reason === 'ambiguous-id') return ambiguousIdError(ticket, resolved.matches, root);
    return fileError(ticket);
  }
  const abs = resolved.path;
  const content = resolved.content;
  const idBanner =
    resolved.resolvedFrom === 'id'
      ? resolutionLine('sdd-log', resolved.id, resolved.path, root)
      : null;
  // Every subsequent diagnostic names the real, resolved path — copy-pasteable even when the
  // caller passed a bare Task-ID.
  const displayPath = resolved.resolvedFrom === 'id' ? relative(root, abs) || abs : ticket;
  // #endregion END_READ

  // #region START_DEVIATION_AUTO_CLOSE — invariant: only explicit deterministic markers authorise
  // a write; superseded/obsolete/technical pending records are closed without any operator verdict.
  if (mode === 'deviation-auto-close') {
    if (
      contentFile ||
      blockerFile ||
      phaseFlagValue ||
      axiomFlag ||
      unblockFlag ||
      positional.length !== 2
    ) {
      return badInvocation('deviation-auto-close accepts only <ticket>');
    }
    const path = resolved.identity.relative.split(sep).join('/');
    const autoClosed = autoCloseDeviationRecords(content, deviationLogTarget(path, content));
    if (!autoClosed.ok) return badInvocation(autoClosed.detail);
    if (autoClosed.closed.length === 0 && autoClosed.skipped.length === 0) {
      return {
        ok: true,
        text: `[sdd-log] no auto-closable deviations in ${displayPath} (no pending record carries an explicit technical/superseded/obsolete marker); no operator verdict is needed for such records.`,
      };
    }
    if (autoClosed.closed.length > 0) {
      const written = writeProvenRepoFile(resolved.identity, autoClosed.content);
      if (!written.ok) return fileError(displayPath);
    }
    const closedLines = autoClosed.closed.map(
      (closed) => `  ${closed.id} → ${closed.verdict} (${closed.reason})`
    );
    const skippedLines = autoClosed.skipped.map(
      (skipped) => `  NOT closed: ${skipped.id} — ${skipped.reason}; it stays pending-operator`
    );
    return {
      ok: true,
      text: [
        `[sdd-log] auto-closed ${autoClosed.closed.length} deterministic deviation(s) in ${displayPath}; no operator verdict was recorded for them:`,
        ...closedLines,
        ...(autoClosed.skipped.length > 0
          ? [
              `[sdd-log] ${autoClosed.skipped.length} marker(s) did not resolve and stay pending-operator (an operator verdict card remains):`,
              ...skippedLines,
            ]
          : []),
      ].join('\n'),
    };
  }
  // #endregion END_DEVIATION_AUTO_CLOSE

  // #region START_DEVIATION_VERDICT — edit the existing Decision Log record, never a sidecar.
  if (mode === 'deviation-verdict') {
    if (contentFile || blockerFile || phaseFlagValue || axiomFlag || unblockFlag) {
      return badInvocation('deviation-verdict accepts only <D-id> <accepted|rework|rolled-back>');
    }
    const deviationId = positional[2] ?? '';
    const verdict = positional[3] ?? '';
    if (positional.length !== 4) {
      return badInvocation(
        'deviation-verdict requires exactly <D-id> <accepted|rework|rolled-back>'
      );
    }
    const path = resolved.identity.relative.split(sep).join('/');
    const edited = setDeviationVerdict(
      content,
      deviationId,
      verdict as DeviationVerdict,
      deviationLogTarget(path, content)
    );
    if (!edited.ok) return badInvocation(edited.detail);
    const written = writeProvenRepoFile(resolved.identity, edited.content);
    if (!written.ok) return fileError(displayPath);
    const body = `[sdd-log] deviation ${deviationId} verdict → ${verdict}`;
    return { ok: true, text: idBanner ? `${idBanner}\n${body}` : body };
  }
  // #endregion END_DEVIATION_VERDICT

  // Module proposals use the existing lease and pending→terminal transition, without a fake ticket phase.
  if (moduleDecision) {
    if (!replaceTicket)
      return badInvocation(
        'module decision requires an initialized Git project and shared artifact lease'
      );
    if (!content.includes('<!--SECTION:MODULE_VISION-->'))
      return badInvocation('module decision requires an implementation module spec');
    let raw: unknown;
    try {
      raw = JSON.parse(scratch?.content ?? '');
    } catch {
      return payloadFileError('decision payload must be valid JSON');
    }
    const prepared = appendModuleLintExemptionDecision(
      content,
      raw,
      now.toISOString().slice(0, 10)
    );
    if (!prepared.ok) return badInvocation(prepared.detail);
    if (prepared.created) replaceTicket(content, prepared.content);
    const cleanupFailure = scratch?.consume();
    return {
      ok: true,
      text: `[sdd-log] module decision ${prepared.id} ${prepared.created ? 'recorded pending-operator' : 'already recorded'}. No lint exception is granted by a proposal. Executor must wait for an explicit operator decision; operator records it with npx gennady sdd-log ${displayPath} deviation-verdict ${prepared.id} accepted|rework|rolled-back. This is the existing role/review model, not identity authentication.${cleanupFailure ? `\n[sdd-log] payload applied but cleanup failed: ${cleanupFailure}` : ''}`,
    };
  }

  const bounds = findSectionBounds(content, LOG_SECTION);
  if (!bounds) return noLogSection(displayPath);

  if (mode === 'replan') {
    if (!replaceTicket)
      return badInvocation(
        'replan requires an initialized Git project and the shared claim/ticket leases'
      );
    let raw: unknown;
    try {
      raw = JSON.parse(scratch?.content ?? '');
    } catch {
      return payloadFileError('replan payload must be valid JSON');
    }
    const worktree = resolveSddTicketWorktreeRoot(root);
    if (!worktree) return badInvocation('replan requires the complete initialized Git worktree');
    const corpus = collectTicketCorpus(worktree);
    if (!corpus.ok) return fileError(corpus.detail);
    const prepared = prepareTechnicalReplan({
      root: worktree,
      ticketFile: abs,
      content,
      phaseId: phaseFlag ?? '',
      payload: raw,
      corpus: corpus.refs,
      timestamp: now.toISOString(),
    });
    if (!prepared.ok) return badInvocation(prepared.detail);
    if (prepared.created) {
      if (isCurrentRoundClosed(content, bounds)) return roundClosedError(displayPath);
      const lookup = findPhaseBlockBounds(content, bounds, phaseFlag ?? '');
      if (!lookup.found) return phaseNotOpenError(displayPath, phaseFlag ?? '', lookup.openPhases);
      replaceTicket(content, prepared.content);
    }
    const cleanupFailure = scratch?.consume();
    logger.debug(
      `[SddLogCommand#run] [replan → ${prepared.created ? 'recorded' : 'already-recorded'}] ${prepared.id}`
    );
    return {
      ok: true,
      text: `${idBanner ? `${idBanner}\n` : ''}[sdd-log] replan ${prepared.id} ${prepared.created ? 'recorded' : 'already recorded'}; product/BDD/verification declarations unchanged.\nStop the old worker before applying; redispatch sdd-task ${displayPath} --phase ${phaseFlag}. Old dispatch is not write authority. Re-run sdd-verify for completed prerequisites in dependency order if their attempts are stale; retain their history. No new external authority or operator verdict was granted.${cleanupFailure ? `\n[sdd-log] payload applied but cleanup failed: ${cleanupFailure}` : ''}`,
    };
  }

  if (mode === 'decision') {
    if (!replaceTicket)
      return badInvocation(
        'decision requires an initialized Git project so ticket mutations share the Verify lock'
      );
    let raw: unknown;
    try {
      raw = JSON.parse(scratch?.content ?? '');
    } catch {
      return payloadFileError('decision payload must be valid JSON');
    }
    const prepared = appendExecutionDecision(
      content,
      raw,
      phaseFlag ?? '',
      now.toISOString().slice(0, 10)
    );
    if (!prepared.ok) return badInvocation(prepared.detail);
    if (prepared.created) {
      if (isCurrentRoundClosed(content, bounds)) return roundClosedError(displayPath);
      const overview = extractSection(content, 'PHASES_OVERVIEW');
      const phases =
        overview.status === 'ok'
          ? parsePhasesOverview(overview.content).filter((p) => p.id === phaseFlag)
          : [];
      const log = extractSection(content, LOG_SECTION);
      const headings = log.status === 'ok' ? collectHeadings(log.content) : [];
      const round = headings.filter((h) => h.level === 3 && /^Round\s+\d+\b/.test(h.text)).at(-1);
      const phaseHeads = headings.filter(
        (h) =>
          round &&
          h.start > round.start &&
          h.level === 4 &&
          new RegExp(`^${phaseFlag}(?:\\s|$)`).test(h.text)
      );
      if (
        phases.length !== 1 ||
        !/^\[ \](?:\s+[A-Z_]+)?$/.test(phases[0]?.status ?? '') ||
        phaseHeads.length !== 1
      )
        return badInvocation(
          'decision requires one incomplete phase and its exact block in the current Round'
        );
      try {
        replaceTicket(content, prepared.content);
      } catch (cause) {
        logger.error(
          '[SddLogCommand#run] [decision → write-failed] Canonical decision was not acknowledged',
          { cause }
        );
        return fileError(`${displayPath}: ${(cause as Error).message}`);
      }
    }
    const cleanupFailure = scratch?.consume();
    logger.debug(
      `[SddLogCommand#run] [decision → ${prepared.created ? 'recorded' : 'already-recorded'}] ${prepared.id}`
    );
    const technicalCategory =
      raw !== null &&
      typeof raw === 'object' &&
      !Array.isArray(raw) &&
      (raw as Record<string, unknown>).category === 'technical';
    const body = technicalCategory
      ? `[sdd-log] decision ${prepared.id} ${prepared.created ? 'recorded' : 'already recorded'} in canonical Decision Log; phase ${phaseFlag}. Category technical: auto-accepted deterministic bookkeeping, so no operator verdict card is opened. This grants no new authority.${cleanupFailure ? `\n[sdd-log] payload applied but cleanup failed: ${cleanupFailure}` : ''}`
      : `[sdd-log] decision ${prepared.id} ${prepared.created ? 'recorded' : 'already recorded'} in canonical Decision Log; phase ${phaseFlag}. This grants no new authority.${cleanupFailure ? `\n[sdd-log] payload applied but cleanup failed: ${cleanupFailure}` : ''}`;
    return { ok: true, text: idBanner ? `${idBanner}\n${body}` : body };
  }

  // B2-04: append-only means a fix goes into a NEW Round, never after a closed one — round/close
  // are the only modes exempt (round opens the escape hatch; close is the transition itself).
  // `resolved` is ALSO exempt (D-20, B2-19): it writes `## Blocker Trail`, never the Execution Log
  // itself, so a closed Round is never touched — this is exactly what makes a post-close blocker
  // resolution possible without an append-only exception inside the log.
  if (
    mode !== 'round' &&
    mode !== 'close' &&
    mode !== 'resolved' &&
    isCurrentRoundClosed(content, bounds)
  ) {
    return roundClosedError(displayPath);
  }

  const ts = now.toISOString();

  // #region START_COMPLETE — invariant: receipt, current Round skeleton, typed Handoff, and overview
  // status are all proved before one replacement write; a failed or repeated call changes no bytes.
  if (mode === 'complete') {
    const completionPayload = payload.trim();
    if (hasPlaceholder(completionPayload) || !isCompleteHandoffPayload(completionPayload)) {
      return badInvocation(
        'complete payload must be exactly: artifacts: [...]; decisions: [...]; open: [...]; deviations: [...] with real values'
      );
    }
    const currentAttempt = validateCurrentSddPhaseAttempt(root, abs, phaseFlag ?? '');
    const completed = completePhase(
      content,
      phaseFlag ?? '',
      completionPayload,
      ts,
      currentAttempt.ok
    );
    if (!completed.ok) return phaseCompletionError(completed.detail);
    const coverageIssue = sddCoverageIssue(
      root,
      { kind: 'phase', task: resolved.identity.relative, phase: phaseFlag ?? '' },
      'phase-exit'
    );
    if (coverageIssue) return phaseCompletionError(coverageIssue);
    if (args.plan === true)
      return {
        ok: true,
        text: '[sdd-log] plan only. Completion checks passed. No ticket or payload changed. Revalidate on write.',
      };
    const written = writeProvenRepoFile(resolved.identity, completed.content);
    if (!written.ok) return fileError(displayPath);
    const cleanupFailure = scratch?.consume() ?? null;
    const cleanupNote = cleanupFailure
      ? `\n[sdd-log] payload was applied but cleanup failed: ${cleanupFailure}\n  next: remove that exact scratch file before handoff.`
      : '';
    logger.debug(`[SddLogCommand#run] completed ${phaseFlag} in ${ticket}`);
    const body = [
      `[sdd-log] completed ${phaseFlag}:`,
      completed.doneLine,
      completed.handoffLine,
      `[sdd-log] phase status → [x]${cleanupNote}`,
    ].join('\n');
    return { ok: true, text: idBanner ? `${idBanner}\n${body}` : body };
  }
  // #endregion END_COMPLETE

  // #region START_RESOLVED — invariant: writes `## Blocker Trail`, never inline in the Execution
  // Log (D-20, B2-19) — a phase's oldest still-open 🛑 BLOCKED (across every Round, closed or not)
  // is looked up rather than requiring an open phase block to append into.
  if (mode === 'resolved') {
    if (hasPlaceholder(payload)) return placeholderError(payload);
    const trailSection = extractHeadingSection(content, 'blocker-trail');
    const trailBody = trailSection.status === 'ok' ? trailSection.content : '';
    const round = oldestActiveBlockerRound(content, trailBody, phaseFlag ?? '');
    if (round === null) return noActiveBlockerError(displayPath, phaseFlag ?? '');
    const resolvedLine = buildResolvedLine(payload, ts, round, phaseFlag ?? '');
    const nextContent = appendToBlockerTrail(content, bounds.closeLine, resolvedLine);
    const written = writeProvenRepoFile(resolved.identity, nextContent);
    if (!written.ok) return fileError(displayPath);
    logger.debug(`[SddLogCommand#run] resolved blocker for ${phaseFlag} in ${ticket}`);
    const body = `[sdd-log] resolved blocker for ${phaseFlag} (Round ${round}):\n${resolvedLine}`;
    return { ok: true, text: idBanner ? `${idBanner}\n${body}` : body };
  }
  // #endregion END_RESOLVED

  // #region START_PHASE_INSERT_POINT — invariant: --phase redirects the append target from
  // "end of EXECUTION_LOG" to "end of that phase's own #### <PhaseID> block". Phase attribution is
  // explicit even though phases execute sequentially: re-runs can leave several historical blocks.
  let insertLine = bounds.closeLine;
  if (phaseFlag !== undefined) {
    const lookup = findPhaseBlockBounds(content, bounds, phaseFlag);
    if (!lookup.found) return phaseNotOpenError(displayPath, phaseFlag, lookup.openPhases);
    insertLine = lookup.insertLine;
  }
  // #endregion END_PHASE_INSERT_POINT

  const date = ts.slice(0, 10);

  // #region START_BUILD — invariant: content carrying <ts>/reason must carry no unreplaced placeholder;
  //   verbatim modes (phase/handoff/blocker/resolved) pass content through byte-exact — no escaping, no encoding.
  let insertText: string;
  if (mode === 'round') {
    if (hasPlaceholder(payload)) return placeholderError(payload);
    // B2-06 (D-20, issue #13): a reopen's cause is a closed vocabulary, not free text — otherwise
    // Meta Reopens/`## Audit Rounds` causation (checkReopens) has no reliable reason to cite back.
    if (!isValidRoundReason(payload)) {
      return badInvocation(
        `round reason must be one of the closed vocabulary: initial | resume | new-audit-session | fix: F-NNN | fix: <description> (got "${payload}")`
      );
    }
    insertText = buildRoundHeader(nextRoundNumber(content), date, payload);
  } else if (mode === 'line') {
    if (hasPlaceholder(payload)) return placeholderError(payload);
    insertText = buildEventLine(payload, ts);
  } else if (mode === 'phase') {
    const phaseId = positional[2];
    if (!phaseId) return badInvocation('phase id must match P<digits>');
    if (hasPlaceholder(phaseId)) return placeholderError(phaseId);
    if (!PHASE_ID_RE.test(phaseId)) return badInvocation('phase id must match P<digits>');
    const suffix = payload || undefined;
    if (suffix && hasPlaceholder(suffix)) {
      return placeholderError(payload);
    }
    insertText = buildPhaseHeader(phaseId, suffix);
  } else if (mode === 'handoff') {
    if (hasPlaceholder(payload)) return placeholderError(payload);
    insertText = buildHandoffLine(payload);
  } else if (mode === 'blocker') {
    let reason = payload;
    let axiom = axiomFlag ?? '';
    let unblock = unblockFlag ?? '';
    if (scratch) {
      const parsed = parseBlockerPayload(scratch.content);
      if ('error' in parsed) return parsed.error;
      ({ reason, axiom, unblock } = parsed);
    }
    if (hasPlaceholder(reason) || hasPlaceholder(axiom) || hasPlaceholder(unblock)) {
      return placeholderError(payload);
    }
    insertText = buildBlockerBlock(reason, axiom, unblock, ts);
  } else {
    insertText = buildCloseBlock(ts);
  }
  // #endregion END_BUILD

  // #region START_CLOSE_OVERVIEW — invariant: normal close never creates DONE from a missing,
  // empty or malformed phase plan; historical read-only parsing remains independent.
  if (mode === 'close') {
    const overview = extractSection(content, 'PHASES_OVERVIEW');
    const phases = overview.status === 'ok' ? parsePhasesOverview(overview.content) : [];
    if (
      phases.length === 0 ||
      phases.some(
        (phase) =>
          !PHASE_ID_RE.test(phase.id) ||
          !phase.kind.trim() ||
          !/^\[(?: |~|x|!)\]/u.test(phase.status)
      )
    ) {
      return roundCloseError(
        'V2 close requires a readable, non-empty parseable PHASES_OVERVIEW. ' +
          `Repair the V2 ticket via npx gennady sdd-check --task ${displayPath} --authoring; ` +
          'legacy scopes require sdd-migrate bootstrap and V1→V2 migration before lifecycle writes.'
      );
    }
  }
  // #endregion END_CLOSE_OVERVIEW

  // #region START_META_STATUS — invariant: round/close also drive Meta Status; tolerant of old
  // tickets with no META/Status line (setMetaStatus leaves content untouched, changed: false).
  // Rewriting in place never changes the line count, so `bounds` (computed above) stays valid.
  let workingContent = content;
  let metaStatusNote = '';
  if (mode === 'round') {
    const result = setMetaStatus(workingContent, '[~] IN_PROGRESS');
    workingContent = result.content;
    metaStatusNote = result.changed
      ? '\n[sdd-log] status → IN_PROGRESS'
      : '\n[sdd-log] META/Status не найден — статус не обновлён.';
  } else if (mode === 'close') {
    const result = setMetaStatus(workingContent, '[x] DONE');
    workingContent = result.content;
    metaStatusNote = result.changed
      ? '\n[sdd-log] status → DONE'
      : '\n[sdd-log] META/Status не найден — статус не обновлён.';
  }
  // #endregion END_META_STATUS

  // #region START_CLOSE — invariant: a scaffolded current-Round close skeleton is replaced in
  // place. Dynamically opened rounds may receive one new close block, but repeated/ambiguous close
  // state fails before any write, including the Meta Status rewrite prepared above.
  if (mode === 'close') {
    const closed = closeCurrentRound(workingContent, ts, (phase) => {
      const proof = validateCurrentSddPhaseAttempt(root, abs, phase);
      return proof.ok ? null : proof.issue;
    });
    if (!closed.ok) return roundCloseError(closed.detail);
    const coverageIssue = sddCoverageIssue(
      root,
      { kind: 'task', task: resolved.identity.relative },
      'phase-exit'
    );
    if (coverageIssue) return roundCloseError(coverageIssue);
    const written = writeProvenRepoFile(resolved.identity, closed.content);
    if (!written.ok) return fileError(displayPath);
    logger.debug(`[SddLogCommand#run] closed current Round in ${ticket}`);
    const body = `[sdd-log] closed current Round:\n${closed.closeBlock}${metaStatusNote}`;
    return { ok: true, text: idBanner ? `${idBanner}\n${body}` : body };
  }
  // #endregion END_CLOSE

  // #region START_APPEND — invariant: insert strictly before the close marker (append-only), or
  // before the requested phase's own next heading when --phase redirected the target (insertLine).
  const lines = workingContent.split('\n');
  lines.splice(insertLine, 0, ...insertText.split('\n'));
  const written = writeProvenRepoFile(resolved.identity, lines.join('\n'));
  if (!written.ok) {
    return fileError(displayPath);
  }
  const cleanupFailure = scratch?.consume() ?? null;
  // #endregion END_APPEND

  logger.debug(`[SddLogCommand#run] appended ${mode} to ${LOG_SECTION} of ${ticket}`);
  const cleanupNote = cleanupFailure
    ? `\n[sdd-log] payload was applied but cleanup failed: ${cleanupFailure}\n  next: remove that exact scratch file before handoff.`
    : '';
  const body = `[sdd-log] appended to ${LOG_SECTION}:\n${insertText.trim()}${metaStatusNote}${cleanupNote}`;
  return { ok: true, text: idBanner ? `${idBanner}\n${body}` : body };
}

/**
 * @purpose Execute sdd-log and normalize every failure into the common actionable tool schema.
 * @param rawArgs Raw command-line arguments.
 * @param now Clock value used by deterministic log receipts.
 * @param [projectRoot] Canonical ticket-resolution root.
 * @param [checkAuthoring] Spec validator seam retained for deterministic tests.
 * @returns Original success or a code/object/reason/next/example failure.
 */
export async function run(
  rawArgs: string[],
  now: Date,
  projectRoot = resolve('.'),
  checkAuthoring: (file: string, content: string) => Finding[] = checkSpecAuthoringDraft
): Promise<LogOutcome> {
  let outcome: LogOutcome;
  let target: ReturnType<typeof resolveTicketArg> | undefined;
  let replan = false;
  try {
    const parsed = parseArgs(rawArgs, LOG_ARGUMENTS, { strict: true });
    const positional = (parsed._ as string[]).filter((value) => value !== 'sdd-log');
    replan = positional[1] === 'replan';
    if (
      parsed.plan === undefined &&
      positional[0] &&
      !['authoring-complete', 'audit-receipt', 'review-receipt'].includes(positional[1] ?? '') &&
      MODES.includes(positional[1] as (typeof MODES)[number])
    )
      target = resolveTicketArg(positional[0], resolve(projectRoot), 'execution');
  } catch {
    // The command's normal argument path renders the exact actionable syntax failure.
  }
  try {
    outcome =
      target?.ok && resolveSddTicketWorktreeRoot(projectRoot)
        ? await (replan ? withSddReplanMutation : withSddTicketMutation)(
            resolve(projectRoot),
            target.path,
            (replace) => runCommand(rawArgs, now, projectRoot, checkAuthoring, replace)
          )
        : await runCommand(rawArgs, now, projectRoot, checkAuthoring);
  } catch (cause) {
    logger.error('[SddLogCommand#run] [ticket → locked-or-unsafe] Lifecycle transition rejected', {
      cause,
    });
    outcome = fileError(`ticket mutation was not acknowledged: ${(cause as Error).message}`);
  }
  if (outcome.ok) return outcome;
  return {
    ...outcome,
    message: normalizeSddToolFailure(
      {
        tool: 'sdd-log',
        code: outcome.code,
        object: rawArgs.slice(2).join(' ') || 'sdd-log transition',
        action: 'repair the named ticket or log state, then repeat the same transition once',
        example:
          'npx gennady sdd-log specs/demo/core/core.task.DEM-work.md line "verified" --phase P1',
      },
      outcome.message
    ),
  };
}

// Self-executing for CLI: gennady sdd-log <ticket> <mode> [content] — see MODES above.
const outcome = await run(process.argv, new Date());
console.log(outcome.ok ? outcome.text : outcome.message);
process.exit(outcome.ok ? 0 : outcome.exitCode);
