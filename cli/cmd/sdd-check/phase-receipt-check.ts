// @file: Fail-closed validation of CLI-owned phase receipts for completed v2 ticket phases.
// @spec: CLI-SDD-CHECK
// @consumers: sdd-check.cmd.ts

import { relative } from 'node:path';
import { extractSection } from '../../../shared/sdd/section.ts';
import { parsePhaseReceipts } from '../../../shared/sdd/phase-receipt.ts';
import { parsePhasesOverview } from '../../../shared/sdd/ticket.ts';
import {
  inspectSddTicketAttempts,
  type validateCurrentSddPhaseAttempt,
} from '../../../shared/sdd/verify/sdd-attempt-journal.ts';
import { checkTicket, type Finding } from '../../../shared/sdd/check.ts';
import { PHASE_RECEIPTS_SCHEMA_MARKER as SCHEMA_MARKER } from '../../../shared/sdd/execution-log.ts';
import type { FlowVersion } from '../../../shared/sdd/flow.ts';
import { phaseReceiptIssue } from '../sdd-verify/phase-receipt-validation.ts';

function finding(file: string, code: string, message: string): Finding {
  return { severity: 'error', code, file, message };
}

function receiptIssueFinding(file: string, phase: string, issue: string): Finding {
  if (/Target Files or Deleted Files changed/.test(issue))
    return finding(
      file,
      'SDD_PHASE_RECEIPT_STALE_TARGETS',
      `Phase ${phase} Target Files or deletion tombstones changed after verification; rerun the canonical phase command.`
    );
  if (/verification plan or environment changed/.test(issue))
    return finding(
      file,
      'SDD_PHASE_RECEIPT_STALE_PLAN',
      `Phase ${phase} verification plan changed after its receipt; rerun the canonical phase command.`
    );
  if (/^receipt /.test(issue))
    return finding(file, 'SDD_PHASE_RECEIPT_INCOMPLETE', `Phase ${phase}: ${issue}.`);
  return finding(file, 'SDD_PHASE_RECEIPT_INVALID', `Phase ${phase}: ${issue}.`);
}

/**
 * @purpose Derive log warnings and receipt errors from one current proof per ticket phase.
 * @invariant One synchronous ticket audit owns the evidence. Verify, mutations, other tickets
 *   and later calls always take fresh observations. Each phase has its own dependency scope.
 * @param file Finding display path.
 * @param ticketPath Canonical ticket path.
 * @param content Inspected ticket bytes.
 * @param root Project root.
 * @param flow Ticket generation.
 * @param [authoring] Draft mode has no completion receipt gate.
 * @param [committedContent] Original ticket in the pinned repository audit snapshot.
 * @returns Structural findings followed by receipt findings, in original order.
 */
export function checkTicketWithReceipts(
  file: string,
  ticketPath: string,
  content: string,
  root: string,
  flow: FlowVersion,
  authoring = false,
  committedContent?: string | null
): Finding[] {
  const inspect = inspectSddTicketAttempts(
    root,
    ticketPath,
    committedContent === content ? content : undefined
  );
  const proofs = new Map<string, ReturnType<typeof validateCurrentSddPhaseAttempt>>();
  const proofFor = (phase: string) => {
    const previous = proofs.get(phase);
    if (previous) return previous;
    const proof = inspect(phase);
    proofs.set(phase, proof);
    return proof;
  };
  const findings = checkTicket(file, content, flow, (phase) => {
    const proof = proofFor(phase);
    return proof.ok ? null : proof.issue;
  });
  if (!authoring) findings.push(...receiptFindings(file, ticketPath, content, root, proofFor));
  return findings;
}

/** @purpose Reject completed phases whose CLI-owned proof is absent, incomplete, or stale. | @param file Finding display path. | @param ticketPath Actual ticket path. | @param content Full ticket content. | @param root Project root. | @returns Receipt findings. */
export function checkPhaseReceipts(
  file: string,
  ticketPath: string,
  content: string,
  root: string
): Finding[] {
  return receiptFindings(
    file,
    ticketPath,
    content,
    root,
    inspectSddTicketAttempts(root, ticketPath)
  );
}

function receiptFindings(
  file: string,
  ticketPath: string,
  content: string,
  root: string,
  proofFor: (phase: string) => ReturnType<typeof validateCurrentSddPhaseAttempt>
): Finding[] {
  const parsed = parsePhaseReceipts(content);
  if (!parsed.ok)
    return [
      finding(
        file,
        'SDD_PHASE_RECEIPT_INVALID',
        `${parsed.issue}. Rerun the canonical phase command.`
      ),
    ];
  const overview = extractSection(content, 'PHASES_OVERVIEW');
  if (overview.status !== 'ok') return [];
  const phases = parsePhasesOverview(overview.content);
  const known = new Map(phases.map((phase) => [phase.id, phase]));
  const receipts = new Map(parsed.receipts.map((receipt) => [receipt.phase, receipt]));
  const schemaAware = content.includes(SCHEMA_MARKER);
  const findings: Finding[] = [];

  for (const phase of phases) {
    if (!phase.status.includes('[x]')) continue;
    if (!schemaAware && !receipts.has(phase.id)) continue;
    if (!receipts.has(phase.id)) {
      const attempt = proofFor(phase.id);
      if (!attempt.ok) {
        const stale = /stale after/.test(attempt.issue);
        const nonPass = /latest Verify attempt is .*not PASS/.test(attempt.issue);
        findings.push(
          finding(
            file,
            stale
              ? 'SDD_PHASE_ATTEMPT_STALE'
              : nonPass
                ? 'SDD_PHASE_ATTEMPT_NOT_PASS'
                : 'SDD_PHASE_RECEIPT_MISSING',
            `Phase ${phase.id} has no current canonical Verify proof: ${attempt.issue}. Rerun: npx gennady sdd-verify --task ${relative(root, ticketPath)} --phase ${phase.id}`
          )
        );
      }
    }
  }

  for (const receipt of parsed.receipts) {
    if (!known.has(receipt.phase)) {
      findings.push(
        finding(file, 'SDD_PHASE_RECEIPT_INVALID', `Receipt names unknown phase ${receipt.phase}.`)
      );
      continue;
    }
    const issue = phaseReceiptIssue(root, receipt, receipt.phase, ticketPath);
    if (issue) findings.push(receiptIssueFinding(file, receipt.phase, issue));
  }
  return findings;
}
