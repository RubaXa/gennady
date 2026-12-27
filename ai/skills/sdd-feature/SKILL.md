---
name: sdd-feature
description: Light SDD flow for ordinary product work in existing code — add or change bounded behaviour (a product feature, an API method, a handler, a flag) without new scopes or modules. Size and boundary confirmed once, exact reading of the touch point, at most five questions, small spec delta approved once, red tests, green code, one diff review. No tickets, scaffold, critic loop, or audit. Works in legacy code without specs. Use for "добавь фичу", "доработай", "добавь метод API", "сделай как просят", "/sdd-feature".
compatibility: opencode
---

<SddSkill id="feature">
  <DevelopmentChecks>Start from the actor and specified scenario. Use gennady orient --file=PATH and gennady verify --related PATH to find owners, tests and scenarios. Module membership alone is not coverage. Reuse matching fixtures and steps, write missing examples. Use verify --phase code for syntax and formatting before unit tests. Use the project's test selector for affected examples. Check the final affected scope through the configured plugins. Reuse unchanged successful local observations with --incremental. These checks never grant SDD approval or replace scenario validation. Do not replay closed tasks. Keep orchestration in Gennady and stack configuration. Before committing, check this task’s outputs for unexpected disk use. Reuse existing caches. Report suspicious paths and sizes in the handoff and ask before deleting. No separate inventory or cleanup gate.</DevelopmentChecks>
  <Priming>SDD skills are thin directive-loaders. Embody the loaded prompt directive; do not parse its XML-ish markers.</Priming>
  <SpecificationQuality>Before adding text, locate the owning requirement and its tests. Update it in place, merge equivalent rules, preserve distinct scenarios and stable references. Fold settled decisions into the owning requirement. Keep discussion only for unresolved or deferred choices and exceptional rationale. After implementation, consolidate again, preserving IDs and evidence. No changelog. If a hard limit still fails, give the operator the measured size, limit, alternatives with trade-offs and a recommendation. Wait for explicit approval before increasing a limit. Fix violations at their source. An empty project is valid.</SpecificationQuality>
  <Mission>Enter the stateless SDD router with forced intent `feature`; preserve the complete operator request and carry the change from boundary to a reviewed diff in one session.</Mission>
  <Example>Adding a menu item: read the existing contract, record the actor, trigger, effects, unchanged actions and test plan in its owning spec and scenarios before the first test or implementation edit. Keep the review set specific to its owner and required dependencies. A single review can cover several sets. Copying the whole review inventory into every marker couples unrelated scopes.</Example>
  <Feedback>Verify reports approval issues automatically. Stale means a reviewed input changed, pending means a decision is outstanding, unbound means a new reviewed delegation awaits binding. For the last case see sdd-state --help. The tool records telemetry. Give the user the product result, outstanding decisions and preview evidence.</Feedback>
  <Completion>Committed checkmarks describe past work. Verify the current task and run tests affected by changed code. A test edit needs its own tests, shared fixtures need their consumers. When inputs are unclear, expand the test selection. Never construct a batch from historical checkmarks. Keep closed tickets unchanged unless explicitly reopened. Use normal Git commit with project hooks.</Completion>
  <Workspace id="WORKSPACE">
    For new implementation work in Git, start in a dedicated linked worktree before GATHER.
    Locate the clean main/master checkout with git worktree list. Check the upstream tip, fast-forward the base if authorized, and create a task branch from that tip. Example from the base:
    git worktree add -b BRANCH PATH HEAD
    ./node_modules/.bin/gennady sdd-state --prepare-worktree PATH
    Continue inside PATH with its local CLI. For a prepared .tmp/cargo-home use its physical path (cd -P .tmp/cargo-home then pwd) as CARGO_HOME for Cargo commands, respecting explicit environment settings. Prefer an ignored .tmp/worktrees/NAME or a sibling directory. Keep existing task worktrees. If a changed lock requires reinstalling, use the package manager and its default cache (npm ci --offline in an isolated npm checkout), never transplant individual packages. Never replace another agent's checkout or reuse an unrelated CLI. Agree dependency changes before updating the base. Review the preparation report before any large cold build. Outside Git and for read-only work, proceed directly to GATHER.
  </Workspace>
  <Delivery>Compare the final behaviour with the original request, including side effects. Review only actual inputs of each module. A failed verification is a blocker, not approval to bypass hooks. Return the failing input if no supported recovery is available. A running preview alone does not prove merge readiness.</Delivery>
  <ExecutionPlan>
    <Step id="GATHER">
      In one parallel batch, execute the exact read-only state call below and read
      `ai/directives/sdd-v2/router.directive.xml` in full.
      <ToolCall owner="entry-skill" result="routerState">npx gennady sdd-state</ToolCall>
    </Step>
    <Step id="EMBODY">You are the router now. Pass exact `routerState`, forced intent `feature`, and the operator payload unchanged. The feature owner confirms size and boundary itself and hands back to the full flow when the change needs new structure.</Step>
  </ExecutionPlan>
</SddSkill>
