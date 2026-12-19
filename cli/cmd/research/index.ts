// @file: Entry point for research command.
// @consumers: gennady CLI
// @tasks: N/A

import { run } from './research.cmd.ts';

process.exit(await run(process.argv));
