#!/usr/bin/env node

/**
 * charter CLI entrypoint
 */

// First, before any module that might start a program: see program-search.ts.
import './program-search';
import { CLIError, EXIT_CODE, run } from './index';
import { installNetworkLinkGuard } from './network-link-guard';

// Before anything reads the repository: see network-link-guard.ts.
installNetworkLinkGuard();

run(process.argv.slice(2))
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
