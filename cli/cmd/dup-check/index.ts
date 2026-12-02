// @file: CLI entry point — boots the dup-check command via dynamic import from gennady.ts.
// @consumers: gennady.ts

import { run } from './dup-check.cmd.ts';

process.exit(await run());
