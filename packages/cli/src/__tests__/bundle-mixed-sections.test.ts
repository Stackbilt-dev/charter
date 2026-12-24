/** #546: a bundle left out a module's section when another module had it in a different form. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { adfCommand } from '../commands/adf';
import type { CLIOptions } from '../index';

const options: CLIOptions = { configPath: '.charter', format: 'text', ciMode: false, yes: true };
let tmp: string;
let cwd: string;
beforeEach(() => {
  cwd = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-bundle-mixed-'));
  process.chdir(tmp);
  fs.mkdirSync('.ai');
  fs.writeFileSync('.ai/manifest.adf', 'ADF: 0.1\n\nDEFAULT_LOAD:\n  - core.adf\n  - state.adf\n');
  fs.writeFileSync('.ai/core.adf', 'ADF: 0.1\n\nCONTEXT:\n  - from core\n');
  fs.writeFileSync('.ai/state.adf', 'ADF: 0.1\n\nCONTEXT:\n  - NEVER lose this\n  - ```sh\n    make\n    ```\n');
});
afterEach(() => {
  vi.restoreAllMocks();
  process.chdir(cwd);
  fs.rmSync(tmp, { recursive: true, force: true });
});

it.each([[['bundle', '--task', 'x']], [['context', '--keywords', 'x', '--bundle']]])('adf %j prints both sections', async (args) => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  expect(await adfCommand(options, args)).toBe(0);
  expect(log.mock.calls.flat().join('\n').replace(/📋 /g, '')).toContain(
    'CONTEXT:\n  - from core\n\nCONTEXT:\n  - NEVER lose this\n  - ```sh\n    make\n    ```\n');
});
