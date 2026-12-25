/**
 * scripts/check-spec-fixtures.mjs (#550), without the network: against a
 * checkout made here (`--from`), and against a server on this machine in
 * place of GitHub. The copy is a temporary folder (`--to`).
 */
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const CHECK = path.resolve(__dirname, '../../../..', 'scripts/check-spec-fixtures.mjs');
const SPEC_URL = 'https://github.com/adf-spec/adf.git';
const FIXTURES: Record<string, string> = {
  'conformance/README.md': '# prose\n',
  'conformance/schema.json': '{}\n',
  'conformance/compiler/.gitignore': '**/tree/.charter/\n',
  'conformance/parser/001-minimal/input.adf': 'ADF: 0.1\n',
  // Stored with CRLF, and to stay so
  'conformance/parser/002-crlf/input.adf': 'ADF: 0.1\r\nSTATE: x\r\n',
  'conformance/resolver/001-default-only/keywords.json': '[]\n',
};
const COPIED = Object.keys(FIXTURES).filter(name => !/README\.md|\.gitignore/.test(name)).sort();

// What the developer's machine or CI sets must not decide these
const { GITHUB_TOKEN: _token, SPEC_FIXTURES_API_URL: _api, SPEC_FIXTURES_RAW_URL: _raw, ...ENV } = process.env;

let tmp: string;
let spec: string;
let copy: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'charter-spec-fixtures-'));
  spec = path.join(tmp, 'spec');
  copy = path.join(tmp, 'copy');
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const git = (...args: string[]) => execFileSync('git', ['-C', spec, ...args], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function put(files: Record<string, string>, dir = spec): void {
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
}

/** Commits what is in the checkout, and returns the commit. `fetched` moves the main branch that the checkout has from the spec's remote. */
function commit(fetched = true): string {
  git('add', '-A');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '-m', 'fixtures');
  const head = git('rev-parse', 'HEAD');
  if (fetched) git('update-ref', 'refs/remotes/origin/main', head);
  return head;
}

/** A checkout of the spec with FIXTURES, as fetched from the spec's repository. */
function makeSpec(remote = SPEC_URL): string {
  fs.mkdirSync(spec, { recursive: true });
  git('init', '-q');
  // As stored: no line ending is converted on the way in
  git('config', 'core.autocrlf', 'false');
  git('remote', 'add', 'origin', remote);
  put(FIXTURES);
  return commit();
}

const check = (...args: string[]) => spawnSync(process.execPath, [CHECK, '--to', copy, '--from', spec, ...args], { encoding: 'utf-8', env: ENV });

/** Every file of the copy with its bytes, to tell whether a run changed it. */
function snapshot(): Record<string, string> {
  if (!fs.existsSync(copy)) return {};
  const files = fs.readdirSync(copy, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile());
  return Object.fromEntries(files.map(entry => {
    const file = path.join(entry.parentPath, entry.name);
    return [path.relative(copy, file).replaceAll('\\', '/'), fs.readFileSync(file, 'latin1')];
  }).sort(([a], [b]) => (a < b ? -1 : 1)));
}
const source = () => JSON.parse(fs.readFileSync(path.join(copy, 'SOURCE.json'), 'utf-8')) as { commit: string; unconfirmed?: string };

describe('scripts/check-spec-fixtures.mjs with --from (#550)', { timeout: 60_000 }, () => {
  it('copies the files byte for byte, leaves out only the prose and says so, and then finds the copy up to date', () => {
    const head = makeSpec();
    expect(check().status).toBe(1);
    expect(snapshot()).toEqual({});

    const written = check('--write');
    expect(written.status, written.stderr).toBe(0);
    expect(written.stdout).toContain('Not copied: conformance/README.md, conformance/compiler/.gitignore.');
    expect(Object.keys(snapshot())).toEqual(['SOURCE.json', ...COPIED]);
    for (const name of COPIED) expect(fs.readFileSync(path.join(copy, name), 'latin1'), name).toBe(FIXTURES[name]);
    expect(source()).toMatchObject({ repository: 'https://github.com/adf-spec/adf', commit: head });
    expect(source().unconfirmed).toBeUndefined();

    const again = check();
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toContain(`${COPIED.length} files match`);
  });

  it('notices a new level, a name of another form, a file at the top and a README.md inside a fixture', () => {
    makeSpec();
    check('--write');
    const added = ['conformance/validator/001-first/input.json', 'conformance/parser/an odd name/input.adf', 'conformance/notes.txt', 'conformance/compiler/001-x/tree/README.md'];
    put(Object.fromEntries(added.map(name => [name, 'x\n'])));
    commit();

    const stale = check();
    expect(stale.status).toBe(1);
    for (const name of added) expect(stale.stdout).toContain(`new:     ${name}`);
    expect(check('--write').status).toBe(0);
    for (const name of added) expect(fs.existsSync(path.join(copy, name)), name).toBe(true);
  });

  it('sees a file whose line endings alone changed', () => {
    makeSpec();
    check('--write');
    put({ 'conformance/parser/001-minimal/input.adf': 'ADF: 0.1\r\n' });
    commit();

    const stale = check();
    expect(stale.status).toBe(1);
    expect(stale.stdout).toContain('changed: conformance/parser/001-minimal/input.adf');
    expect(check('--write').status).toBe(0);
    expect(fs.readFileSync(path.join(copy, 'conformance/parser/001-minimal/input.adf'), 'latin1')).toBe('ADF: 0.1\r\n');
  });

  it('removes what the spec removed, with the folders that this empties', () => {
    makeSpec();
    check('--write');
    git('rm', '-q', '-r', 'conformance/resolver', 'conformance/parser/002-crlf');
    // A file where a folder was
    put({ 'conformance/resolver': 'now a file\n' });
    commit();

    const stale = check();
    expect(stale.status).toBe(1);
    expect(stale.stdout).toContain('removed: conformance/resolver/001-default-only/keywords.json');
    expect(check('--write').status).toBe(0);
    expect(fs.readdirSync(path.join(copy, 'conformance')).sort()).toEqual(['parser', 'resolver', 'schema.json']);
    expect(fs.readdirSync(path.join(copy, 'conformance/parser'))).toEqual(['001-minimal']);
    expect(fs.readFileSync(path.join(copy, 'conformance/resolver'), 'utf-8')).toBe('now a file\n');
    expect(check().status).toBe(0);
  });

  it.each([
    ['a changed file', { 'conformance/schema.json': '{"changed": true}\n' }],
    ['a file that git does not have', { 'conformance/parser/003-new/input.adf': 'ADF: 0.1\n' }],
  ])('does not write from a checkout with %s in conformance/', (_what, files) => {
    makeSpec();
    check('--write');
    const before = snapshot();
    put(files);

    const refused = check('--write');
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain('uncommitted changes');
    expect(refused.stderr).toContain('Nothing was written');
    expect(snapshot()).toEqual(before);
    // The check alone compares with the commit, and says so
    const compared = check();
    expect(compared.status).toBe(0);
    expect(compared.stderr).toContain('uncommitted changes');
  });

  it('writes from a checkout with changes outside conformance/', () => {
    makeSpec();
    put({ 'SPEC.md': 'draft\n' });
    expect(check('--write').status).toBe(0);
    expect(source().unconfirmed).toBeUndefined();
  });

  it('says in SOURCE.json when the commit is not on the main branch the checkout fetched', () => {
    makeSpec();
    put({ 'conformance/parser/003-new/input.adf': 'ADF: 0.1\n' });
    const ahead = commit(false);

    const written = check('--write');
    expect(written.status).toBe(0);
    expect(written.stderr).toContain('warning');
    expect(source().commit).toBe(ahead);
    expect(source().unconfirmed).toContain('Not known to be on main of adf-spec/adf');

    // Up to date, so nothing to write, and a commit that is not confirmed does not replace the record
    const before = snapshot();
    expect(check('--write').status).toBe(0);
    expect(snapshot()).toEqual(before);
    // Once main has the commit, --write records that
    git('update-ref', 'refs/remotes/origin/main', ahead);
    expect(check('--write').status).toBe(0);
    expect(source()).toMatchObject({ commit: ahead });
    expect(source().unconfirmed).toBeUndefined();
  });

  it('says so too when the checkout is of another repository', () => {
    makeSpec('https://github.com/someone/adf.git');
    expect(check('--write').status).toBe(0);
    expect(source().unconfirmed).toContain('no remote for github.com/adf-spec/adf');
  });

  it('exits 2 when it cannot check', () => {
    const run = (...args: string[]) => spawnSync(process.execPath, [CHECK, '--to', copy, ...args], { encoding: 'utf-8', env: ENV });
    expect(run('--from', path.join(tmp, 'missing')).status).toBe(2);
    expect(run('--from').status).toBe(2);
    expect(run('--bogus').status).toBe(2);
    makeSpec();
    git('rm', '-q', '-r', 'conformance');
    commit();
    const none = run('--from', spec);
    expect(none.status).toBe(2);
    expect(none.stderr).toContain('no fixtures');
  });
});

describe('scripts/check-spec-fixtures.mjs asking GitHub (#550)', { timeout: 60_000 }, () => {
  const COMMIT = 'a'.repeat(40);
  const sha = (content: string) => createHash('sha1').update(`blob ${Buffer.byteLength(content, 'latin1')}\0`).update(content, 'latin1').digest('hex');
  const entry = (name: string, content: string, mode = '100644') => ({ path: name, mode, type: 'blob', sha: sha(content) });

  /** Stands in for api.github.com and raw.githubusercontent.com. */
  interface Fake { files: Record<string, string>; tree?: object[]; truncated?: boolean; broken?: string; asked: string[] }
  let server: http.Server;
  let fake: Fake;
  beforeEach(async () => {
    fake = { files: { ...FIXTURES }, asked: [] };
    server = http.createServer((request, response) => {
      const url = request.url!;
      fake.asked.push(url);
      const raw = `/raw/adf-spec/adf/${COMMIT}/`;
      const name = url.startsWith(raw) ? decodeURIComponent(url.slice(raw.length)) : undefined;
      const tree = fake.tree ?? [
        { path: 'conformance', mode: '040000', type: 'tree', sha: 'b'.repeat(40) },
        { path: 'SPEC.md', mode: '100644', type: 'blob', sha: 'c'.repeat(40) },
        ...Object.entries(fake.files).map(([file, content]) => entry(file, content)),
      ];
      if (request.headers.authorization) response.writeHead(400).end('a token was sent');
      else if (url === '/api/repos/adf-spec/adf/commits/main') response.end(JSON.stringify({ sha: COMMIT }));
      else if (url === `/api/repos/adf-spec/adf/git/trees/${COMMIT}?recursive=1`) response.end(JSON.stringify({ tree, truncated: fake.truncated ?? false }));
      else if (name !== undefined && name !== fake.broken && name in fake.files) response.end(Buffer.from(fake.files[name], 'latin1'));
      else response.writeHead(500).end('no');
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  });
  afterEach(() => new Promise<void>(done => {
    server.closeAllConnections();
    server.close(() => done());
  }));

  /** Not spawnSync: the server above answers from this process. */
  const ask = (...args: string[]) => new Promise<{ status: number | null; stdout: string; stderr: string }>(done => {
    const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const env = { ...ENV, GITHUB_TOKEN: 'not-for-this-server', SPEC_FIXTURES_API_URL: `${at}/api`, SPEC_FIXTURES_RAW_URL: `${at}/raw` };
    const child = execFile(process.execPath, [CHECK, '--to', copy, ...args], { encoding: 'utf-8', env }, (_error, stdout, stderr) => {
      done({ status: child.exitCode, stdout, stderr });
    });
  });

  it('copies the files, also one whose name needs encoding in a URL, and then finds the copy up to date', async () => {
    const odd = 'conformance/parser/003 100% #odd/in put.adf';
    fake.files[odd] = 'ADF: 0.1\n';
    expect((await ask()).status).toBe(1);

    const written = await ask('--write');
    expect(written.status, written.stderr).toBe(0);
    expect(fake.asked).toContain(`/raw/adf-spec/adf/${COMMIT}/conformance/parser/003%20100%25%20%23odd/in%20put.adf`);
    expect(Object.keys(snapshot())).toEqual(['SOURCE.json', ...[...COPIED, odd].sort()]);
    expect(fs.readFileSync(path.join(copy, 'conformance/parser/002-crlf/input.adf'), 'latin1')).toBe(FIXTURES['conformance/parser/002-crlf/input.adf']);
    expect(source()).toMatchObject({ commit: COMMIT });
    expect(source().unconfirmed).toBeUndefined();

    const again = await ask();
    expect(again.status, again.stderr).toBe(0);
  });

  it('writes nothing when one download fails, or brings another file than the commit names', async () => {
    expect((await ask('--write')).status).toBe(0);
    const before = snapshot();
    fake.files['conformance/parser/001-minimal/input.adf'] = 'ADF: 0.1\nSTATE: changed\n';
    fake.files['conformance/validator/001-new/input.json'] = '{}\n';
    delete fake.files['conformance/schema.json'];
    fake.broken = 'conformance/validator/001-new/input.json';

    const failed = await ask('--write');
    expect(failed.status).toBe(2);
    expect(failed.stderr).toContain('could not read conformance/validator/001-new/input.json');
    expect(failed.stderr).toContain('Nothing was written');
    expect(snapshot()).toEqual(before);

    fake.broken = undefined;
    fake.tree = Object.entries(fake.files).map(([name, content]) => entry(name, name.includes('validator') ? 'something else' : content));
    const other = await ask('--write');
    expect(other.status).toBe(2);
    expect(other.stderr).toContain('Nothing was written');
    expect(snapshot()).toEqual(before);

    fake.tree = undefined;
    expect((await ask('--write')).status).toBe(0);
    expect(fs.existsSync(path.join(copy, 'conformance/schema.json'))).toBe(false);
    expect(fs.existsSync(path.join(copy, 'conformance/validator/001-new/input.json'))).toBe(true);
  });

  it.each([
    'conformance/../../outside.txt',
    'conformance/parser/../../../outside.txt',
    'conformance/parser\\001\\input.adf',
    'conformance//etc/passwd',
    'conformance/./schema.json',
  ])('refuses the path %j, and writes nothing', async unsafe => {
    fake.tree = [...Object.entries(FIXTURES).map(([name, content]) => entry(name, content)), entry(unsafe, 'x\n')];
    fake.files[unsafe] = 'x\n';
    for (const args of [[], ['--write']]) {
      const refused = await ask(...args);
      expect(refused.status).toBe(2);
      expect(refused.stderr).toContain('not a path this copies');
    }
    expect(snapshot()).toEqual({});
    expect(fs.existsSync(path.join(tmp, 'outside.txt'))).toBe(false);
  });

  it('refuses a link, and a list that GitHub cut short', async () => {
    fake.tree = [entry('conformance/schema.json', '{}\n'), entry('conformance/parser/001-minimal/input.adf', '../../schema.json', '120000')];
    const link = await ask('--write');
    expect(link.status).toBe(2);
    expect(link.stderr).toContain('not a regular file');
    fake.tree = undefined;
    fake.truncated = true;
    expect((await ask('--write')).status).toBe(2);
    expect(snapshot()).toEqual({});
  });

  it('exits 2 when GitHub answers with an error', async () => {
    fake.tree = undefined;
    fake.files = {};
    const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const down = await new Promise<{ status: number | null; stderr: string }>(done => {
      const env = { ...ENV, SPEC_FIXTURES_API_URL: `${at}/gone`, SPEC_FIXTURES_RAW_URL: `${at}/raw` };
      const child = execFile(process.execPath, [CHECK, '--to', copy], { encoding: 'utf-8', env }, (_error, _stdout, stderr) => done({ status: child.exitCode, stderr }));
    });
    expect(down.status).toBe(2);
    expect(down.stderr).toContain('could not read the spec');
    expect(down.stderr).toContain('answered 500');
  });
});
