import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { detectTsconfigAliases } from '../commands/blast';

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-alias-'));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('tsconfig aliases for blast', () => {
  it('resolves paths relative to the config when baseUrl is absent', () => {
    fs.writeFileSync(path.join(root, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { paths: { '@/*': ['./src/*'] } },
    }));
    expect(detectTsconfigAliases(root)).toEqual({ '@/': 'src' });
  });

  it('keeps inherited paths relative to the config that declared them', () => {
    fs.mkdirSync(path.join(root, 'config'));
    fs.writeFileSync(path.join(root, 'config', 'base.json'), JSON.stringify({
      compilerOptions: { paths: { 'lib/*': ['./lib/*'] } },
    }));
    fs.writeFileSync(path.join(root, 'tsconfig.json'), JSON.stringify({
      extends: './config/base.json',
      compilerOptions: { paths: { '@/*': ['./src/*'] } },
    }));
    expect(detectTsconfigAliases(root)).toEqual({ 'lib/': path.join('config', 'lib'), '@/': 'src' });
  });

  it('resolves an explicit baseUrl relative to the config', () => {
    fs.writeFileSync(path.join(root, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { baseUrl: './app', paths: { '@/*': ['./src/*'] } },
    }));
    expect(detectTsconfigAliases(root)).toEqual({ '@/': path.join('app', 'src') });
  });
});
