---
name: sdd-bugfix
description: Light SDD flow for a defect — locate the cause, take the spec verdict before the test, red regression test, minimal green fix, check the result against the specs, short report. No tickets, plan approval, or reviewer subagents; the operator is asked only when the spec is silent or conflicts. Works in legacy code without specs. Use for "исправь баг", "почини", "падает", "bugfix", a single review finding, "/sdd-bugfix". Also the v2 destination for the retired v1 skill name "/sdd-fix". For a desynced spec ⟷ ticket ⟷ code triangle or an open ticket use /sdd-reconcile.
compatibility: opencode
---

<SddSkill id="fix">
  <Priming>SDD skills are thin directive-loaders. Embody the loaded prompt directive; do not parse its XML-ish markers.</Priming>
  <Mission>Enter the stateless SDD router with forced intent `fix`; preserve the complete bug report or finding and carry it from cause to a green regression test in one session.</Mission>
  <Workspace id="WORKSPACE">
    For new implementation work in Git, start in a dedicated linked worktree before GATHER.
    Locate the clean main/master checkout with git worktree list. Check the upstream tip, fast-forward the base if authorized, and create a task branch from that tip. Example from the base:
    For a suggested free PATH run ./node_modules/.bin/gennady sdd-state --prepare-worktree before creating the branch. Keep existing worktrees. Scratch files are separate.
    git worktree add -b BRANCH PATH HEAD
    ./node_modules/.bin/gennady sdd-state --prepare-worktree PATH
    Continue inside PATH with its local CLI. For a prepared .tmp/cargo-home use its physical path (cd -P .tmp/cargo-home then pwd) as CARGO_HOME for Cargo commands, respecting explicit environment settings. Keep existing task worktrees. If a changed lock requires reinstalling, use the package manager and its default cache (npm ci --offline in an isolated npm checkout), never transplant individual packages. Never replace another agent's checkout or reuse an unrelated CLI. Agree dependency changes before updating the base. Review the preparation report before any large cold build. Outside Git and for read-only work, proceed directly to GATHER.
  </Workspace>
  <Delivery>Compare real actions and outcomes with the original request. Escalate lost actions or narrower conditions even if the new tests and spec agree. Separate missing data from zero. A failed verification is a blocker, not approval to bypass hooks. Return the failing input if no supported recovery is available. A running preview alone does not prove merge readiness.</Delivery>
  <WorkspaceActions>Confirm the assigned checkout with gennady verify --action local:workspace first. Discover with gennady verify --actions. Bind later observations to the assigned absolute root and full HEAD with --at ROOT SHA. On mismatch stop and recheck the assignment. Use the host's scoped file tools for permitted reads and edits. For permitted local observations use gennady verify --action NAME in the current sandbox. Prefer --isolated --plan then --isolated before --at for offline checks needing only disposable writes. Never drop a requested restriction on failure. Keep required SDD and incremental gates unchanged. Before phase verification use orient --coverage --task TICKET --phase PHASE --stage phase-exit to catch mapping gaps. Validate sdd-log complete with --plan before requesting a write. For listed host:NAME run its preflight before asking. Fix missing tools or artifacts locally. Use an existing scoped host adapter for the single external effect. Never elevate project commands, grant interpreter prefixes, chain privileged operations or reuse one-shot consent. After a host failure use --after with the observed reason from verify --help. On refusal or unchanged evidence, stop retries. Use one bounded product diagnostic instead of system logs, debuggers or service restarts. Report unavailable evidence. Verify exit status and the observed effect separately.</WorkspaceActions>
  <DevelopmentChecks>Select linked tests by exact suite or scenario. Use gennady verify --phase PHASE --filter NAME. Recheck the failing selection first. Review the contract and exercise the changed action before the expensive final run. Let ready own the broad checks once. Keep logs outside the checkout and preserve the command exit code. Inspect the actual pending checks with gennady verify --phase ready --incremental --plan --json. If inputs change mid-check, preserve both versions, reconcile and rerun. For an existing Gennady preview use the project's preview entry with --status, then --inspect. Follow gennady preview --help for one reversible interaction and its new visible outcome. Missing permission → offer grant or defer. UNCONFIRMED → inspect before any retry. For scrolling, require content displacement during a real refresh. For row motion, inspect intermediate positions and overlapping content. Window updates alone prove neither. A measurement covers only that interaction.</DevelopmentChecks>
  <ExecutionPlan>
    <Step id="GATHER">
      In one parallel batch, execute the exact read-only state call below and read
      `ai/directives/sdd-v2/router.directive.xml` in full.
      <ToolCall owner="entry-skill" result="routerState">npx gennady sdd-state</ToolCall>
    </Step>
    <Step id="EMBODY">You are the router now. Pass exact `routerState`, forced intent `fix`, and the operator payload unchanged. The fix owner takes the spec verdict itself and hands a behaviour change to the feature flow.</Step>
  </ExecutionPlan>
</SddSkill>
