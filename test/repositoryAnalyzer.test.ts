import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { RepositoryAnalysis } from '../src/analysis/analysisTypes';
import { analyzeRepository } from '../src/analysis/repositoryAnalyzer';
import { classifyAnalysis } from '../src/analysis/resultClassifier';
import { DEFAULT_SETTINGS, LookoutSettings } from '../src/config/settingsSchema';
import { GitClient } from '../src/git/gitClient';
import { formatAnalysisLog } from '../src/ui/analysisSummary';
import { CancelledError } from '../src/utils/cancellation';
import { nullLogger } from '../src/utils/logger';
import {
  commitFile,
  createRemoteFixture,
  git,
  initRepo,
  isolateGitDiscovery,
  makeTempDir,
  pushFromOther,
  removeTempDir,
  snapshotLocalState,
  writeFile,
} from './helpers/tempRepo';

const client = new GitClient(nullLogger);

let simulationDir: string | undefined;
/** One extension-owned workspace root for all simulations in this file. */
function simulationRoot(): string {
  simulationDir ??= makeTempDir();
  return simulationDir;
}

function analyze(dir: string, overrides: Partial<LookoutSettings> = {}, signal = new AbortController().signal): Promise<RepositoryAnalysis> {
  return analyzeRepository(client, nullLogger, dir, { ...DEFAULT_SETTINGS, ...overrides }, { signal, simulationWorkspaceRoot: simulationRoot() });
}

function resolvedRef(analysis: RepositoryAnalysis): string | undefined {
  return analysis.target.kind === 'resolved' ? analysis.target.target.ref : undefined;
}

describe('analyzeRepository', () => {
  const roots: string[] = [];
  const remoteFixture = (branch?: string): ReturnType<typeof createRemoteFixture> => {
    const fx = createRemoteFixture(branch);
    roots.push(fx.root);
    return fx;
  };
  const localRepo = (): string => {
    const dir = makeTempDir();
    roots.push(dir);
    initRepo(dir);
    return dir;
  };

  before(isolateGitDiscovery);
  after(() => {
    roots.forEach(removeTempDir);
    if (simulationDir) {
      assert.deepEqual(fs.readdirSync(simulationDir), [], 'every simulation workspace must be cleaned up');
      removeTempDir(simulationDir);
    }
  });

  it('predicts a conflict between staged work and an incoming remote commit', async () => {
    const fx = remoteFixture('develop');
    pushFromOther(fx, 'shared.txt', 'line 1 from remote\nline 2\nline 3\n', 'remote edit');
    writeFile(fx.work, 'shared.txt', 'line 1 from me\nline 2\nline 3\n');
    git(fx.work, 'add', 'shared.txt');

    const before = snapshotLocalState(fx.work);
    const analysis = await analyze(fx.work);
    assert.equal(snapshotLocalState(fx.work), before);

    assert.ok(analysis.simulation.ran);
    const outcome = analysis.simulation.ran ? analysis.simulation.outcome : undefined;
    assert.equal(outcome?.kind, 'completed');
    assert.deepEqual(outcome?.kind === 'completed' && outcome.conflicts.map((c) => c.path), ['shared.txt']);
    assert.ok(formatAnalysisLog(analysis).some((line) => line.includes('1 conflicting file(s)')));
  });

  it('notes that unstaged and untracked files were not simulated', async () => {
    const fx = remoteFixture('develop');
    pushFromOther(fx, 'shared.txt', 'line 1 from remote\nline 2\nline 3\n', 'remote edit');
    writeFile(fx.work, 'shared.txt', 'line 1 unstaged edit\nline 2\nline 3\n');
    writeFile(fx.work, 'new.txt', 'n\n');
    const analysis = await analyze(fx.work);
    const outcome = analysis.simulation.ran ? analysis.simulation.outcome : undefined;
    assert.equal(outcome?.kind === 'completed' && outcome.conflicts.length, 0);
    assert.ok(analysis.notes.some((n) => n.includes('1 unstaged and 1 untracked file(s)')));
    assert.ok(analysis.notes.some((n) => n.includes('Nothing is staged')));
  });

  it('does not run the simulation without a target, and says why', async () => {
    const dir = localRepo();
    commitFile(dir, 'a.txt', 'a\n', 'c1');
    const analysis = await analyze(dir);
    assert.equal(analysis.simulation.ran, false);
    assert.ok(analysis.verificationIssues.some((issue) => issue.startsWith('The merge simulation did not run')));
  });

  it('detects the remote default branch, fetches, and counts incoming and outgoing commits', async () => {
    const fx = remoteFixture('develop');
    git(fx.work, 'switch', '--quiet', '-c', 'feature/x');
    commitFile(fx.work, 'feature.txt', 'f\n', 'feature work');
    pushFromOther(fx, 'a.txt', 'a\n', 'incoming one');
    pushFromOther(fx, 'b.txt', 'b\n', 'incoming two');

    const before = snapshotLocalState(fx.work);
    const analysis = await analyze(fx.work);
    assert.equal(snapshotLocalState(fx.work), before, 'analysis must not modify HEAD, branches, index or files');

    assert.equal(analysis.fetch.status, 'succeeded');
    assert.deepEqual(analysis.fetch.attempts.map((a) => a.remote), ['origin']);
    assert.equal(analysis.target.kind === 'resolved' && analysis.target.target.source, 'remoteDefault');
    assert.equal(resolvedRef(analysis), 'refs/remotes/origin/develop');
    assert.equal(analysis.targetComparison?.incomingCount, 2);
    assert.equal(analysis.targetComparison?.outgoingCount, 1);
    assert.deepEqual(analysis.targetComparison?.incoming.map((c) => c.subject), ['incoming two', 'incoming one']);
    assert.deepEqual(analysis.targetComparison?.outgoing.map((c) => c.subject), ['feature work']);
    assert.ok(analysis.targetComparison?.mergeBase);
    assert.deepEqual(analysis.verificationIssues, []);
    assert.ok(analysis.notes.some((n) => n.includes('has no upstream')));

    // Clean simulation but incoming commits: WARNING, never SAFE.
    assert.equal(classifyAnalysis(analysis).status, 'WARNING');
    assert.ok(formatAnalysisLog(analysis).some((line) => line.includes('2 incoming, 1 outgoing')));
  });

  it('reports ahead/behind against the upstream branch', async () => {
    const fx = remoteFixture('develop');
    commitFile(fx.work, 'mine.txt', 'm\n', 'local');
    pushFromOther(fx, 'theirs.txt', 't\n', 'remote');
    const analysis = await analyze(fx.work);
    assert.equal(analysis.upstream?.branch.name, 'origin/develop');
    assert.deepEqual(analysis.upstream?.comparison, { ahead: 1, behind: 1 });
  });

  it('keeps staged, unstaged and untracked changes separate', async () => {
    const fx = remoteFixture();
    writeFile(fx.work, 'shared.txt', 'line 1 changed\nline 2\nline 3\n');
    git(fx.work, 'add', 'shared.txt');
    writeFile(fx.work, 'shared.txt', 'line 1 changed\nline 2\nline 3 also\n');
    writeFile(fx.work, 'scratch.txt', 's\n');
    const analysis = await analyze(fx.work);
    assert.deepEqual(analysis.changes.staged.map((c) => c.path), ['shared.txt']);
    assert.deepEqual(analysis.changes.unstaged.map((c) => c.path), ['shared.txt']);
    assert.deepEqual(analysis.changes.untracked, ['scratch.txt']);
  });

  it('reports a fetch failure as a verification issue', async () => {
    const fx = remoteFixture();
    git(fx.work, 'remote', 'set-url', 'origin', `${fx.root}/missing.git`);
    const analysis = await analyze(fx.work);
    assert.equal(analysis.fetch.status, 'failed');
    assert.equal(analysis.fetch.attempts[0].failureKind, 'remoteConfiguration');
    assert.ok(analysis.verificationIssues.some((issue) => issue.startsWith('Fetching "origin" failed')));
  });

  it('with fetching disabled, uses cached refs and records that the remote was not verified', async () => {
    const fx = remoteFixture();
    pushFromOther(fx, 'late.txt', 'l\n', 'not yet fetched');
    const analysis = await analyze(fx.work, { fetchBeforeCheck: false });
    assert.equal(analysis.fetch.status, 'disabled');
    assert.equal(analysis.fetch.attempts.length, 0);
    assert.equal(analysis.targetComparison?.incomingCount, 0, 'stale cached ref: the new commit is not visible');
    assert.ok(analysis.verificationIssues.some((issue) => issue.includes('Fetching is disabled')));
  });

  it('asks the remote for its default branch when it is not recorded locally', async () => {
    const fx = remoteFixture('integration');
    git(fx.work, 'remote', 'set-head', 'origin', '--delete');
    const analysis = await analyze(fx.work);
    assert.equal(analysis.target.kind === 'resolved' && analysis.target.target.source, 'remoteDefaultQueried');
    assert.equal(resolvedRef(analysis), 'refs/remotes/origin/integration');
  });

  it('uses the remote upstream when the configured target is a local tracking branch', async () => {
    const fx = remoteFixture('develop');
    git(fx.work, 'switch', '--quiet', '-c', 'feature/y');
    const analysis = await analyze(fx.work, { targetBranch: 'develop' });
    assert.equal(analysis.target.kind === 'resolved' && analysis.target.target.source, 'configuredUpstream');
    assert.equal(resolvedRef(analysis), 'refs/remotes/origin/develop');
  });

  it('resolves a configured branch that exists only on the remote, after fetching', async () => {
    const fx = remoteFixture('develop');
    git(fx.other, 'switch', '--quiet', '-c', 'release/2.0');
    commitFile(fx.other, 'r.txt', 'r\n', 'release');
    git(fx.other, 'push', '--quiet', 'origin', 'release/2.0');
    const analysis = await analyze(fx.work, { targetBranch: 'release/2.0' });
    assert.equal(resolvedRef(analysis), 'refs/remotes/origin/release/2.0');
    assert.equal(analysis.targetComparison?.incomingCount, 1);
  });

  it('accepts an explicit remote-tracking target such as origin/develop', async () => {
    const fx = remoteFixture('develop');
    const analysis = await analyze(fx.work, { targetBranch: 'origin/develop' });
    assert.equal(resolvedRef(analysis), 'refs/remotes/origin/develop');
    assert.equal(analysis.target.kind === 'resolved' && analysis.target.target.source, 'configured');
  });

  it('reports a configured target that does not exist', async () => {
    const fx = remoteFixture();
    const analysis = await analyze(fx.work, { targetBranch: 'no-such-branch' });
    assert.equal(analysis.target.kind, 'unresolved');
    assert.equal(analysis.targetComparison, undefined);
    assert.ok(analysis.verificationIssues.some((issue) => issue.includes('"origin/no-such-branch" does not exist')));
  });

  it('never assumes main or master: no remotes and no configured target is unresolved', async () => {
    const dir = localRepo();
    commitFile(dir, 'a.txt', 'a\n', 'c1');
    git(dir, 'branch', 'main');
    git(dir, 'branch', 'master');
    const analysis = await analyze(dir);
    assert.equal(analysis.target.kind, 'unresolved');
    assert.equal(analysis.fetch.status, 'notApplicable');
    assert.ok(analysis.verificationIssues.some((issue) => issue.includes('no remotes')));
  });

  it('supports a local-only configured target', async () => {
    const dir = localRepo();
    commitFile(dir, 'a.txt', 'a\n', 'c1');
    git(dir, 'switch', '--quiet', '-c', 'topic');
    commitFile(dir, 'b.txt', 'b\n', 'c2');
    const analysis = await analyze(dir, { targetBranch: 'trunk' });
    assert.equal(resolvedRef(analysis), 'refs/heads/trunk');
    assert.equal(analysis.fetch.status, 'notApplicable');
    assert.equal(analysis.targetComparison?.outgoingCount, 1);
  });

  it('flags a target that is the current branch', async () => {
    const dir = localRepo();
    commitFile(dir, 'a.txt', 'a\n', 'c1');
    const analysis = await analyze(dir, { targetBranch: 'trunk' });
    assert.equal(analysis.targetComparison, undefined);
    assert.ok(analysis.verificationIssues.some((issue) => issue.includes('is the current branch')));
  });

  it('handles a detached HEAD', async () => {
    const fx = remoteFixture();
    git(fx.work, 'checkout', '--quiet', '--detach', 'HEAD');
    const analysis = await analyze(fx.work);
    assert.equal(analysis.head.kind, 'detached');
    assert.equal(analysis.upstream, undefined);
    assert.equal(resolvedRef(analysis), 'refs/remotes/origin/develop');
    assert.ok(analysis.targetComparison);
    assert.ok(analysis.notes.some((n) => n.includes('detached')));
  });

  it('reports a branch with no commits', async () => {
    const dir = localRepo();
    const analysis = await analyze(dir);
    assert.equal(analysis.head.kind, 'unborn');
    assert.ok(analysis.verificationIssues.some((issue) => issue.includes('no commits yet')));
  });

  it('reports unrelated histories', async () => {
    const fx = remoteFixture();
    git(fx.work, 'switch', '--quiet', '--orphan', 'lonely');
    commitFile(fx.work, 'alone.txt', 'x\n', 'orphan');
    const analysis = await analyze(fx.work, { targetBranch: 'origin/develop' });
    assert.equal(analysis.targetComparison?.mergeBase, undefined);
    assert.ok(analysis.verificationIssues.some((issue) => issue.includes('share no common history')));
  });

  it('flags the pending workspace analysis mode', async () => {
    const fx = remoteFixture();
    const analysis = await analyze(fx.work, { analysisMode: 'workspace' });
    assert.ok(analysis.verificationIssues.some((issue) => issue.includes('not implemented yet')));
  });

  it('stops with CancelledError when cancelled', async () => {
    const fx = remoteFixture();
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(analyze(fx.work, {}, controller.signal), CancelledError);
  });
});
