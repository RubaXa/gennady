// @file: Help for the unified target verify command.
// @spec: CLI-VERIFY
// @consumers: help command

/** @purpose Print public target verify usage and terminal semantics. */
export function printHelp(): void {
  console.info('gennady verify — plan and run one phase through the unified Verify engine');
  console.info('');
  console.info('Usage:');
  console.info(
    '  gennady verify --action host:NAME --after denied|unchanged|unconfirmed|missing-tool|missing-artifact|nonzero   Classify a prior attempt without replay.'
  );
  console.info(
    '  gennady verify --action local:workspace    Read current checkout identity and short Git status.'
  );
  console.info(
    '  Append --at ABSOLUTE_ROOT FULL_HEAD to --action or --actions to reject checkout drift. Never switches directory or grants permissions.'
  );
  console.info(
    '  gennady verify --action NAME --isolated [--plan] --at ABSOLUTE_ROOT FULL_HEAD   Offline observation with disposable writes. Fails closed without a nested sandbox.'
  );
  console.info('  gennady verify --actions    Discover configured phases and external operations.');
  console.info(
    '  gennady verify --action NAME [--plan]    Local observations only, current sandbox. host:NAME checks prerequisites only and never grants access.'
  );
  console.info(
    '  npx gennady verify --phase PHASE --filter NAME   Run a test selection through a configured runner. Empty selection fails.'
  );
  console.info(
    '  npx gennady verify --related <source|test|spec> [...]   Show links without executing tests.'
  );
  console.info(
    '  npx gennady verify --phase=<phase> --incremental   Reuse matching local success only. Optional ready-preflight runs before a fresh ready build.'
  );
  console.info('  npx gennady verify --phase=<phase> [--json]');
  console.info('  npx gennady verify --plan --json [--phase=<phase>] [--incremental]');
  console.info('');
  console.info('  Text is the default execution report; --json emits the stable machine report.');
  console.info(
    '  --plan never spawns a step or mutates the workspace; without --phase it selects full.'
  );
  console.info(
    '  Normal runs may apply only preset-declared bounded repair steps; there is no fix command.'
  );
  console.info(
    '  The built-in ci selector observes one exact pushed HEAD pipeline read-only; it never mutates provider state.'
  );
  console.info('  Scope is the complete repository; SDD task scope belongs to gennady sdd-verify.');
  console.info('');
  console.info(
    'Exit codes: 0 pass/plan · 1 terminal non-pass · 4 invocation/planning/config error'
  );
  console.info('            130 SIGINT · 143 SIGTERM (after cooperative restore)');
}
