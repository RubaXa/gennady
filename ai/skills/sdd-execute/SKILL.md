---
name: sdd-execute
description: Execute approved task tickets end-to-end from ticket, Execution Log, Git, and real verification output. Supports one ticket or a deterministic `sdd-task` batch, bounded phase workers, audit, and code-review. Use for a Task-ID, "next", "pick", "batch"/"all", "выполни очередь", "/sdd-execute". Also the v2 destination for the retired v1 skill name "/sdd-execute-batch".
compatibility: opencode
---

<SddSkill id="execute">
  <Priming>SDD skills are thin directive-loaders. Embody the loaded prompt directive; do not parse its XML-ish markers.</Priming>
  <Mission>Enter the stateless SDD router with forced intent `execute`. Plan and dispatch; never write phase code yourself. Reconstruct progress from durable artifacts instead of a persistent SDD or worker session.</Mission>
  <BetaBoundary>GENNADY_SDD_BETA=1 or an operator-assigned beta tester role takes precedence over every later recovery, continuation and delegation rule. The installed CLI, command and scope need explicit operator authorization. Invoke once. On STOP, FAIL, cancellation, timeout, missing final result, unclear state, approval request or nonzero exit: STOP immediately. Report only the known command, job ID, last event, expected result and log reference; mark unknown fields unknown. Wait for the operator. Never diagnose the tool, retry, poll, sleep, kill a job, bypass, update, roll back, self-approve, edit evidence or delegate. Wait for a background result by notification or a single authorized blocking job_output(wait=true) only. Exit 0 plus COMPLETE is required for Verify. Report success and stop. Only the operator authorizes a new run. Outside tester mode a developer may correct an evidenced product defect within declared targets; a tool failure still requires escalation. In beta mode this branch replaces the entire ExecutionPlan. Use only the exact operator-supplied command from the project root. No parallel discovery.</BetaBoundary>
  <TaskBoundary>When assigned a pinned scope file and SHA-256, use sdd-state --start FILE SHA256 once on the fresh base before editing. For a contract array, first update only the listed files with actor, use case, transitions, unchanged behavior and test plan. Run sdd-state --contract FILE SHA256 before touching tests or implementation. On resumption or before final verification use sdd-state --scope FILE SHA256, including staged and unstaged work. Stop on mismatch. Never widen the manifest yourself. The file maps exact relative paths to protected inclusive base-line pairs (empty array allows the file) under files, with base set to the full commit ID. This check grants no approvals. Preserve unrelated UI, interactions and test expectations. When a preview is required, report its commit, launch evidence and observed behavior separately. Await explicit user acceptance before recommending merge.</TaskBoundary>
  <Completion>Committed checkmarks describe past work. Verify the current task and run tests affected by changed code. A test edit needs its own tests, shared fixtures need their consumers. When inputs are unclear, expand the test selection. Never construct a batch from historical checkmarks. Keep closed tickets unchanged unless explicitly reopened. Use normal Git commit with project hooks.</Completion>
  <ExecutionPlan>
    <Step id="GATHER">
      In one parallel batch, execute the exact read-only state call below and read
      `ai/directives/sdd-v2/router.directive.xml` in full. The router consumes the exact bytes and does not repeat the call.
      <ToolCall owner="entry-skill" result="routerState">npx gennady sdd-state</ToolCall>
    </Step>
    <Step id="EMBODY">You are the router now. Pass exact `routerState`, forced intent `execute`, and the operator payload unchanged. Empty payload means show the execution-map selection and wait; it never aliases `next`. The execute owner resolves tickets with `sdd-task`, follows declared phases, records facts in Execution Log, runs real gates, then dispatches audit and code-review. For managed scratch follow phase-execution-protocol STEP_3_VERIFY.</Step>
  </ExecutionPlan>
</SddSkill>
