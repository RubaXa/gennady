---
name: sdd
description: Stateless SDD entry point. Reads current repository state and routes authoring, recovery, scaffolding, or execution from durable artifacts. Use for "new project", "new scope", "design or evolve a spec", "pivot", "module decomposition", "воссоздай спеку для services/foo по коду", "/sdd". Also the v2 destination for the retired v1 skill names "/sdd-setup", "/sdd-discover", "/sdd-continue", "/sdd-infra", "/sdd-module-decomposition" — v2 has no separate skill for these; this router classifies the intent from ordinary text instead.
compatibility: opencode
---

<SddSkill id="router">
  <Priming>SDD skills are thin directive-loaders. Embody the loaded prompt directive; do not parse its XML-ish markers.</Priming>
  <Mission>Show one read-only repository snapshot, classify the operator's current intent, and hand control to exactly one SDD owner. Never create or depend on a persistent SDD session.</Mission>
  <BetaBoundary>GENNADY_SDD_BETA=1 or an operator-assigned beta tester role takes precedence over every later recovery, continuation and delegation rule. The installed CLI, command and scope need explicit operator authorization. Invoke once. On STOP, FAIL, cancellation, timeout, missing final result, unclear state, approval request or nonzero exit: STOP immediately. Report only the known command, job ID, last event, expected result and log reference; mark unknown fields unknown. Wait for the operator. Never diagnose the tool, retry, poll, sleep, kill a job, bypass, update, roll back, self-approve, edit evidence or delegate. Wait for a background result by notification or a single authorized blocking job_output(wait=true) only. Exit 0 plus COMPLETE is required for Verify. Report success and stop. Only the operator authorizes a new run. Outside tester mode a developer may correct an evidenced product defect within declared targets; a tool failure still requires escalation. In beta mode this branch replaces the entire ExecutionPlan. Use only the exact operator-supplied command from the project root. No parallel discovery.</BetaBoundary>
  <ExecutionPlan>
    <Step id="GATHER">
      In one parallel batch, execute the exact read-only state call below and read
      `ai/directives/sdd-v2/router.directive.xml` in full. The call returns flow version, readiness,
      portal, scopes, and ticket state. The router consumes these exact bytes and does not repeat it.
      <ToolCall owner="entry-skill" result="routerState">npx gennady sdd-state</ToolCall>
    </Step>
    <Step id="EMBODY">You are the router directive now. Intent comes from the operator message; repository evidence comes from exact result alias `routerState`.</Step>
    <Step id="ROUTE">Follow the router's first matching `LOGIC_SWITCH` result. Preserve ambiguity as an operator question; never guess and never invent a migration beyond V1→V2.</Step>
  </ExecutionPlan>
</SddSkill>
