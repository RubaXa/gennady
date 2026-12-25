// @file: research command help output.
// @consumers: help command, gennady.ts per-command help
// @tasks: N/A

/**
 * @purpose Print CLI help for the research command.
 * @sideEffect Console: writes help text to stdout.
 */
export function printResearchHelp(): void {
  console.info('gennady research — persistent markdown graph knowledge base for review research');
  console.info('');
  console.info('Usage:');
  console.info('  npx gennady research init [--root <dir>]');
  console.info('  npx gennady research reindex [--full] [--check] [--root <dir>]');
  console.info(
    '  npx gennady research search "<query>" [--scope knowledge|all|precedents|sources] [--limit N] [--neighbors]'
  );
  console.info(
    '  npx gennady research brief "<question>" [--scope knowledge|all] [--budget N] [--format json|markdown]'
  );
  console.info('  npx gennady research clusters [query]   (dynamic clusters over knowledge)');
  console.info('  npx gennady research show <ID> [--format json|markdown]');
  console.info('  npx gennady research links <ID> [--depth N] [--rel <rel>] [--json]');
  console.info('  npx gennady research add --type <type> --title "<title>" [--summary "..."] ...');
  console.info('  npx gennady research upsert --stdin < input.json  (or --input <file|-> | flags)');
  console.info('  npx gennady research link <from> <relation> <to>');
  console.info(
    '  npx gennady research ingest <research.md> [--report <dir>] [--ref <ref>] [--repo <path>] [--commit <sha>] [--researched <ISO>] [--with-sources]'
  );
  console.info(
    '  npx gennady research freshness [--scope knowledge|all|precedents] [--now <ISO>] [--verify-days 30] [--stale-days 90] [--no-repo]'
  );
  console.info('  npx gennady research verify <ID> [--date <ISO>]');
  console.info('  npx gennady research repair [--dry-run] [--root <dir>]');
  console.info('  npx gennady research import <file-or-dir> [--ref <ref>]');
  console.info('  npx gennady research validate | lint | stats');
  console.info('');
  console.info('Default scope is depersonalized knowledge; precedents/sources are explicit.');
  console.info('Default root: ~/.gennady/review-research (override with --root <dir>).');
  console.info('Output is deterministic JSON; use --format markdown for brief/show.');
  console.info(
    'Query syntax: words (AND), "phrase", -exclude, tag:, type:, status:, confidence:, rel:'
  );
  console.info('Search also expands taxonomy aliases (RU/EN) and graph neighbors on demand.');
}
