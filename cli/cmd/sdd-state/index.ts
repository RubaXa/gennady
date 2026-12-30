// @file: Entry point for the gennady sdd-state command — dynamic import trigger.
// @spec: CLI-SDD-STATE
// @consumers: gennady.ts

if (process.argv[3] === '--release-merged') {
  const { releaseMerged } = await import('./release-merged.ts');
  const apply = process.argv.length === 5 && process.argv[4] === '0';
  const result = releaseMerged(process.cwd(), apply);
  if (result.length) console.info(JSON.stringify(result));
} else if (process.argv[3] === '--package-update') {
  try {
    if (process.argv.length !== 5) throw Error('Supply one local package archive');
    const { packageUpdate } = await import('./package-update.ts');
    console.info(JSON.stringify(packageUpdate(process.cwd(), process.argv[4]!)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Package comparison unavailable');
    process.exitCode = 1;
  }
} else if (process.argv[3] === '--handoff') {
  try {
    if (process.argv.length !== 5) throw new Error('Supply the integration ref');
    const { handoff } = await import('./handoff.ts');
    console.info(JSON.stringify(handoff(process.cwd(), process.argv[4]!)));
  } catch (error) {
    console.error('STOP: ' + (error instanceof Error ? error.message : 'Handoff unavailable'));
    process.exitCode = 1;
  }
} else if (process.argv[3] === '--parallel') {
  try {
    if (process.argv.length !== 5) throw new Error('Supply the integration ref');
    const { parallelChanges } = await import('./parallel.ts');
    console.info(JSON.stringify(parallelChanges(process.cwd(), process.argv[4]!)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Parallel status unavailable');
    process.exitCode = 1;
  }
} else if (process.argv[3] === '--prepare-worktree') {
  try {
    if (process.argv.length > 5) throw new Error('Supply one task worktree path');
    const { prepareWorktree, suggestWorktree } = await import('./worktree.ts');
    console.info(
      JSON.stringify(
        process.argv[4]
          ? prepareWorktree(process.cwd(), process.argv[4])
          : suggestWorktree(process.cwd())
      )
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Worktree preparation failed');
    process.exitCode = 1;
  }
} else if (['--review-patch', '--approvals'].includes(process.argv[3])) {
  const { stagedReviewPatch, approvalReport } = await import('../../../shared/sdd/delegation.ts');
  try {
    if (process.argv[3] === '--review-patch')
      process.stdout.write(stagedReviewPatch(process.cwd(), process.argv.slice(4)));
    else {
      const report = approvalReport(process.cwd());
      console.info(JSON.stringify(report));
      if (report.issues.length) process.exitCode = 1;
    }
  } catch (error) {
    console.error(
      '[sdd-state] ' + (error instanceof Error ? error.message : 'Approval check unavailable')
    );
    process.exitCode = 1;
  }
} else if (['--start', '--contract', '--scope'].includes(process.argv[3])) {
  const { checkScope } = await import('./scope.ts');
  const result = checkScope(process.cwd(), process.argv.slice(3));
  console.info(JSON.stringify(result));
  if (result.status === 'STOP') process.exitCode = 1;
} else await import('./sdd-state.cmd.ts');
