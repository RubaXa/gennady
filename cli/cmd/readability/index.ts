#!/usr/bin/env node
// @file: Entry point for readability command.
// @consumers: gennady CLI
// @tasks: N/A

import { run } from './readability.cmd.ts';

process.exit(await run(process.argv));
