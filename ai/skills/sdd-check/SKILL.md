---
name: sdd-check
description: Verify SDD workflow integrity — run mechanical checks over one ticket, an authoring spec, or the whole project (anchors, structure, Task-ID, fabricated DONE, broken spec links). Read-only except conservative whitespace auto-fix in --spec --authoring. Use for "проверь sdd", "sdd-check", "verify workflow", "целостность спек/тасков", "/sdd-check".
compatibility: opencode
---

<SddSkill id="check">
  <Priming>
    Unlike the other skills, `check` does not load a directive — the logic lives entirely in the `sdd-check`
    tool (`shared/sdd/check.ts`). The skill runs the tool and surfaces its ESLint-style findings.
  </Priming>

  <SpecificationQuality>Before adding text, locate the owning requirement and its tests. Update it in place, merge equivalent rules, preserve distinct scenarios and stable references. Fold settled decisions into the owning requirement. Keep discussion only for unresolved or deferred choices and exceptional rationale. After implementation, consolidate again, preserving IDs and evidence. No changelog. If a hard limit still fails, give the operator the measured size, limit, alternatives with trade-offs and a recommendation. Wait for explicit approval before increasing a limit. Fix violations at their source. An empty project is valid.</SpecificationQuality>
  <Mission>Run the deterministic mechanical audit and report. This skill has NO directive to embody — it is a thin reporter over the `sdd-check` tool. It is read-only except that `--spec --authoring` conservatively normalizes trivial whitespace/indentation in the selected draft; it never invents content (routing semantic fixes to `/sdd-reconcile` is the operator's call).</Mission>

  <BetaBoundary>GENNADY_SDD_BETA=1 or an operator-assigned beta tester role takes precedence over every later recovery, continuation and delegation rule. The installed CLI, command and scope need explicit operator authorization. Invoke once. On STOP, FAIL, cancellation, timeout, missing final result, unclear state, approval request or nonzero exit: STOP immediately. Report only the known command, job ID, last event, expected result and log reference; mark unknown fields unknown. Wait for the operator. Never diagnose the tool, retry, poll, sleep, kill a job, bypass, update, roll back, self-approve, edit evidence or delegate. Wait for a background result by notification or a single authorized blocking job_output(wait=true) only. Exit 0 plus COMPLETE is required for Verify. Report success and stop. Only the operator authorizes a new run. Outside tester mode a developer may correct an evidenced product defect within declared targets; a tool failure still requires escalation. In beta mode this branch replaces the entire ExecutionPlan. Use only the exact operator-supplied command from the project root. No parallel discovery.</BetaBoundary>
  <ExecutionPlan>
    <Step id="RUN">
      If the operator named a Task-ID / ticket path → `npx gennady sdd-check --task <path>`.
      Otherwise (whole project) → `npx gennady sdd-check --all`.
    </Step>
    <Step id="REPORT">
      Relay the findings verbatim grouped by file (`file: severity: code  message`) plus the one-line summary,
      and the exit code (0 clean · 1 errors). On errors, name the likely entry point to fix them: spec/code drift →
      `/sdd-reconcile`; an artifact needing a blind-spot pass → `/sdd-critic`. Do NOT fix anything here.
    </Step>
  </ExecutionPlan>
</SddSkill>
