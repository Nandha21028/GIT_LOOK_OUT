import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { detectInProgressOperation, getWorkingTreeChanges, parsePorcelainV2 } from '../src/git/changeAnalyzer';
import { GitClient } from '../src/git/gitClient';
import { nullLogger } from '../src/utils/logger';
import {
  commitFile,
  git,
  gitMayFail,
  initRepo,
  isolateGitDiscovery,
  makeTempDir,
  removeTempDir,
  snapshotLocalState,
  writeFile,
} from './helpers/tempRepo';

describe('parsePorcelainV2', () => {
  it('parses ordinary, renamed, unmerged and untracked entries, including paths with spaces', () => {
    const z = (...parts: string[]): string => parts.join('\0') + '\0';
    const output = z(
      '# branch.oid abc',
      '1 M. N... 100644 100644 100644 aaa bbb staged only.txt',
      '1 .M N... 100644 100644 100644 aaa aaa unstaged.txt',
      '1 MM N... 100644 100644 100644 aaa bbb both.txt',
      '2 R. N... 100644 100644 100644 aaa aaa R100 new name.txt',
      'old name.txt',
      'u UU N... 100644 100644 100644 100644 a b c conflict.txt',
      '? dir/new file.txt',
      '! ignored.log',
    );
    assert.deepEqual(parsePorcelainV2(output), {
      staged: [
        { path: 'staged only.txt', kind: 'modified' },
        { path: 'both.txt', kind: 'modified' },
        { path: 'new name.txt', originalPath: 'old name.txt', kind: 'renamed' },
      ],
      unstaged: [
        { path: 'unstaged.txt', kind: 'modified' },
        { path: 'both.txt', kind: 'modified' },
      ],
      untracked: ['dir/new file.txt'],
      unmerged: [{ path: 'conflict.txt', code: 'UU' }],
    });
  });

  it('rejects malformed entries rather than guessing', () => {
    assert.throws(() => parsePorcelainV2('1 M.\0'));
  });
});

describe('getWorkingTreeChanges', () => {
  const client = new GitClient(nullLogger);
  const dirs: string[] = [];
  before(isolateGitDiscovery);
  after(() => dirs.forEach(removeTempDir));

  it('separates staged, unstaged and untracked changes, including renames and deletions', async () => {
    const dir = makeTempDir();
    dirs.push(dir);
    initRepo(dir);
    commitFile(dir, 'keep.txt', 'a\n', 'c1');
    commitFile(dir, 'rename-me.txt', 'rename content that is long enough\n', 'c2');
    commitFile(dir, 'delete-staged.txt', 'x\n', 'c3');
    commitFile(dir, 'delete-unstaged.txt', 'y\n', 'c4');
    commitFile(dir, 'partial.txt', 'p\n', 'c5');

    writeFile(dir, 'keep.txt', 'a\nb\n');
    git(dir, 'add', 'keep.txt');
    git(dir, 'mv', 'rename-me.txt', 'renamed.txt');
    git(dir, 'rm', '--quiet', 'delete-staged.txt');
    writeFile(dir, 'added.txt', 'new\n');
    git(dir, 'add', 'added.txt');
    writeFile(dir, 'partial.txt', 'p\nstaged\n');
    git(dir, 'add', 'partial.txt');
    writeFile(dir, 'partial.txt', 'p\nstaged\nunstaged\n');
    fs.rmSync(path.join(dir, 'delete-unstaged.txt'));
    writeFile(dir, 'nested/dir/untracked file ü.txt', 'u\n');

    const before = snapshotLocalState(dir);
    const changes = await getWorkingTreeChanges(client, dir);
    assert.equal(snapshotLocalState(dir), before, 'analysis must not modify the repository');

    const byPath = (list: readonly { path: string }[]): string[] => list.map((c) => c.path).sort();
    assert.deepEqual(byPath(changes.staged), ['added.txt', 'delete-staged.txt', 'keep.txt', 'partial.txt', 'renamed.txt']);
    assert.deepEqual(byPath(changes.unstaged), ['delete-unstaged.txt', 'partial.txt']);
    assert.deepEqual(changes.untracked, ['nested/dir/untracked file ü.txt']);
    assert.deepEqual(changes.unmerged, []);

    assert.deepEqual(
      changes.staged.find((c) => c.path === 'renamed.txt'),
      { path: 'renamed.txt', originalPath: 'rename-me.txt', kind: 'renamed' },
    );
    assert.equal(changes.staged.find((c) => c.path === 'delete-staged.txt')?.kind, 'deleted');
    assert.equal(changes.staged.find((c) => c.path === 'added.txt')?.kind, 'added');
    assert.equal(changes.unstaged.find((c) => c.path === 'delete-unstaged.txt')?.kind, 'deleted');
  });

  it('reports a clean repository as having no changes', async () => {
    const dir = makeTempDir();
    dirs.push(dir);
    initRepo(dir);
    commitFile(dir, 'a.txt', 'a\n', 'c1');
    assert.deepEqual(await getWorkingTreeChanges(client, dir), { staged: [], unstaged: [], untracked: [], unmerged: [] });
  });

  it('detects a merge in progress and its unmerged files', async () => {
    const dir = makeTempDir();
    dirs.push(dir);
    initRepo(dir);
    commitFile(dir, 'f.txt', 'base\n', 'base');
    git(dir, 'switch', '--quiet', '-c', 'other');
    commitFile(dir, 'f.txt', 'theirs\n', 'theirs');
    git(dir, 'switch', '--quiet', 'trunk');
    commitFile(dir, 'f.txt', 'ours\n', 'ours');
    assert.equal(await detectInProgressOperation(client, dir), undefined);

    assert.equal(gitMayFail(dir, 'merge', '--quiet', 'other'), false, 'fixture merge should conflict');
    assert.equal(await detectInProgressOperation(client, dir), 'merge');
    const changes = await getWorkingTreeChanges(client, dir);
    assert.deepEqual(changes.unmerged, [{ path: 'f.txt', code: 'UU' }]);
  });
});
