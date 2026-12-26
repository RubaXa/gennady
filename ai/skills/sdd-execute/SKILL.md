---
name: sdd-execute
description: Execute approved task tickets end-to-end from ticket, Execution Log, Git, and real verification output. Supports one ticket or a deterministic `sdd-task` batch, bounded phase workers, audit, and code-review. Use for a Task-ID, "next", "pick", "batch"/"all", "выполни очередь", "/sdd-execute". Also the v2 destination for the retired v1 skill name "/sdd-execute-batch".
compatibility: opencode
---

<SddSkill id="execute">
  <Priming>SDD skills are thin directive-loaders. Embody the loaded prompt directive; do not parse its XML-ish markers.</Priming>
  <Mission>Enter the stateless SDD router with forced intent `execute`. Plan and dispatch; never write phase code yourself. Reconstruct progress from durable artifacts instead of a persistent SDD or worker session.</Mission>
  <BetaBoundary>GENNADY_SDD_BETA=1 or an operator-assigned beta tester role takes precedence over every later recovery, continuation and delegation rule. The installed CLI, command and scope need explicit operator authorization. Invoke once. On STOP, FAIL, cancellation, timeout, missing final result, unclear state, approval request or nonzero exit: STOP immediately. Report only the known command, job ID, last event, expected result and log reference; mark unknown fields unknown. Wait for the operator. Never diagnose the tool, retry, poll, sleep, kill a job, bypass, update, roll back, self-approve, edit evidence or delegate. Wait for a background result by notification or a single authorized blocking job_output(wait=true) only. Exit 0 plus COMPLETE is required for Verify. Report success and stop. Only the operator authorizes a new run. Outside tester mode a developer may correct an evidenced product defect within declared targets; a tool failure still requires escalation. In beta mode this branch replaces the entire ExecutionPlan. Use only the exact operator-supplied command from the project root. No parallel discovery.</BetaBoundary>
  <ExecutionPlan>
    <Step id="GATHER">
      In one parallel batch, execute the exact read-only state call below and read
      `ai/directives/sdd-v2/router.directive.xml` in full. The router consumes the exact bytes and does not repeat the call.
      <ToolCall owner="entry-skill" result="routerState">npx gennady sdd-state</ToolCall>
    </Step>
    <Step id="EMBODY">You are the router now. Pass exact `routerState`, forced intent `execute`, and the operator payload unchanged. Empty payload means show the execution-map selection and wait; it never aliases `next`. The execute owner resolves tickets with `sdd-task`, follows declared phases, records facts in Execution Log, runs real gates, then dispatches audit and code-review. For managed scratch follow phase-execution-protocol STEP_3_VERIFY.</Step>
  </ExecutionPlan>
</SddSkill>
