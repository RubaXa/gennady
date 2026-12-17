#!/usr/bin/env node
// @file: CLI command readability — deterministic readability check for chat/GitLab text.
// @consumers: gennady CLI, AI agents before posting/chat output
// @tasks: N/A

import { readFileSync } from 'node:fs';
import { checkReadability, type ReadabilitySurface } from '../../../shared/writing/readability.ts';
import { parseArgs } from '../../../shared/common/parse-args.ts';

/**
 * @purpose Run the readability CLI: read text from --text/--file/stdin and print JSON result.
 * @param [argv] Process argv (defaults to process.argv).
 * @returns Exit code 0 when readable, 1 on errors or invalid arguments.
 * @sideEffect Console: writes JSON result to stdout, errors to stderr.
 */
export async function run(argv: string[] = process.argv): Promise<number> {
  const args = parseArgs(argv, {
    text: { aliases: ['text'], takesValue: true },
    file: { aliases: ['file'], takesValue: true },
    surface: { aliases: ['surface'], takesValue: true },
  });
  const surfaceArg = String(args.surface ?? 'gitlab');
  if (surfaceArg !== 'gitlab' && surfaceArg !== 'chat') {
    console.info(
      JSON.stringify({ ok: false, error: 'INVALID_ARGS: --surface must be gitlab|chat' })
    );
    return 1;
  }
  const surface = surfaceArg as ReadabilitySurface;
  let text: string | undefined = args.text ? String(args.text) : undefined;
  if (!text && args.file) {
    try {
      text = readFileSync(String(args.file), 'utf8');
    } catch (cause) {
      console.info(
        JSON.stringify({
          ok: false,
          error: `cannot read file: ${cause instanceof Error ? cause.message : String(cause)}`,
        })
      );
      return 1;
    }
  }
  if (text === undefined) {
    if (!process.stdin.isTTY) {
      text = readFileSync(0, 'utf8');
    }
  }
  if (text === undefined || text.trim() === '') {
    console.info(
      JSON.stringify({ ok: false, error: 'INVALID_ARGS: provide --text, --file, or stdin' })
    );
    return 1;
  }
  const result = checkReadability(text, { surface });
  console.info(JSON.stringify(result));
  return result.ok ? 0 : 1;
}
