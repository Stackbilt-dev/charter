import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CLIOptions } from '../index';
import { adfCommand } from '../commands/adf';

const options: CLIOptions = { configPath: '.charter', format: 'json', ciMode: false, yes: false };

describe('adf create finds the entry a module already has', () => {
  let aiDir: string;
  beforeEach(() => {
    aiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-create-'));
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(aiDir, { recursive: true, force: true });
  });

  it.each([
    ['with triggers', 'ui.adf (Triggers on: React, CSS)'],
    ['with triggers and a budget', 'ui.adf (Triggers: React) [budget: 1200]'],
    ['with U+2028 in its triggers (#520)', 'ui.adf (Triggers on: React,\u2028CSS)'],
    ['with a path only', 'ui.adf'],
  ])('%s, and replaces it instead of adding a second one', async (_name, entry) => {
    const manifest = path.join(aiDir, 'manifest.adf');
    fs.writeFileSync(manifest, `ADF: 0.1\n\nON_DEMAND:\n  - api.adf (Triggers on: API)\n  - ${entry}\n`);
    expect(await adfCommand(options, ['create', 'ui', '--triggers', 'Vue', '--ai-dir', aiDir])).toBe(0);
    const items = fs.readFileSync(manifest, 'utf-8').split('\n').filter(l => l.includes('.adf'));
    expect(items).toEqual(['  - api.adf (Triggers on: API)', '  - ui.adf (Triggers on: Vue)']);
  });
});
