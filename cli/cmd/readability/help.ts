// @file: readability command help output.
// @consumers: help command
// @tasks: N/A

/**
 * @purpose Print CLI help for the readability command.
 * @sideEffect Console: writes help text to stdout.
 */
export function printHelp(): void {
  console.info('gennady readability — check human-readability of a chat/GitLab message');
  console.info('');
  console.info('Usage:');
  console.info('  npx gennady readability --text "<markdown>" [--surface gitlab|chat]');
  console.info('  npx gennady readability --file <path> [--surface gitlab|chat]');
  console.info('  npx gennady readability --surface gitlab < message.md');
  console.info('');
  console.info('Checks visible part (before <details>) for length, line/paragraph size,');
  console.info(
    'raw file:line refs, internal machine tokens, pipe-chain walls, code/diagram limits.'
  );
  console.info('Outputs JSON { ok, surface, issues[], metrics }; exit != 0 when errors are found.');
}
