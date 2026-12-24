#!/usr/bin/env node

/**
 * charter CLI entrypoint
 */

// First, before any module that might start a program: see program-search.ts.
import './program-search';
import * as path from 'node:path';
import { CLIError, EXIT_CODE, run } from './index';
import { getFlag } from './flags';
import { installNetworkLinkGuard } from './network-link-guard';
import { installOutsideLinkGuard, knowsCurrentFolder } from './outside-link-guard';

// Before anything reads the repository: see network-link-guard.ts.
installNetworkLinkGuard();
// After it, so that this one's own look at a path goes through it.
const argv = process.argv.slice(2);
if (!knowsCurrentFolder()) {
  console.error('charter: the name of the current folder, or of one above it, is not valid text, so Charter cannot check where its links lead. Rename that folder.');
  process.exit(EXIT_CODE.RUNTIME_ERROR);
}
const config = getFlag(argv, '--config');
installOutsideLinkGuard({
  aiDir: getFlag(argv, '--ai-dir'),
  folders: [...['--path', '--root'].flatMap(flag => getFlag(argv, flag) ?? []), ...(config === undefined ? [] : [path.dirname(config)])],
  strictReads: argv.includes('adf') || argv.includes('bootstrap'),
});

run(argv)
  .then((exitCode) => {
    process.exitCode = exitCode;
  })
  .catch((err: unknown) => {
    if (err instanceof CLIError) {
      console.error(`charter: ${err.message}`);
      process.exitCode = err.exitCode;
      return;
    }

    const msg = err instanceof Error ? err.message : String(err);
    console.error(`charter: ${msg}`);
    process.exitCode = EXIT_CODE.RUNTIME_ERROR;
  });
