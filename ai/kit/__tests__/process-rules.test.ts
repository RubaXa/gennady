// @file: Guard the operator-approved process rules (2026-12-16) in the assembled directives/axioms:
//   provable-blocker criterion, realistic scenario/contract requirement, round budget + operator card,
//   targeted re-review after an in-scope fix, H_NO_PROGRESS by finding class, durable Review Rounds,
//   and terminal receipt tokens.
// @spec: AI-SKILLS-DIRECTIVE-ASSEMBLY
// @consumers: node:test runner

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { OUT_ROOT } from '../render.ts';

const KIT_ROOT = join(import.meta.dirname, '..');

function readKit(path: string): string {
  return readFileSync(join(KIT_ROOT, path), 'utf8');
}

function readAssembled(name: string): string {
  return readFileSync(join(OUT_ROOT, 'sdd-v2', name), 'utf8');
}

function step(text: string, id: string): string {
  const match = new RegExp(`<Step id="${id}">([\\s\\S]*?)<\\/Step>`).exec(text);
  assert.ok(match, `${id} not found`);
  return match![1]!;
}

/** @purpose Read every `audit/` step package plus the audit skeleton, joined for whole-directive assertions. */
function auditWhole(): string {
  const stepDir = join(OUT_ROOT, 'sdd-v2', 'audit', 'steps');
  const steps = readdirSync(stepDir)
    .filter((name) => name.endsWith('.xml'))
    .map((name) => readFileSync(join(stepDir, name), 'utf8'));
  return [readAssembled('audit.directive.xml'), ...steps].join('\n');
}

describe('provable-blocker criterion — BLOCKER/MAJOR need a realistic scenario or contract violation', () => {
  const severity = readKit('axiom/audit/ax-severity-tagging.xml');

  it('defines the provability gate: realistic scenario / recorded-contract violation / threat-model security path', () => {
    assert.match(severity, /Provability gate for `BLOCKER` \/ `MAJOR`/);
    assert.match(severity, /reproducible defect with a realistic, reachable scenario in this project/);
    assert.match(severity, /explicit violation of a recorded requirement,\s+contract, or declared limit/);
    assert.match(severity, /security path inside the declared threat model/);
  });

  it('classifies a heuristic bypass reachable only by valid-but-exotic code as hardening/limit-proposal, never a blocker or reopen', () => {
    assert.match(
      severity,
      /hardening \/ a\s+`limit-proposal` \(`MINOR` or `INFO`; audit `type=HARDENING`\)/
    );
    assert.match(severity, /routed to `backlog` \/ follow-up,\s+never a reopen/);
    assert.match(
      severity,
      /Findings outside the declared scope \(audit `type=OUT_OF_SCOPE`\) are proposals,\s+not blockers/
    );
  });

  it('requires B/M findings to name a scenario and/or contract, so neither cannot be B/M', () => {
    assert.match(severity, /In the findings record a `BLOCKER` \/\s+`MAJOR` must name its realistic scenario\/impact/);
    assert.match(severity, /finding with neither a scenario nor a\s+contract violation cannot be `BLOCKER`\/`MAJOR`/);
  });

  it('treats Decision Log operator-accepted risks/limits as acknowledgement and maps open accepted MAJOR to PASS_WITH_ACKNOWLEDGED_RISKS', () => {
    assert.match(severity, /Declared limits and risks accepted by the operator in the Decision Log are the boundary/);
    assert.match(severity, /re-litigating them is not a finding/);
    assert.match(severity, /`PASS_WITH_ACKNOWLEDGED_RISKS` \(audit receipt `PASS_RISK`\), never `FAIL`/);
  });

  it('routes hardening/limit-proposal and out-of-scope findings to backlog/follow-up in FINDING_FORMAT and AX_FINDING_ROUTING', () => {
    const findingFormat = readKit('contract/audit/finding-format.xml');
    assert.match(findingFormat, /\| `backlog` \(follow-up, non-blocking\)/);
    assert.match(findingFormat, /realistic scenario and\s+impact/);
    assert.match(findingFormat, /cannot be `BLOCKER`\/`MAJOR`/);
    const routing = readKit('axiom/audit/ax-finding-routing.xml');
    assert.match(routing, /`HARDENING` \(hardening \/ `limit-proposal`/);
    assert.match(routing, /never a ticket reopen and never a blocker/);
    assert.match(routing, /`OUT_OF_SCOPE` \(out-of-scope observation\) \| `backlog` \/ follow-up proposal/);
    const proposals = readKit('axiom/audit/ax-findings-as-proposals.xml');
    assert.match(proposals, /- `backlog` — follow-up \/ backlog proposal for `HARDENING`/);
  });

  it('canonical audit formats keep route/type enums closed and include non-blocking backlog/HARDENING/OUT_OF_SCOPE tokens', () => {
    const summary = readKit('contract/audit/audit-session-summary-format.xml');
    assert.match(summary, /route=<[^>]*\|backlog>/);
    assert.match(summary, /`type`: one of [^\n]*`HARDENING` \| `OUT_OF_SCOPE`/);
    assert.match(summary, /`route`: one of [^\n]*\| `backlog` \(non-blocking follow-up/);
    assert.match(
      summary,
      /`HARDENING` [^\n]*and `OUT_OF_SCOPE` are non-blocking `MINOR`\/`INFO` proposals with `route=backlog`/
    );
    const round = readKit('contract/audit/ticket-audit-round-format.xml');
    assert.match(round, /type=HARDENING`\/`type=OUT_OF_SCOPE` proposal carries `route=backlog`/);
    assert.match(round, /route\/type vocabularies are identical/);
    const finding = readKit('contract/audit/finding-format.xml');
    assert.match(finding, /\| DEAD_CODE_SUSPECT \| HARDENING \| OUT_OF_SCOPE/);
    assert.match(finding, /`Type: HARDENING`, route `backlog`/);
    assert.match(finding, /`Type: OUT_OF_SCOPE`, `MINOR`\/`INFO`, route `backlog`/);
  });
});

describe('code-review directive — bug criterion, verdict mapping, durable Review Rounds', () => {
  const review = readAssembled('code-review.directive.xml');

  it('defines a blocking bug as provable (realistic scenario / contract violation / threat-model security path)', () => {
    assert.match(review, /realistic,\s+reachable scenario in this project/);
    assert.match(review, /recorded requirement\/contract\/limit\s+violation/);
    assert.match(review, /security path inside the declared threat model/);
    assert.match(review, /hardening \/ a `limit-proposal` \(non-blocking `MINOR`, `route=backlog`\)/);
    assert.match(
      review,
      /never a reopen; findings\s+outside the declared scope are proposals \(`route=backlog`\), not blockers/
    );
  });

  it('requires B/M findings to carry a scenario in act and/or contract in src', () => {
    const hunt = step(review, 'STEP_2_HUNT');
    assert.match(hunt, /for any\s+`sev=B`\/`sev=M` finding, `act`\s+must name the realistic/);
    assert.match(hunt, /scenario\/impact \(who\/when\/what breaks\)\s+and\/or `src` the violated\s+contract/);
    assert.match(hunt, /a finding with neither is `MINOR` or omitted/);
    assert.match(hunt, /non-blocking\s+hardening\/`limit-proposal` or out-of-scope proposal is `sev=m` with\s+`route=backlog`/);
    assert.match(review, /For every `sev=B`\/`sev=M` finding, `act` names the realistic/);
  });

  it('allows route=backlog in CODE_REVIEW_OUTPUT_FORMAT for non-blocking proposals only', () => {
    assert.match(review, /route=<code-fix\|backlog>/);
    assert.match(
      review,
      /`route=code-fix` = concrete code fix; `route=backlog` = only `sev=m`\s+non-blocking hardening\/`limit-proposal`\/out-of-scope proposal \(follow-up, never a reopen or\s+blocker\)/
    );
    assert.match(
      step(review, 'STEP_3_ROUTE'),
      /or `backlog` for non-blocking hardening\/`limit-proposal`\/out-of-scope \(never a\s+reopen or operator pause\)/
    );
  });

  it('maps the review to terminal receipt verdicts: PASS / PASS_RISK / reopened-Round-N', () => {
    const route = step(review, 'STEP_3_ROUTE');
    assert.match(route, /no `B` and no open `M` → `PASS`/);
    assert.match(route, /already accepted by the operator in the Decision Log → `PASS_RISK`/);
    assert.match(route, /`PASS_WITH_ACKNOWLEDGED_RISKS`/);
    assert.match(route, /reopened-Round-N/);
    assert.match(route, /never this read-only worker/);
    assert.match(route, /## Review Rounds/);
    assert.match(route, /append-only/);
  });
});

describe('audit directive — provability gate respected in STEP_2_SEMANTIC and STEP_3_ROUTE', () => {
  const whole = auditWhole();
  const semantic = readFileSync(join(OUT_ROOT, 'sdd-v2', 'audit', 'steps', 'STEP_2_SEMANTIC.xml'), 'utf8');
  const route = readFileSync(join(OUT_ROOT, 'sdd-v2', 'audit', 'steps', 'STEP_3_ROUTE.xml'), 'utf8');

  it('STEP_2_SEMANTIC applies the provability gate and does not count heuristic bypasses or re-litigated limits as findings', () => {
    assert.match(semantic, /Apply the `AX_SEVERITY_TAGGING` provability gate/);
    assert.match(semantic, /reproducible realistic scenario in this project/);
    assert.match(
      semantic,
      /hardening \/ `limit-proposal` \(`type=HARDENING`,\s+`MINOR`\/`INFO`, route `backlog`\/follow-up/
    );
    assert.match(semantic, /never a reopen/);
    assert.match(semantic, /Respect\s+declared limits and operator-accepted risks in the Decision Log/);
    assert.match(semantic, /re-litigating them is not a finding/);
    assert.match(
      semantic,
      /out-of-scope findings \(`type=OUT_OF_SCOPE`, `MINOR`\/`INFO`, route `backlog`\)\s+are proposals, not blockers/
    );
  });

  it('STEP_3_ROUTE lists terminal receipt tokens and routes hardening/out-of-scope findings to backlog/follow-up', () => {
    assert.match(route, /Terminal receipt verdicts/);
    assert.match(route, /`PASS` for a clean audit/);
    assert.match(route, /`PASS \[tool-gap: <id>\]`/);
    assert.match(route, /`PASS_RISK`\s+\(`PASS_WITH_ACKNOWLEDGED_RISKS`\) only with prior operator acceptance in the Decision Log/);
    assert.match(route, /`reopened-Round-N`/);
    assert.match(route, /`FAIL` and\s+arbitrary text are rejected by the CLI/);
    assert.match(
      route,
      /Hardening\/limit-proposal \(`type=HARDENING`\) and\s+out-of-scope \(`type=OUT_OF_SCOPE`\) findings are `MINOR`\/`INFO` with `route=backlog`/
    );
    assert.match(
      route,
      /`route=backlog` token is valid both in `AUDIT_SESSION_SUMMARY_FORMAT` and in a\s+recorded `## Audit Rounds` entry/
    );
  });

  it('the assembled audit directive carries the provability gate and the durable receipt tokens', () => {
    assert.match(whole, /Provability gate for `BLOCKER` \/ `MAJOR`/);
    assert.match(whole, /PASS_WITH_ACKNOWLEDGED_RISKS/);
  });
});

describe('execute directive — targeted re-review, round budget, H_NO_PROGRESS by class, durable Review Rounds', () => {
  const execute = readAssembled('execute.directive.xml');
  const auditReview = step(execute, 'STEP_6_AUDIT_REVIEW');

  it('defines AX_ROUND_BUDGET in BeliefState and activates it in STEP_6', () => {
    assert.match(execute, /<Axiom id="AX_ROUND_BUDGET">/);
    assert.match(auditReview, /AX_ROUND_BUDGET/);
  });

  it('targeted re-review after an in-scope fix; full audit+review only on spec/ticket/ownership/contract change; fresh-eyes always', () => {
    assert.match(
      auditReview,
      /Targeted re-review: an in-scope fix changing no spec, ticket, ownership, or\s+declared contract needs only a targeted fresh-eyes review/
    );
    assert.match(auditReview, /full audit \+ code-review re-run only when spec\/ticket\/ownership\/contract changed/);
    assert.match(auditReview, /Fresh-eyes review stays mandatory without exception/);
    assert.match(execute, /Safety invariants are never weakened|safety invariants are\s+never weakened/i);
  });

  it('H_NO_PROGRESS counts the blocking finding CLASS, even with new ids or wording', () => {
    assert.match(execute, /same blocking finding class as the immediately preceding attempt on the same artifact \(new ids or wording included\)/);
    assert.match(auditReview, /same\s+blocking finding CLASS as the immediately preceding attempt/);
    assert.match(auditReview, /halt `H_NO_PROGRESS` rather than re-dispatching on that\s+class/);
  });

  it('enforces the 2-fix-round / 3-reopen budget with the three-choice operator card and no automatic reopen', () => {
    assert.match(auditReview, /after two fix rounds per subsystem\/ticket \(or three reopens\s+total\)/);
    assert.match(auditReview, /accept the residual risk \(Decision Log\)/);
    assert.match(auditReview, /continue with\s+an explicit new limit \(Decision Log\)/);
    assert.match(auditReview, /move the class to follow-up\/backlog/);
    assert.match(auditReview, /never reopen\s+again automatically/);
    assert.match(execute, /at most TWO fix rounds per\s+subsystem\/ticket|two fix rounds per subsystem\/ticket/);
  });

  it('lists the terminal receipt tokens and records durable `## Review Rounds` entries', () => {
    assert.match(auditReview, /`&lt;verdict&gt;` is the terminal token/);
    assert.match(auditReview, /`PASS_RISK`/);
    assert.match(auditReview, /`PASS_WITH_ACKNOWLEDGED_RISKS`/);
    assert.match(auditReview, /`reopened-Round-N`/);
    assert.match(
      auditReview,
      /`reopened-Round-N` only after Round N was re-executed,\s+re-closed, and the current state re-audited\/re-reviewed/
    );
    assert.match(auditReview, /`PASS \[tool-gap: &lt;id&gt;\]`/);
    assert.match(auditReview, /## Review Rounds/);
    assert.match(auditReview, /append-only, next to\s+`## Audit Rounds`/);
    assert.match(auditReview, /a re-review\s+appends, never edits/);
  });

  it('routes hardening/limit-proposal and out-of-scope findings to backlog/follow-up, never reopen', () => {
    assert.match(auditReview, /Hardening\/`limit-proposal` findings/);
    assert.match(auditReview, /out-of-scope findings\s+are `backlog`\/follow-up proposals,\s+never a reopen and never a blocker/);
  });
});

describe('review-lifecycle directive — critic cap stays, shared fix-round budget escalates to the operator', () => {
  const lifecycle = readAssembled('review-lifecycle.directive.xml');
  const reconcile = step(lifecycle, 'STEP_3_RECONCILE');

  it('keeps AX_CAP_5 as the critic-result bound', () => {
    assert.match(lifecycle, /<Axiom id="AX_CAP_5">/);
    assert.match(reconcile, /AX_CAP_5/);
    assert.match(reconcile, /fifth result/);
  });

  it('defines AX_ROUND_BUDGET and activates it in STEP_3_RECONCILE with the operator decision card', () => {
    assert.match(lifecycle, /<Axiom id="AX_ROUND_BUDGET">/);
    assert.match(reconcile, /AX_ROUND_BUDGET/);
    assert.match(reconcile, /at most two fix rounds per subsystem\/ticket — or three reopens total/);
    assert.match(reconcile, /accept the residual risk \(Decision Log\)/);
    assert.match(reconcile, /continue\s+with an explicit new limit \(Decision Log\)/);
    assert.match(reconcile, /move the finding class to follow-up\/backlog/);
    assert.match(reconcile, /never reopens automatically past that budget/);
  });

  it('records an explicitly accepted MAJOR semantic risk as PASS_WITH_ACKNOWLEDGED_RISKS, not a silent pass', () => {
    const approval = step(lifecycle, 'STEP_4_OPERATOR_APPROVAL_1');
    assert.match(approval, /`PASS_WITH_ACKNOWLEDGED_RISKS`/);
    assert.match(approval, /recorded in the\s+Decision Log/);
  });
});

describe('axiom bricks — round budget, targeted re-review, durable review rounds, receipt tokens', () => {
  it('AX_ROUND_BUDGET invariant states the 2/3 bound, three-choice operator card, and no automatic reopen', () => {
    const budget = readKit('axiom/process/ax-round-budget.xml');
    assert.match(budget, /<Axiom id="AX_ROUND_BUDGET">/);
    assert.match(budget, /at most TWO fix rounds per subsystem\/ticket — or\s+THREE reopens total/);
    assert.match(budget, /accept the residual risk \(Decision Log\), continue with an explicit new limit \(Decision\s+Log\), or move the finding class to follow-up\/backlog/);
    assert.match(budget, /never reopens\s+again automatically/);
    assert.match(budget, /review\/audit verdict never authorizes another round by itself/);
  });

  it('AX_RE_DISPATCH carries targeted re-review, mandatory fresh-eyes, and class-based non-progress', () => {
    const reDispatch = readKit('axiom/process/ax-re-dispatch.xml');
    assert.match(reDispatch, /Targeted re-review: an in-scope fix that changes no spec, ticket, ownership, or declared contract/);
    assert.match(reDispatch, /a full audit \+\s+code-review re-run is required only when spec, ticket, ownership, or\s+contract changed/);
    assert.match(reDispatch, /Fresh-eyes\s+review stays mandatory without exception/);
    assert.match(reDispatch, /same blocking finding CLASS as the\s+immediately preceding attempt/);
    assert.match(reDispatch, /even with new finding ids or\s+wording/);
    assert.match(reDispatch, /halt `H_NO_PROGRESS`/);
  });

  it('AX_GROUP_AUDIT_LEAVES_A_RECEIPT names the terminal receipt tokens', () => {
    const auditReceipt = readKit('axiom/process/ax-group-audit-leaves-a-receipt.xml');
    assert.match(auditReceipt, /recorded verdict is a terminal token/);
    assert.match(auditReceipt, /`PASS_RISK`/);
    assert.match(auditReceipt, /`PASS_WITH_ACKNOWLEDGED_RISKS`/);
    assert.match(auditReceipt, /`PASS \[tool-gap: <id>\]`/);
    assert.match(auditReceipt, /`reopened-Round-N`/);
    assert.match(auditReceipt, /`FAIL`, free text,\s+and un-normalized `PASS_RISK \[tool-gap: …\]` are rejected by the CLI/);
  });

  it('AX_GROUP_REVIEW_LEAVES_A_RECEIPT requires durable `## Review Rounds` entries with terminal tokens', () => {
    const reviewReceipt = readKit('axiom/process/ax-group-review-leaves-a-receipt.xml');
    assert.match(reviewReceipt, /`SDD_REVIEW_RECEIPT`/);
    assert.match(reviewReceipt, /`PASS_RISK`/);
    assert.match(reviewReceipt, /`reopened-Round-N`/);
    assert.match(reviewReceipt, /## Review\s+Rounds/);
    assert.match(reviewReceipt, /append-only/);
    assert.match(reviewReceipt, /Out-of-scope findings are\s+follow-up\/backlog\s+proposals, never a reopen/);
  });

  it('AX_AUDIT_HOOK reports recorded receipts vs due, and routes recorded-audit/due-review to code-review only', () => {
    const hook = readKit('axiom/process/ax-audit-hook.xml');
    assert.match(hook, /`due` once every ticket in the group is `\[x\] DONE` and no current group receipt exists/);
    assert.match(hook, /`recorded \(<verdict>\)`/);
    assert.match(hook, /`audit: recorded` with `review: due` → dispatch code-review only/);
    assert.match(
      hook,
      /`audit: recorded` with `review: due` → dispatch code-review only \(only the current state's code-review is missing\)/
    );
  });

  it('O-2: a reopened-Round-N receipt certifies the current re-closed state after re-audit/re-review, never a pre-reopen state', () => {
    const auditReceipt = readKit('axiom/process/ax-group-audit-leaves-a-receipt.xml');
    assert.match(
      auditReceipt,
      /`reopened-Round-N` only after a member was reopened into Round N and the re-closed current state\s+was re-audited/
    );
    assert.match(auditReceipt, /it certifies the current state, never the pre-reopen one/);

    const reviewReceipt = readKit('axiom/process/ax-group-review-leaves-a-receipt.xml');
    assert.match(
      reviewReceipt,
      /`reopened-Round-N` only after a blocking finding reopened a\s+member into Round N and the re-closed state was fully re-reviewed/
    );
    assert.match(reviewReceipt, /certifies the current state,\s+never the pre-reopen one/);
    assert.match(
      reviewReceipt,
      /`audit: recorded` \+ `review: due` means only that code-review is\s+missing/
    );

    const hook = readKit('axiom/process/ax-audit-hook.xml');
    assert.match(
      hook,
      /A `reopened-Round-N` receipt certifies the already re-audited\/re-reviewed state after Round N was re-executed and re-closed — never a promise to re-audit/
    );
    assert.match(hook, /until then the old receipt is stale and the group is `due` again/);
  });
});
