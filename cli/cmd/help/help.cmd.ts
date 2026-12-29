// @file: CLI command: help
// @spec: CLI
// @consumers: N/A

console.info('Gennady CLI');
console.info('');
console.info('Usage:');
console.info('  npx gennady [command] [options]');
console.info('');
console.info('Commands:');
console.info('  commit            Generate commit message from staged changes');
console.info('  cat               Display file contents as XML or Markdown');
console.info('  review            Review staged changes using AI models');
console.info('  vcs-reply         Post replies to GitLab MR discussions from stdin');
console.info('  inbox             List actionable GitLab merge requests with delta tracking');
console.info('  inbox-context     Gather full MR context (worktree, changeset, threads) as JSON');
console.info('  vcs-worktree      Prepare a read-only git worktree for MR review');
console.info('  vcs-approve       Approve GitLab merge request via API');
console.info('  review-verify     Build verification prompt from open GitLab MR or GitHub PR');
console.info(
  '  review-issues     Build XML issues artifact from GitLab MR or GitHub PR discussions'
);
console.info(
  '  resolve-conflicts Build confidence-aware merge-conflict resolution prompt from active git merge'
);
console.info('  remote-console    Mirror browser console output into local stdout');
console.info(
  '  lint              Validate JS/TS: headers, contracts, scoped decisions; --scope all strengthens owned policy'
);
console.info(
  '  sync              Synchronize v2 ai/directives/ (refuses an SDD v1 consumer before writes)'
);
console.info(
  '  sync-skills       Synchronize v2 SDD skills (refuses v1; --with-directives is opt-in)'
);
console.info(
  '  agent-mon         Interactive terminal dashboard for monitoring active AI agent sessions'
);
console.info(
  '  orient            Navigate file headers/DBC; --coverage queries declared SDD obligations'
);
console.info('  sdd-orient        Show one spec or scope neighbourhood in the SDD graph');
console.info('  preview           Launch one verified macOS preview through the project adapter');
console.info('  sdd-state         Report deterministic project SDD state and readiness');
console.info('  sdd-check         Check SDD artifacts; --coverage diagnoses declared ownership');
console.info('  sdd-extract       Extract one anchored section from an SDD artifact');
console.info('  sdd-new           Scaffold one SDD v2 artifact');
console.info('  sdd-verify        Phase or batch Verify with live progress and first-error STOP');
console.info('  sdd-artifacts     Inspect or run synchronous disposable SDD scratch');
console.info(
  '  verify            Discover --actions or run one Verify phase with text or JSON report'
);
console.info(
  '  rules             Read-only embedded rule inventory, detail, and scoped resolution'
);
console.info(
  '  sdd-log           Phase events, pending ticket/module decisions, operator verdict, bounded replan'
);
console.info('  sdd-sync          Propagate ticket status into task trackers');
console.info('  sdd-task          Show the phase-aware execution map or one ticket phase context');
console.info('  sdd-migrate       Run deterministic SDD v1-to-v2 migration steps');
console.info(
  '  agents-rules      Print usage instructions for AI agents (navigate public entities, DBC contracts, file headers)'
);
console.info('  run               Run a task via an AI agent engine (opencode)');
console.info(
  '  testcov           Visual test coverage tree (JS/TS, Swift/xccov, Rust/llvm-cov auto-detection)'
);
console.info(
  '  yagni             Flag added/changed symbols with fewer than 2 production-code usages'
);
console.info('');
console.info('Examples:');
console.info('  npx gennady');
console.info('  npx gennady commit');
console.info('  npx gennady cat "./src/**/*.js" --output=md');
console.info('  npx gennady <command> --help  (per-command help)');
