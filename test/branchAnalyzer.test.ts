import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { describeHead, getHeadState } from '../src/git/branchAnalyzer';
import { GitClient } from '../src/git/gitClient';
import { nullLogger } from '../src/utils/logger';
import { commitFile, git, initRepo, isolateGitDiscovery, makeTempDir, removeTempDir } from './helpers/tempRepo';

describe('getHeadState', () => {
  const client = new GitClient(nullLogger);
  const dirs: string[] = [];
  const newRepo = (branch?: string): string => {
    const dir = makeTempDir();
    dirs.push(dir);
    initRepo(dir, branch);
    return dir;
  };

  before(isolateGitDiscovery);
  after(() => dirs.forEach(removeTempDir));

  it('detects a branch with commits', async () => {
    const dir = newRepo('trunk');
    const sha = commitFile(dir, 'a.txt', 'one\n', 'first');
    assert.deepEqual(await getHeadState(client, dir), { kind: 'branch', branch: 'trunk', commit: sha });
  });

  it('detects branch names containing slashes', async () => {
    const dir = newRepo('trunk');
    commitFile(dir, 'a.txt', 'one\n', 'first');
    git(dir, 'switch', '--quiet', '-c', 'feature/login-form');
    const head = await getHeadState(client, dir);
    assert.equal(head.kind, 'branch');
    assert.equal(head.kind === 'branch' && head.branch, 'feature/login-form');
  });

  it('detects an unborn branch in a repository with no commits', async () => {
    const dir = newRepo('develop');
    assert.deepEqual(await getHeadState(client, dir), { kind: 'unborn', branch: 'develop' });
  });

  it('detects a detached HEAD', async () => {
    const dir = newRepo();
    const first = commitFile(dir, 'a.txt', 'one\n', 'first');
    commitFile(dir, 'a.txt', 'two\n', 'second');
    git(dir, 'checkout', '--quiet', '--detach', first);
    const head = await getHeadState(client, dir);
    assert.deepEqual(head, { kind: 'detached', commit: first });
    assert.match(describeHead(head), /^detached HEAD at [0-9a-f]{8}$/);
  });

  it('does not modify the repository', async () => {
    const dir = newRepo();
    commitFile(dir, 'a.txt', 'one\n', 'first');
    const before = git(dir, 'status', '--porcelain=v2', '--branch');
    await getHeadState(client, dir);
    assert.equal(git(dir, 'status', '--porcelain=v2', '--branch'), before);
  });
});
