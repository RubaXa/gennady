---
name: workspace-permission-setup
description: Review workspace boundaries and minimize repeated authority requests for project actions without widening host permissions.
compatibility: opencode
---

# Workspace Permission Setup

1. Identify the intended repository, worktree, session and host. If an action belongs to another checkout, work in that checkout's authorized session. Keep the existing sandbox and existing denies. Report missing host capabilities accurately.
2. Confirm the assigned absolute root and full HEAD using `gennady verify --action local:workspace`. Append `--at ROOT SHA` to later discovery and local actions. Check assignment again on drift. Use scoped file tools for permitted reads and edits. For offline observations with disposable writes, preflight `gennady verify --action NAME --isolated --plan --at ROOT SHA`. Remove only `--plan` to run. Stop on unavailable isolation. Validate `sdd-log complete` with `--plan` before asking for a write. Run `gennady verify --actions` from the project. Inspect a named phase with `gennady verify --action NAME --plan`. Only run permitted local observations in the current sandbox. Keep existing gates and the approved workflow. Project manifests describe intent and can change in any checkout.
3. For a listed `host:NAME`, use its preflight. Correct missing prerequisites locally before asking. Inspect the current state before repeating a launch. Collect one product-scoped diagnostic with a bounded time range and redacted fields. Treat an unavailable provider as missing evidence. Do not substitute global logs, process attachment or system service changes.
4. For an external effect ask only for the exact operation on the target the user selected. Require the host to bind the trusted handler, artifact identity, canonical project, allowed arguments, session and expiry. Where a host lacks this boundary, use a manual handoff. Never create a persistent grant from a one-time answer, a command prefix or transcript frequency. Refusal ends the attempt. Recheck after a material change.
5. Verify both process status and the intended effect. Report what was observed, what remains unconfirmed and any operator decision needed. A product decision is separate from permission to execute.

Never authorize the checkout, a shell, a package manager, an interpreter, mutable scripts, Git hooks, wildcard commands or arbitrary network destinations outside the sandbox. Never edit host permission files automatically. If the user requests a policy review, show the exact scope, risk and revocation path before any change.
